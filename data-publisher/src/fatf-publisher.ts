import { Contract, JsonRpcProvider, AbstractSigner, parseUnits, isHexString, keccak256, decodeBytes32String, getAddress } from 'ethers';
import { mkdirSync, appendFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import path from 'node:path';
import { AddressJurisdiction } from './address-enricher';
import { stringToBytes32 as safeStringToBytes32, truncateUtf8, BYTES32_MAX_BYTES } from './address-utils';
import { config } from './config';
import { isAssignedIso2 } from './countries';
import { DistributedLockManager } from './publisher';
import logger from './logger';
// [Audit-Fix #7] Import createKeyManager factory to avoid bypassing KMS in production
import { createKeyManager } from './kms-key-manager';
// [Audit 2026-12-07 #08 P3] tier→score 的唯一事实源（阈值 30/50/80/95）。
import { nameToTier, tierToScoreFloor, tierToName, scoreToTier } from './riskTier';

/** 实体标签前缀（占 7 字节），用于给实体名预留 bytes32 字节预算。 */
const ENTITY_TAG_PREFIX = 'entity:';
const FATF_LABELS = {
  blacklist: ['fatf-blacklist', 'fatf-call-for-action'],
  greylist: ['fatf-greylist', 'fatf-increased-monitoring'],
  none: [],
};
const CLASSIFICATION_TAGS = new Set(Object.values(FATF_LABELS).flat());

// Replace only fields for which the current OFAC entry provides evidence.
// Preserve opaque bytes32 tags and the order of any retained values.
function mergeWeeklyTags(previous: string[], proposed: string[], level: AddressJurisdiction['fatfLevel']): string[] {
  const additions = new Set(proposed);
  const hasCountry = proposed.some(tag => tag.startsWith('country:'));
  const hasEntity = proposed.some(tag => tag.startsWith(ENTITY_TAG_PREFIX));
  const refreshClassification = hasCountry && level !== undefined && Object.hasOwn(FATF_LABELS, level);
  const retained = previous.filter(raw => {
    let tag: string;
    try { tag = decodeBytes32String(raw); } catch { return true; }
    if (additions.delete(tag)) return true;
    if (refreshClassification && CLASSIFICATION_TAGS.has(tag)) return false;
    if (hasCountry && /^country:[A-Z]{2}$/.test(tag)) return false;
    if (hasEntity && tag.startsWith(ENTITY_TAG_PREFIX) && tag.slice(ENTITY_TAG_PREFIX.length).trim()
        && !/\p{Cc}/u.test(tag)) return false;
    return true;
  });
  return retained.concat([...additions].map(safeStringToBytes32));
}

// RiskRegistry.MAX_TAGS_PER_ADDRESS. Only live OFAC sources from data-sync
// authorize enrichment. A historical snapshot alone cannot restore a listing.
const MAX_TAGS_PER_ADDRESS = 10;
const MAX_FEE_PER_GAS = 1_000_000_000n;
const MAX_RUN_WEI = 50_000_000n * MAX_FEE_PER_GAS;
const CHAIN_WRITE_RESOURCE = 'chain:write';
const LOCK_TTL_SECONDS = 180;
interface RunBudget {
  remaining: bigint;
  stopped: boolean;
  nextNonce?: number;
}
const LIVE_OFAC_TAGS = ['OFAC_SDN', 'OFAC_SDN_ADVANCED'].map(safeStringToBytes32);

export function requiresIsolatedWriter(
  chainId = config.publisher.chainId,
  dryRun = config.fatf.dryRun || config.publisher.dryRun,
): boolean {
  return chainId === 11155111 && !config.fatf.only && !dryRun;
}

function validUint(value: unknown, max: number): boolean {
  return (typeof value === 'number' || typeof value === 'bigint')
    && Number.isSafeInteger(Number(value)) && Number(value) >= 0 && Number(value) <= max;
}

/** Minimal RiskRegistry ABI — only updateRiskProfile(). */
// [P0-3 FIX] 两处对齐 v3.1.0 合约：updateRiskProfile 的 score 为 uint8（原 uint256 选择器必 revert）；
//            getRiskProfile 是函数返回 5 字段（原误抄 riskProfiles 公共 mapping 的 7 字段 getter 形状）
const RISK_REGISTRY_ABI = [
  'function updateRiskProfile(address addr, uint8 riskScore, uint8 tier, bytes32[] tags, bool isSanctioned)',
  'function getRiskProfile(address addr) view returns (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned)',
  'event RiskProfileUpdated(address indexed addr, uint256 riskScore, uint8 tier, bool isSanctioned)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function ORACLE_ROLE() view returns (bytes32)',
  // [Audit 2026-12-07 #08 P2] 合约的按地址更新频率限制（RiskRegistry.MIN_UPDATE_INTERVAL = 1 hours）。
  'function MIN_UPDATE_INTERVAL() view returns (uint256)',
];

/** Maximum time to wait for a transaction to be mined (ms).
 * [Audit 2026-12-07 #08 P2] 原实现是 `await tx.wait(1)`：没有任何超时，
 * 交易一直不出块时整个 FATF 流水线会无限期挂住。 */
const CONFIRMATION_TIMEOUT_MS = 120_000;

/**
 * Built-in fallback used only when neither opts.registryAddress nor
 * FATF_RISK_REGISTRY_ADDRESS is provided.
 *
 * [AUDIT FIX 2026-12-10 P2] The previous literal was the address that
 * packages/config/deployments.json lists under networks.sepolia.deprecated as
 * RiskRegistry_v2.1_proxy - a section documented as historical addresses kept for provenance
 * only - while the warn() below calls it "the built-in Sepolia RiskRegistry address".
 * The superseded literal is deliberately not repeated here: the drift guard below fails on any
 * deprecated address appearing anywhere under src/.
 * The container image cannot read the registry at runtime (the Dockerfile copies only src/
 * and scripts/), so the literal stays and is pinned by tests/audit2026-registry-address.test.js,
 * which fails if it drifts from networks.sepolia.current.RiskRegistry or re-enters the
 * deprecated section.
 */
const FALLBACK_RISK_REGISTRY_ADDRESS = '0x953f985f38f94d6159c0600d1f15D543895cE896';
// Keep the isolated signer pinned to the same deployment as data-sync/src/sepoliaPermissions.js.
const SEPOLIA_OWNER = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const IMPLEMENTATION = '0x3F2856D2C0Ed2FeBf6ae20AFfD488F2588bea817';

/** Result of a single publish operation. */
export interface FATFPublishResult {
  address: string;
  txHash: string;
  /** A mined receipt does not establish chain finality. */
  receiptBlock?: number;
  finalityVerified?: false;
  /** A skip never represents a transaction. */
  status: 'success' | 'failed' | 'dry-run' | 'skipped';
  reason?: 'unchanged' | 'ineligible' | 'rate-limited' | 'unresolved';
  preview?: {
    onlineVerified: boolean;
    riskScore: number;
    tagCount: number;
    estimatedGas: number;
    gasLimit: number;
    maximumWei: string;
  };
  tier: string;
  error?: string;
}

/**
 * FATFPublisher — publishes FATF-enriched address risk data to the
 * RiskRegistry contract on-chain.
 *
 * Uses the publisher key manager and verifies the role on the FATF registry.
 */
export class FATFPublisher {
  private provider: JsonRpcProvider;
  private contract: Contract;
  // [Audit-Fix #7] Changed from concrete Wallet to AbstractSigner to support KMS
  private signer!: AbstractSigner;
  private dryRun: boolean;
  private readonly readOnly = Boolean(config.fatf.readOnly);
  private readonly chainWriteRedisUrl?: string;
  private gasLimit: number;
  private txInterval: number;
  private batchSize: number;
  private readonly intentFile = path.join(config.fatf.stateDir, 'pending.jsonl');
  private submitting = false;

  constructor(opts?: {
    rpcUrl?: string;
    chainId?: number;
    registryAddress?: string;
    privateKey?: string;
    gasLimit?: number;
    batchSize?: number;
    txInterval?: number;
    dryRun?: boolean;
  }) {
    const rpcUrl = opts?.rpcUrl ?? config.publisher.rpcUrl;
    const chainId = opts?.chainId ?? config.publisher.chainId;
    // [AUDIT FIX 2026-12-08 P1] 原实现无条件使用硬编码的 Sepolia RiskRegistry 地址，
    // FATF_RISK_REGISTRY_ADDRESS 被完全忽略 —— 换链/换部署后 FATF 数据会写到旧合约上。
    const registryAddress =
      opts?.registryAddress ??
      config.fatf.riskRegistryAddress ??
      FALLBACK_RISK_REGISTRY_ADDRESS;
    if (config.fatf.only && (chainId !== 11155111 ||
        getAddress(registryAddress) !== FALLBACK_RISK_REGISTRY_ADDRESS)) {
      throw new Error('FATF-only mode requires the approved Sepolia RiskRegistry');
    }
    if (!opts?.registryAddress && !config.fatf.riskRegistryAddress) {
      logger.warn(
        'FATFPublisher: FATF_RISK_REGISTRY_ADDRESS is not set; falling back to the built-in ' +
        'Sepolia RiskRegistry address. Set it explicitly for any other deployment.',
        { registryAddress }
      );
    }
    // [Audit-Fix #7] No longer accept raw privateKey directly; use createKeyManager() factory.
    // The privateKey parameter is kept for backward compat but ignored in production.
    // Never reuse a previous address's deployment or nonce reads for signing.
    this.provider = new JsonRpcProvider(rpcUrl, chainId, config.fatf.only ? { cacheTimeout: -1 } : {});
    this.contract = new Contract(registryAddress, RISK_REGISTRY_ABI, this.provider);
    // [AUDIT FIX 2026-12-08 P1] 原实现只读 config.publisher.dryRun（DRY_RUN），
    // FATF_DRY_RUN（config.fatf.dryRun）完全不门控 FATF 发布 —— 文档化的 FATF dry-run
    // 姿态下依然会发真实交易。两个开关任一为真都视为 dry-run。
    this.dryRun = Boolean(opts?.dryRun || config.fatf.dryRun || config.publisher.dryRun);
    if (requiresIsolatedWriter(chainId, this.dryRun)) {
      throw new Error('Sepolia FATF writes require PUBLISHER_FATF_ONLY and a shared chain write lock');
    }
    if (this.readOnly && !(config.fatf.only && config.fatf.dryRun && config.publisher.dryRun)) {
      throw new Error('FATF_READ_ONLY requires an isolated dual dry run');
    }
    if (config.fatf.only && !this.dryRun) {
      this.chainWriteRedisUrl = config.fatf.chainWriteRedisUrl?.trim();
      if (!this.chainWriteRedisUrl) throw new Error('FATF-only writes require CHAIN_WRITE_REDIS_URL');
    }
    // Only an isolated scheduler has a dedicated gas cap.
    this.gasLimit = Math.min(opts?.gasLimit ?? Infinity, config.fatf.gasLimit,
      config.fatf.only ? Infinity : config.publisher.gasLimit);
    this.batchSize = opts?.batchSize ?? config.publisher.batchSize;
    this.txInterval = opts?.txInterval ?? config.publisher.txInterval;
  }

  /**
   * Initialise: create signer via key manager factory and verify ORACLE_ROLE.
   * [Audit-Fix #7] Uses createKeyManager() instead of `new Wallet(privateKey)`.
   */
  async initialize(): Promise<void> {
    if (this.dryRun) return;
    // [Audit-Fix #7] Use the factory function which enforces KMS in production
    const keyManager = await createKeyManager(this.provider);
    this.signer = await keyManager.getSigner() as AbstractSigner;
    // KMS returns lowercase hex. Normalize without bypassing mixed-case checksums.
    const signerAddress = getAddress(await keyManager.getAddress());
    if (config.fatf.only) {
      if (signerAddress !== SEPOLIA_OWNER || getAddress(await this.signer.getAddress()) !== SEPOLIA_OWNER) {
        throw new Error('FATF-only mode requires the approved Sepolia signer');
      }
      await this.verifyDeployment();
    }

    // Connect contract to signer
    this.contract = this.contract.connect(this.signer) as Contract;

    const oracleRole = await this.contract.ORACLE_ROLE();
    const hasRole = await this.contract.hasRole(oracleRole, signerAddress);

    if (!hasRole) {
      logger.warn('FATFPublisher: signer does NOT have ORACLE_ROLE', {
        signer: signerAddress,
        oracleRole,
      });
      throw new Error(`Address ${signerAddress} lacks ORACLE_ROLE on RiskRegistry`);
    }

    logger.info('FATFPublisher initialised', {
      signer: signerAddress,
      registry: await this.contract.getAddress(),
      dryRun: this.dryRun,
    });
  }

  private async verifyDeployment(): Promise<void> {
    const [network, proxy, slot, impl] = await Promise.all([
      this.provider.getNetwork(),
      this.provider.getCode(FALLBACK_RISK_REGISTRY_ADDRESS),
      this.provider.getStorage(FALLBACK_RISK_REGISTRY_ADDRESS, IMPLEMENTATION_SLOT),
      this.provider.getCode(IMPLEMENTATION),
    ]);
    if (network.chainId !== 11155111n || BigInt(slot) !== BigInt(IMPLEMENTATION)
        || keccak256(proxy) !== '0x864cc9ad53b338b82da1f7cab85ab0b3d5c8861acb422b6fec63cf36234f36a6'
        || keccak256(impl) !== '0xbe57da64766a07cd6fdf39dd9be6fc19c877670a43a4eb4a58b992b328b74350') {
      throw new Error('FATF deployment changed. Reconcile with the approved Sepolia registry.');
    }
  }

  async getAddress(): Promise<string | undefined> {
    return this.dryRun ? undefined : this.signer?.getAddress();
  }

  async healthCheck(): Promise<{ healthy: boolean; error?: string }> {
    if (!this.submitting && existsSync(this.intentFile)) {
      return { healthy: false, error: 'FATF submission pending reconciliation' };
    }
    if (this.dryRun) return { healthy: true };
    try {
      const owner = await this.getAddress();
      if (owner && await this.contract.hasRole(await this.contract.ORACLE_ROLE(), owner)) {
        return { healthy: true };
      }
    } catch {
      return { healthy: false, error: 'FATF registry unavailable' };
    }
    return { healthy: false, error: 'FATF signer unavailable or missing role' };
  }

  /**
   * Publish enriched address risk data on-chain.
   *
   * @param enrichments — Map<address, AddressJurisdiction> from AddressEnricher
   * @returns summary of all publish operations
   */
  async publish(enrichments: Map<string, AddressJurisdiction>): Promise<FATFPublishResult[]> {
    const locks = this.chainWriteRedisUrl
      ? new DistributedLockManager(this.chainWriteRedisUrl, true) : undefined;
    try {
      return await this.publishRun(enrichments, locks);
    } finally {
      await locks?.close();
    }
  }

  private async publishRun(
    enrichments: Map<string, AddressJurisdiction>, locks?: DistributedLockManager,
  ): Promise<FATFPublishResult[]> {
    const results: FATFPublishResult[] = [];
    const total = enrichments.size;

    if (total === 0) {
      logger.info('FATFPublisher: no addresses to publish');
      return results;
    }

    const onlineVerified = [...enrichments.values()].every(jur => jur.onlineVerified === true);
    if (!onlineVerified) {
      if (!this.dryRun) {
        const error = 'FATF online verification required for live updates';
        logger.error(error, { total });
        return Array.from(enrichments, ([address, jur]) => ({
          address, tier: jur.boostedTier ?? 'MEDIUM', txHash: '', status: 'failed', error,
        }));
      }
      logger.warn('FATF snapshot is diagnostic only. Live updates require online verification.', { total });
    }

    // The preview uses a provider only. Check the target at the scheduled
    // run, not at startup, before trusting even an unchanged profile.
    if (this.readOnly) await this.verifyDeployment();
    logger.info('FATFPublisher: starting publish', { total, dryRun: this.dryRun, readOnly: this.readOnly, onlineVerified });

    const budget: RunBudget = { remaining: MAX_RUN_WEI, stopped: false };
    let i = 0;
    for (const [address, jur] of enrichments) {
      i++;

      // Only publish Ethereum addresses (0x + 40 hex)
      if (!address.match(/^0x[0-9a-fA-F]{40}$/)) {
        logger.debug('FATFPublisher: skipping non-Ethereum address', { address, index: i });
        continue;
      }

      if (!isAssignedIso2(jur.iso2)) {
        results.push({ address, tier: jur.boostedTier ?? 'MEDIUM', txHash: '', status: 'skipped',
          reason: 'unresolved' });
        continue;
      }

      if (budget.stopped) {
        results.push({ address, tier: jur.boostedTier ?? 'MEDIUM', txHash: '', status: 'failed',
          error: 'FATF run stopped before submission' });
        continue;
      }

      try {
        const result = locks
          ? await this.withChainLock(locks, budget, renew => this.publishSingle(address, jur, i, total, budget, renew))
          : await this.publishSingle(address, jur, i, total, budget);
        results.push(result);
      } catch (err) {
        results.push({
          address,
          txHash: '',
          status: 'failed',
          tier: jur.boostedTier ?? 'MEDIUM',
          error: (err as Error).message,
        });
        logger.error('FATFPublisher: publish failed for address', {
          address,
          error: (err as Error).message,
          index: i,
        });
      }

      // Rate limit between txs
      if (results.at(-1)?.status === 'success' && this.txInterval > 0 && i < total) {
        await new Promise(r => setTimeout(r, this.txInterval));
      }

      // Log progress every batch
      if (i % this.batchSize === 0) {
        logger.info('FATFPublisher: progress', {
          processed: i,
          total,
          published: results.filter(r => r.status === 'success').length,
          simulated: results.filter(r => r.status === 'dry-run').length,
        });
      }
    }

    const success = results.filter(r => r.status === 'success').length;
    const simulated = results.filter(r => r.status === 'dry-run').length;
    const failed = results.filter(r => r.status === 'failed').length;
    const skipped = results.filter(r => r.status === 'skipped').length;

    logger.info('FATFPublisher: publish complete', {
      total: results.length, success, simulated, failed, skipped, onlineVerified,
      unchanged: results.filter(r => r.reason === 'unchanged').length,
      ineligible: results.filter(r => r.reason === 'ineligible').length,
      rateLimited: results.filter(r => r.reason === 'rate-limited').length,
      maximumWei: String(MAX_RUN_WEI - budget.remaining), readOnly: this.readOnly,
    });

    return results;
  }

  // Hold the same key as daily sync from profile read through receipt and read-back.
  // On contention stop this run, without waiting or retrying another address.
  private async withChainLock(
    locks: DistributedLockManager,
    budget: RunBudget,
    publish: (renew: () => Promise<boolean>) => Promise<FATFPublishResult>,
  ): Promise<FATFPublishResult> {
    const token = await locks.acquireLock(CHAIN_WRITE_RESOURCE, LOCK_TTL_SECONDS, false).catch(() => null);
    if (!token) {
      budget.stopped = true;
      throw new Error('FATF shared chain write lock unavailable');
    }
    let result: FATFPublishResult;
    let released: boolean;
    try {
      result = await publish(() => locks.extendLock(CHAIN_WRITE_RESOURCE, token, LOCK_TTL_SECONDS));
    } finally {
      released = await locks.releaseLock(CHAIN_WRITE_RESOURCE, token).catch(() => false);
      if (!released) budget.stopped = true;
      this.submitting = false;
    }
    if (!released) {
      return { ...result, status: 'failed', error: 'FATF chain write lock lost or release unconfirmed. Reconcile before continuing.' };
    }
    if (result.status === 'success') {
      try {
        unlinkSync(this.intentFile);
        budget.stopped = false;
      } catch {
        return { ...result, status: 'failed', error: 'FATF intent pending reconciliation' };
      }
    }
    return result;
  }

  /**
   * Publish a single enriched address to RiskRegistry.
   */
  private async publishSingle(
    address: string,
    jur: AddressJurisdiction,
    index: number,
    total: number,
    budget: RunBudget,
    renew?: () => Promise<boolean>,
  ): Promise<FATFPublishResult> {
    // Map boostedTier → numeric tier + risk score
    const proposal = this.tierToScore(jur.boostedTier ?? 'MEDIUM');

    // Build tags
    const tags = this.buildTags(jur);

    // Ordinary dry runs are offline. The dedicated preview follows the same
    // profile merge and read-only preflight as a live run.
    if (this.dryRun && !this.readOnly) {
      logger.info('FATFPublisher [DRY RUN]: would publish', {
        address,
        entity: jur.entityName,
        iso2: jur.iso2,
        fatfLevel: jur.fatfLevel,
        tier: jur.boostedTier,
        proposedRiskScore: proposal.riskScore,
        tags,
        index,
        total,
      });
      return {
        address,
        txHash: `dryrun-${address}`,
        status: 'dry-run',
        tier: jur.boostedTier ?? 'MEDIUM',
      };
    }

    // updateRiskProfile replaces every field, including the entire tags array.
    // Historical tags that cannot be decoded are retained verbatim.
    const profile = await this.contract.getRiskProfile(address);
    if (!validUint(profile?.riskScore, 100) || !validUint(profile.tier, 4)
        || !validUint(profile.lastUpdated, 0xffffffff) || typeof profile.isSanctioned !== 'boolean'
        || !Array.isArray(profile.tags) || profile.tags.length > MAX_TAGS_PER_ADDRESS
        || !profile.tags.every((tag: unknown) => typeof tag === 'string' && /^0x[\da-f]{64}$/i.test(tag))) {
      throw new Error('Invalid FATF on-chain profile');
    }
    const previous: string[] = [...profile.tags];
    const existing = new Set(previous.map(tag => tag.toLowerCase()));
    if (!profile.isSanctioned || !Number(profile.lastUpdated)
        || !LIVE_OFAC_TAGS.some(tag => existing.has(tag))
        || !['OpenSanctions-OFAC-SDN', 'OpenSanctions-OFAC-SDN-CSV'].includes(jur.source)
        || jur.address.toLowerCase() !== address.toLowerCase()) {
      return { address, tier: tierToName(Number(profile.tier)), txHash: '', status: 'skipped', reason: 'ineligible' };
    }
    const tierNum = Math.max(Number(profile.tier), scoreToTier(profile.riskScore), proposal.tierNum);
    const riskScore = Math.max(Number(profile.riskScore), tierToScoreFloor(tierNum));
    const tier = tierToName(tierNum);
    const tagsBytes32 = mergeWeeklyTags(previous, tags, jur.fatfLevel);
    if (tagsBytes32.length > MAX_TAGS_PER_ADDRESS) {
      throw new Error('FATF enrichment exceeds MAX_TAGS_PER_ADDRESS. Existing tags retained.');
    }
    if (riskScore === Number(profile.riskScore) && tierNum === Number(profile.tier)
        && tagsBytes32.length === previous.length && tagsBytes32.every((tag, i) => tag === previous[i])) {
      return { address, tier, txHash: '', status: 'skipped', reason: 'unchanged' };
    }

    const interval = Number(await this.contract.MIN_UPDATE_INTERVAL());
    const block = await this.provider.getBlock('latest');
    if (!block || !Number.isSafeInteger(block.timestamp) || !Number.isSafeInteger(interval) || interval <= 0) {
      throw new Error('FATF could not verify contract frequency window');
    }
    if (block.timestamp - Number(profile.lastUpdated) < interval) {
      return { address, tier, txHash: '', status: 'skipped', reason: 'rate-limited', error: 'MIN_UPDATE_INTERVAL' };
    }

    const args = [address, riskScore, tierNum, tagsBytes32, profile.isSanctioned] as const;
    const estimate = this.readOnly
      ? await this.contract.updateRiskProfile.estimateGas(...args, { from: SEPOLIA_OWNER })
      : await this.contract.updateRiskProfile.estimateGas(...args);
    if (typeof estimate !== 'bigint' || estimate < 21000n) throw new Error('Invalid FATF gas estimate');
    const gasLimit = Number((estimate * 12n + 9n) / 10n);
    if (!Number.isSafeInteger(this.gasLimit) || gasLimit > this.gasLimit) {
      throw new Error(`FATF requires ${gasLimit} gas with margin, cap ${this.gasLimit}. No transaction submitted.`);
    }

    // Explicit EIP-1559 fields prevent a signer from silently raising the fee.
    const maxFeePerGas = parseUnits(config.publisher.maxFeePerGas ?? '1', 'gwei');
    const maxPriorityFeePerGas = parseUnits(config.publisher.maxPriorityFeePerGas ?? '0.01', 'gwei');
    const maximumWei = BigInt(gasLimit) * maxFeePerGas;
    budget.stopped = true;
    if (maxFeePerGas <= 0n || maxFeePerGas > MAX_FEE_PER_GAS || maxPriorityFeePerGas < 0n
        || maxPriorityFeePerGas > maxFeePerGas || block.baseFeePerGas == null || block.baseFeePerGas > maxFeePerGas) {
      throw new Error('FATF fee outside EIP-1559 limits');
    }
    if (maximumWei > budget.remaining) throw new Error('FATF run fee budget exhausted');
    const owner = this.readOnly ? SEPOLIA_OWNER : getAddress(await this.signer.getAddress());
    if (this.chainWriteRedisUrl && owner !== SEPOLIA_OWNER) throw new Error('Unexpected FATF signer');
    const nonce = await this.provider.getTransactionCount(owner, 'latest');
    if (!Number.isSafeInteger(nonce) || nonce < 0 || (budget.nextNonce !== undefined && nonce !== budget.nextNonce)
        || nonce !== await this.provider.getTransactionCount(owner, 'pending')) {
      throw new Error('FATF pending nonce. Reconcile before continuing.');
    }
    const gasParams = { type: 2, value: 0n, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas };
    budget.stopped = false;
    try {
      await this.contract.updateRiskProfile.staticCall(...args, this.readOnly ? { ...gasParams, from: owner } : gasParams);
    } catch {
      throw new Error(`FATF preflight failed at gas limit ${gasLimit}; no transaction submitted`);
    }
    if (this.dryRun) {
      const preview = {
        onlineVerified: jur.onlineVerified === true,
        riskScore, tagCount: tagsBytes32.length, estimatedGas: Number(estimate),
        gasLimit, maximumWei: String(maximumWei),
      };
      budget.remaining -= maximumWei;
      logger.info('FATFPublisher: read-only preflight passed', { address, tier, ...preview });
      return { address, tier, txHash: '', status: 'dry-run', preview };
    }

    // Persist before broadcast. A crash, timeout, revert or ambiguous result
    // leaves this exclusive intent in place across restarts. Never retry it.
    budget.stopped = true;
    // Recheck after every simulation while the lease is held. A changed proxy
    // or unreadable deployment stops all remaining submissions in this run.
    if (this.chainWriteRedisUrl) await this.verifyDeployment();
    const registry = await this.contract.getAddress();
    mkdirSync(config.fatf.stateDir, { recursive: true, mode: 0o700 });
    const intent = { owner, registry, address, nonce, maximumWei: String(maximumWei), at: new Date().toISOString() };
    try {
      writeFileSync(this.intentFile, JSON.stringify(intent) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    } catch {
      throw new Error('FATF intent pending or unavailable. Reconcile before continuing.');
    }
    this.submitting = true;
    budget.remaining -= maximumWei;
    let txHash = '';
    try {
      // Atomic token comparison and TTL renewal immediately before submission.
      if (renew && !await renew()) {
        return { address, tier, txHash, status: 'failed', error: 'FATF chain write lock lost before send' };
      }
      const tx = await this.contract.updateRiskProfile(...args, gasParams);
      if (!isHexString(tx.hash, 32)) throw new Error('Invalid transaction hash');
      txHash = tx.hash;
      appendFileSync(this.intentFile, JSON.stringify({ txHash }) + '\n', { flush: true });
      const receipt = await tx.wait(1, CONFIRMATION_TIMEOUT_MS);
      if (receipt?.status !== 1 || receipt.hash !== txHash || !Number.isSafeInteger(receipt.blockNumber)) {
        throw new Error('Unverified receipt');
      }
      const matched = receipt.logs.some((log: { address: string; topics: string[]; data: string }) => {
        if (log.address.toLowerCase() !== registry.toLowerCase()) return false;
        const event = this.contract.interface.parseLog(log);
        return event?.name === 'RiskProfileUpdated' && event.args[0].toLowerCase() === address.toLowerCase()
          && Number(event.args[1]) === riskScore && Number(event.args[2]) === tierNum && event.args[3] === true;
      });
      if (!matched) throw new Error('Missing matching RiskProfileUpdated event');
      const after = await this.contract.getRiskProfile(address, { blockTag: receipt.blockNumber });
      if (Number(after.riskScore) !== riskScore || Number(after.tier) !== tierNum || after.isSanctioned !== true
          || !(Number(after.lastUpdated) > Number(profile.lastUpdated))
          || after.tags.length !== tagsBytes32.length
          || !tagsBytes32.every((tag, i) => tag.toLowerCase() === after.tags[i].toLowerCase())) {
        throw new Error('FATF read-back mismatch');
      }
      const evidence = { receiptBlock: receipt.blockNumber, finalityVerified: false } as const;
      logger.info('FATFPublisher: receipt and profile checked. Verify finality separately.', {
        address, txHash, nonce, ...evidence,
      });
      // A locked write must also confirm the token-checked release first.
      if (!renew) {
        unlinkSync(this.intentFile);
        budget.stopped = false;
      }
      budget.nextNonce = nonce + 1;
      return { address, tier, txHash, status: 'success', ...evidence };
    } catch {
      const error = 'FATF submission not verified. Reconcile original nonce and receipt before continuing.';
      logger.error(error, { address, nonce, txHash });
      return { address, tier, txHash, status: 'failed', error };
    } finally {
      if (!renew) this.submitting = false;
    }
  }

  /**
   * Map a boosted tier string to RiskRegistry numeric values.
   *
   * [Audit 2026-12-07 #08 P3] The previous table (100 / 80 / 60) disagreed with
   * src/riskTier.ts (thresholds 30/50/80/95) and with PolicyEngine.sol
   * (100/75/50). A record written with tier=HIGH but score=60 is read as
   * MEDIUM by every downstream that grades by score, and as HIGH by every
   * downstream that grades by tier. The score now comes from the single
   * source of truth (src/riskTier.ts) so it can never fall below the
   * threshold of its own tier.
   */
  private tierToScore(tier: 'CRITICAL' | 'HIGH' | 'MEDIUM'): { riskScore: number; tierNum: number } {
    const tierNum = nameToTier(tier);
    const riskScore = tierToScoreFloor(tierNum);
    return { riskScore, tierNum };
  }

  /**
   * Build descriptive tags for an enriched address.
   */
  private buildTags(jur: AddressJurisdiction): string[] {
    const tags: string[] = [];

    // Match the retention rules in data-sync/src/chainProfileSync.js so an
    // invalid descriptive tag cannot alternate between the two schedules.
    if (isAssignedIso2(jur.iso2)) {
      if (jur.fatfLevel && Object.hasOwn(FATF_LABELS, jur.fatfLevel)) {
        tags.push(...FATF_LABELS[jur.fatfLevel]);
      }
      tags.push(`country:${jur.iso2}`);
    }

    // OpenSanctions uses this placeholder for unresolved wallet holders.
    if (typeof jur.entityName === 'string' && !/^unknown$/i.test(jur.entityName.trim())
        && !/\p{Cc}/u.test(jur.entityName)) {
      // [AUDIT FIX 2026-12-08 P1] 原实现按 31 *字符* 截断再拼上 7 字节的 'entity:' 前缀，
      // 实际字节数可达 38 > 31 → encodeBytes32String 抛错 → 该地址被记为 failed 并静默丢弃。
      // 现在按 *字节* 预算截断（前缀占 7 字节，实体名只剩 24 字节），且截断点落在字符边界。
      const name = truncateUtf8(jur.entityName.trim(), BYTES32_MAX_BYTES - ENTITY_TAG_PREFIX.length).trimEnd();
      if (name) tags.push(`${ENTITY_TAG_PREFIX}${name}`);
    }

    return tags;
  }
}

export default FATFPublisher;
