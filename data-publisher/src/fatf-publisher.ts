import { Contract, JsonRpcProvider, TransactionResponse, AbstractSigner } from 'ethers';
import { AddressJurisdiction } from './address-enricher';
import { stringToBytes32 as safeStringToBytes32, truncateUtf8, BYTES32_MAX_BYTES } from './address-utils';
import { config } from './config';
import logger from './logger';
// [Audit-Fix #7] Import createKeyManager factory to avoid bypassing KMS in production
import { createKeyManager } from './kms-key-manager';
// [Audit 2026-12-07 #08 P3] tier→score 的唯一事实源（阈值 30/50/80/95）。
import { nameToTier, tierToScoreFloor } from './riskTier';

/** 实体标签前缀（占 7 字节），用于给实体名预留 bytes32 字节预算。 */
const ENTITY_TAG_PREFIX = 'entity:';

/** Minimal RiskRegistry ABI — only updateRiskProfile(). */
// [P0-3 FIX] 两处对齐 v3.1.0 合约：updateRiskProfile 的 score 为 uint8（原 uint256 选择器必 revert）；
//            getRiskProfile 是函数返回 5 字段（原误抄 riskProfiles 公共 mapping 的 7 字段 getter 形状）
const RISK_REGISTRY_ABI = [
  'function updateRiskProfile(address addr, uint8 riskScore, uint8 tier, bytes32[] tags, bool isSanctioned)',
  'function getRiskProfile(address addr) view returns (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned)',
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

/** Result of a single publish operation. */
export interface FATFPublishResult {
  address: string;
  txHash: string;
  /** 'skipped' = the on-chain rate-limit window has not elapsed yet. */
  status: 'success' | 'failed' | 'dry-run' | 'skipped';
  tier: string;
  error?: string;
}

/**
 * FATFPublisher — publishes FATF-enriched address risk data to the
 * RiskRegistry contract on-chain.
 *
 * Uses its own signer (the deployer / oracle account) separate from the
 * main publisher, because FATF data uses a dedicated oracle role.
 */
export class FATFPublisher {
  private provider: JsonRpcProvider;
  private contract: Contract;
  // [Audit-Fix #7] Changed from concrete Wallet to AbstractSigner to support KMS
  private signer!: AbstractSigner;
  private dryRun: boolean;
  private gasLimit: number;
  private txInterval: number;
  private batchSize: number;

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
      process.env.FATF_RISK_REGISTRY_ADDRESS ??
      FALLBACK_RISK_REGISTRY_ADDRESS;
    if (!opts?.registryAddress && !process.env.FATF_RISK_REGISTRY_ADDRESS) {
      logger.warn(
        'FATFPublisher: FATF_RISK_REGISTRY_ADDRESS is not set; falling back to the built-in ' +
        'Sepolia RiskRegistry address. Set it explicitly for any other deployment.',
        { registryAddress }
      );
    }
    // [Audit-Fix #7] No longer accept raw privateKey directly; use createKeyManager() factory.
    // The privateKey parameter is kept for backward compat but ignored in production.
    this.provider = new JsonRpcProvider(rpcUrl, chainId);
    this.contract = new Contract(registryAddress, RISK_REGISTRY_ABI, this.provider);
    // [AUDIT FIX 2026-12-08 P1] 原实现只读 config.publisher.dryRun（DRY_RUN），
    // FATF_DRY_RUN（config.fatf.dryRun）完全不门控 FATF 发布 —— 文档化的 FATF dry-run
    // 姿态下依然会发真实交易。两个开关任一为真都视为 dry-run。
    this.dryRun = Boolean(opts?.dryRun || config.fatf.dryRun || config.publisher.dryRun);
    // A FATF-specific cap may tighten the global budget, never raise it.
    this.gasLimit = Math.min(opts?.gasLimit ?? Infinity, config.fatf.gasLimit, config.publisher.gasLimit);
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
    const signerAddress = await keyManager.getAddress();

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

  /**
   * Publish enriched address risk data on-chain.
   *
   * @param enrichments — Map<address, AddressJurisdiction> from AddressEnricher
   * @returns summary of all publish operations
   */
  async publish(enrichments: Map<string, AddressJurisdiction>): Promise<FATFPublishResult[]> {
    const results: FATFPublishResult[] = [];
    const total = enrichments.size;

    if (total === 0) {
      logger.info('FATFPublisher: no addresses to publish');
      return results;
    }

    logger.info('FATFPublisher: starting publish', { total, dryRun: this.dryRun });

    let i = 0;
    for (const [address, jur] of enrichments) {
      i++;

      // Only publish Ethereum addresses (0x + 40 hex)
      if (!address.match(/^0x[0-9a-fA-F]{40}$/)) {
        logger.debug('FATFPublisher: skipping non-Ethereum address', { address, index: i });
        continue;
      }

      try {
        const result = await this.publishSingle(address, jur, i, total);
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
      if (!this.dryRun && this.txInterval > 0 && i < total) {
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

    logger.info('FATFPublisher: publish complete', { total: results.length, success, simulated, failed, skipped });

    return results;
  }

  /**
   * Publish a single enriched address to RiskRegistry.
   */
  private async publishSingle(
    address: string,
    jur: AddressJurisdiction,
    index: number,
    total: number,
  ): Promise<FATFPublishResult> {
    // Map boostedTier → numeric tier + risk score
    const { riskScore, tierNum } = this.tierToScore(jur.boostedTier ?? 'MEDIUM');

    // Build tags
    const tags = this.buildTags(jur);
    const tagsBytes32 = tags.map(t => this.stringToBytes32(t));

    // DRY RUN
    if (this.dryRun) {
      logger.info('FATFPublisher [DRY RUN]: would publish', {
        address,
        entity: jur.entityName,
        iso2: jur.iso2,
        fatfLevel: jur.fatfLevel,
        tier: jur.boostedTier,
        riskScore,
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

    // [Audit 2026-12-07 #08 P2] 链上频率限制预检。
    // RiskRegistry.MIN_UPDATE_INTERVAL = 1 小时，且是【按地址】的：
    // 同一地址在窗口内的第二次 updateRiskProfile 会 revert UpdateTooFrequent。
    // 主 publisher 与 FATF oracle 写的是同一个 RiskRegistry，两个链路在同一小时内
    // 写同一个地址时，FATF 这一笔会白烧 gas 并被记成 failed（制裁数据静默丢失）。
    // 现在发交易之前先读链上 lastUpdated，命中窗口就直接跳过。
    const rateLimited = await this.checkRateLimit(address);
    if (rateLimited) {
      logger.warn('FATFPublisher: skipped — the address was updated on-chain within the rate-limit window', {
        address,
        index,
        total,
        lastUpdated: rateLimited.lastUpdated,
      });
      return {
        address,
        txHash: '',
        status: 'skipped',
        tier: jur.boostedTier ?? 'MEDIUM',
        error: rateLimited.reason,
      };
    }

    // A supplied gasLimit bypasses automatic estimation. Simulate the exact
    // update at that cap before signing. A failed RPC must also block this item.
    const args = [address, riskScore, tierNum, tagsBytes32, true] as const;
    if (!Number.isSafeInteger(this.gasLimit) || this.gasLimit < 21000) {
      throw new Error('Invalid FATF gas limit');
    }
    try {
      await this.contract.updateRiskProfile.staticCall(...args, { gasLimit: this.gasLimit });
    } catch {
      throw new Error(`FATF preflight failed at gas limit ${this.gasLimit}; no transaction submitted`);
    }

    // Build gas params
    // [Audit-Fix #33] Gas params: In production, consider adding maxFeePerGas and maxPriorityFeePerGas
    // overrides from config to prevent gas price spikes from draining the oracle wallet.
    const feeData = await this.provider.getFeeData();
    const gasParams: any = { gasLimit: this.gasLimit };
    if (feeData.maxFeePerGas) gasParams.maxFeePerGas = feeData.maxFeePerGas;
    if (feeData.maxPriorityFeePerGas) gasParams.maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;
    else if (feeData.gasPrice) gasParams.gasPrice = feeData.gasPrice;

    // Send transaction
    const tx: TransactionResponse = await this.contract.updateRiskProfile(...args, gasParams);

    // [Audit 2026-12-07 #08 P2] 加确认超时，避免交易不出块时无限期挂起。
    const receipt = await tx.wait(1, CONFIRMATION_TIMEOUT_MS);

    const status = receipt && receipt.status === 1 ? 'success' : 'failed';

    logger.debug('FATFPublisher: tx confirmed', {
      address,
      txHash: tx.hash,
      status,
      gasUsed: receipt?.gasUsed?.toString(),
      blockNumber: receipt?.blockNumber,
    });

    return {
      address,
      txHash: tx.hash,
      status,
      tier: jur.boostedTier ?? 'MEDIUM',
    };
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
   * Check whether the on-chain profile was updated inside the contract's
   * rate-limit window.
   *
   * @returns null when the address may be written, otherwise the reason.
   */
  private async checkRateLimit(
    address: string,
  ): Promise<{ lastUpdated: number; reason: string } | null> {
    let lastUpdated = 0;
    try {
      const profile = await this.contract.getRiskProfile(address);
      lastUpdated = Number(profile?.lastUpdated ?? 0);
    } catch (error) {
      // A failed read must not block the write: the contract itself is the
      // authority and will reject the transaction if it is too frequent.
      logger.warn('FATFPublisher: could not read the on-chain profile, proceeding with the write', {
        address,
        error: (error as Error).message,
      });
      return null;
    }
    if (!lastUpdated) return null;

    let interval = 3600;
    try {
      const value = await this.contract.MIN_UPDATE_INTERVAL();
      if (value) interval = Number(value);
    } catch {
      // Older deployments may not expose the getter — keep the default.
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const elapsed = nowSec - lastUpdated;
    if (elapsed >= 0 && elapsed < interval) {
      return {
        lastUpdated,
        reason:
          `The on-chain profile was updated ${elapsed}s ago; the contract requires ` +
          `${interval}s between updates (MIN_UPDATE_INTERVAL).`,
      };
    }
    return null;
  }

  /**
   * Build descriptive tags for an enriched address.
   */
  private buildTags(jur: AddressJurisdiction): string[] {
    const tags: string[] = ['ofac-sdn', 'sanctioned'];

    if (jur.fatfLevel === 'blacklist') {
      tags.push('fatf-blacklist');
      tags.push('fatf-call-for-action');
    } else if (jur.fatfLevel === 'greylist') {
      tags.push('fatf-greylist');
      tags.push('fatf-increased-monitoring');
    }

    if (jur.iso2) {
      tags.push(`country:${jur.iso2}`);
    }

    if (jur.entityName) {
      // [AUDIT FIX 2026-12-08 P1] 原实现按 31 *字符* 截断再拼上 7 字节的 'entity:' 前缀，
      // 实际字节数可达 38 > 31 → encodeBytes32String 抛错 → 该地址被记为 failed 并静默丢弃。
      // 现在按 *字节* 预算截断（前缀占 7 字节，实体名只剩 24 字节），且截断点落在字符边界。
      const name = truncateUtf8(jur.entityName, BYTES32_MAX_BYTES - ENTITY_TAG_PREFIX.length);
      tags.push(`${ENTITY_TAG_PREFIX}${name}`);
    }

    return tags;
  }

  /**
   * Convert a string to a Solidity bytes32 hex string.
   * Uses ethers.encodeBytes32String for short strings, safely truncates
   * longer strings at UTF-8 byte boundaries.
   */
  private stringToBytes32(str: string): string {
    return safeStringToBytes32(str);
  }
}

export default FATFPublisher;
