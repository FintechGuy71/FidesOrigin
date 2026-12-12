import { ethers, Provider, Signer, Contract } from 'ethers';
import {
  Decision,
  RiskTier,
  OperationType,
  type ContractAddresses,
  type RiskProfile,
  type IssuerPolicy,
  type WalletPolicy,
  type Operation,
  type TransferValidationResult,
  type OperationSimulationResult,
  type ContractRiskInfo,
  type SDKOptions,
  type MerkleProofProvider,
  type SanctionCheck,
  type SanctionCheckOptions,
  ChainMismatchError,
  FidesOriginError,
  SanctionStatusUnknownError,
  UnauthorizedCallerError,
} from './types';
import {
  ComplianceEngineABI,
  RiskRegistryABI,
  PolicyEngineABI,
  RiskOracleABI,
  CompliantStableCoinABI,
  MerkleRiskRegistryABI,
} from './abis';

/**
 * Decode a bytes32 tag into a readable string.
 *
 * [Audit 2026-12-07 #18 P2] RiskRegistry.addTag(address, bytes32) 接受任意
 * bytes32（merkle 派生的标签就是原始哈希）。ethers v6 的 decodeBytes32String
 * 要求 NUL 结尾的 UTF-8 字符串，遇到非 UTF-8 的 32 字节会抛
 * 'invalid bytes32 string - no null terminator' —— 此前没有 try/catch，
 * 一个畸形标签就会让整个 getRiskProfile / getTags 调用 reject，
 * 与 RPC 失败无法区分。现在解码失败时回退为原始 hex。
 */
/**
 * CompliantStableCoin.simulateTransfer 在引擎不可达/未授权时返回的 reason
 * （CompliantStableCoin.sol:376）。出现该 reason 时合约的 wouldSucceed 为 true，
 * 但合规检查实际并未执行，绝不能当成「可以转账」。
 */
const ENGINE_CHECK_SKIPPED_REASON = 'engine check skipped (unauthorized or unavailable)';

function decodeTagSafe(value: string): string {
  try {
    return ethers.decodeBytes32String(value);
  } catch {
    return value;
  }
}

/** IComplianceErrors.sol:8 -> error UnauthorizedCaller(address caller) 的选择器 */
const UNAUTHORIZED_CALLER_SELECTOR = ethers.id('UnauthorizedCaller(address)').slice(0, 10);

/** 全零 bytes32（merkle root 尚未发布时的取值） */
const ZERO_HASH = '0x' + '00'.repeat(32);

/** OFAC 名单 leaf 编码（DEPLOYED.md:83 —— 76 个地址全部 score=100 / tier=4 CRITICAL） */
const OFAC_RISK_SCORE = 100;
const OFAC_RISK_TIER = 4;

/**
 * [AUDIT FIX 2026-12-10 P1-3] 识别引擎抛出的 UnauthorizedCaller(address) 自定义错误。
 * 合约要求 msg.sender == from 或调用方持有 OPERATOR_ROLE（AssetComplianceFacet.sol）。
 */
function isUnauthorizedCaller(error: unknown): boolean {
  const candidate = error as {
    data?: unknown;
    reason?: unknown;
    message?: unknown;
    info?: { error?: { data?: unknown } };
    error?: { data?: unknown };
  };
  const data =
    candidate?.data ??
    candidate?.info?.error?.data ??
    candidate?.error?.data ??
    candidate?.reason;
  if (typeof data === 'string' && data.toLowerCase().startsWith(UNAUTHORIZED_CALLER_SELECTOR)) {
    return true;
  }
  const message = String(candidate?.message ?? error ?? '');
  return /UnauthorizedCaller/i.test(message);
}

/**
 * FidesOrigin On-Chain SDK
 * 
 * Provides type-safe interaction with FidesOrigin smart contracts.
 * All view functions are gas-free. Write functions require a signer.
 */
export class FidesOriginSDK {
  private provider: Provider;
  private signer?: Signer;
  private expectedChainId: number;
  private merkleRegistry: Contract | null;
  private merkleProofProvider?: MerkleProofProvider;

  public complianceEngine: Contract;
  public riskRegistry: Contract;
  public policyEngine: Contract;
  public riskOracle: Contract;

  constructor(
    addresses: ContractAddresses,
    provider: Provider,
    signer?: Signer,
    options?: SDKOptions
  ) {
    this.provider = provider;
    this.signer = signer;

    // [AUDIT FIX 2026-12-10 P1-1] 期望链必须显式声明。本包不做「按已知地址推断链」的兜底：
    // 推断不出就构造失败，绝不允许「不知道链却照常读」—— 主网 provider 指向测试网地址会静默读到
    // 空档案并回答「未制裁」。
    const chainId = options?.chainId;
    if (typeof chainId !== 'number' || !Number.isFinite(chainId)) {
      throw new FidesOriginError(
        'FidesOriginSDK: 必须显式传入 options.chainId —— ' +
          '否则主网 provider 会对测试网地址静默返回「未制裁」',
        'CHAIN_ID_UNKNOWN'
      );
    }
    this.expectedChainId = chainId;
    this.merkleRegistry = null;
    this.merkleProofProvider = options?.merkleProofProvider;

    const contractRunner = signer || provider;

    // [Critical Fix] Validate contract addresses before use — prevent zero-address / phishing
    const validateContractAddress = (addr: string, name: string): string => {
      if (!addr || typeof addr !== 'string') {
        throw new Error(`Missing ${name} address`);
      }
      if (!/^0x[a-fA-F0-9]{40}$/.test(addr)) {
        throw new Error(`Invalid ${name} address format: ${addr}`);
      }
      const lower = addr.toLowerCase();
      if (lower === '0x0000000000000000000000000000000000000000') {
        throw new Error(`${name} address must not be the zero address`);
      }
      try {
        ethers.getAddress(addr); // validates EIP-55 checksum
      } catch {
        throw new Error(`Invalid EIP-55 checksum for ${name}: ${addr}`);
      }
      return addr;
    };

    this.complianceEngine = new ethers.Contract(
      validateContractAddress(addresses.complianceEngine, 'complianceEngine'),
      ComplianceEngineABI,
      contractRunner
    );
    this.riskRegistry = new ethers.Contract(
      validateContractAddress(addresses.riskRegistry, 'riskRegistry'),
      RiskRegistryABI,
      contractRunner
    );
    this.policyEngine = new ethers.Contract(
      validateContractAddress(addresses.policyEngine, 'policyEngine'),
      PolicyEngineABI,
      contractRunner
    );
    this.riskOracle = new ethers.Contract(
      validateContractAddress(addresses.riskOracle, 'riskOracle'),
      RiskOracleABI,
      contractRunner
    );

    // [AUDIT FIX 2026-12-10 P1-2] MerkleRiskRegistry —— 已部署的 OFAC 名单所在。
    this.merkleRegistry = addresses.merkleRiskRegistry
      ? new ethers.Contract(
          validateContractAddress(addresses.merkleRiskRegistry, 'merkleRiskRegistry'),
          MerkleRiskRegistryABI,
          contractRunner
        )
      : null;
  }

  /** 期望的 chainId */
  get chainId(): number {
    return this.expectedChainId;
  }

  /* -- chain-id 闸门 --------------------------------------------------------- */

  /**
   * [AUDIT FIX 2026-12-10 P1-1] 校验 provider 连接的链与期望链一致。
   * 所有读/写路径的第一行都调用它 —— 主网 provider 指向测试网地址时必须报错，
   * 而不是读到空档案后回答「未制裁」。
   */
  private async assertChainId(): Promise<void> {
    const network = await this.provider.getNetwork();
    const actual = Number(network.chainId);
    if (actual !== this.expectedChainId) {
      throw new ChainMismatchError(actual, this.expectedChainId);
    }
  }

  // ============================================================================
  // Risk Profile Queries (Gas-free)
  // ============================================================================

  /**
   * Get full risk profile for an address
   */
  async getRiskProfile(address: string): Promise<RiskProfile> {
    await this.assertChainId();
    // [AUDIT FIX 2026-12-09 P0] 字段顺序必须与 abis.ts:65 的 ABI 声明一致：
    // (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned)。
    // 链上 RiskRegistry.sol:745-751 的返回顺序相同。
    // 原实现按旧顺序解构为 [.., isSanctioned, lastUpdated]，于是位置 3 的
    // lastUpdated（uint256 时间戳，恒为非零）被当成制裁标志 —— 任何更新过档案的
    // 地址都被误报为「已制裁」；位置 4 的 bool 又被当成时间戳，lastUpdated 恒为
    // 1970-01-01。abis.ts 的 [AUDIT FIX 2026-09-18 R3-M21] 只修了 ABI 声明，
    // 消费端一直是坏的。
    const [riskScore, tier, tags, lastUpdated, isSanctioned] = await this.riskRegistry.getRiskProfile(address);
    return {
      riskScore: Number(riskScore),
      tier: Number(tier) as RiskTier,
      tags: tags.map((t: string) => decodeTagSafe(t)),
      isSanctioned: Boolean(isSanctioned),
      lastUpdated: new Date(Number(lastUpdated) * 1000),
    };
  }

  /**
   * [AUDIT FIX 2026-12-10 P1-2] 三态制裁判定。
   *
   * 数据来源：
   *  1. RiskRegistry 档案里的 sanctioned 标志（可枚举，非 OFAC 名单）；
   *  2. MerkleRiskRegistry 的 OFAC 名单 —— 已部署的 76 个 OFAC 地址只以 Merkle root 形式
   *     存在于链上（DEPLOYED.md:83），链上无法凭地址直接查成员资格，必须带 proof 核验。
   *
   * 因此：拿不到 proof 时状态是 unknown，而不是「未制裁」。
   */
  async getSanctionStatus(
    address: string,
    options: SanctionCheckOptions = {}
  ): Promise<SanctionCheck> {
    await this.assertChainId();
    const registrySanctioned: boolean = await this.riskRegistry.isSanctioned(address);
    if (registrySanctioned) {
      return {
        status: 'sanctioned',
        sanctioned: true,
        registrySanctioned: true,
        merkleVerified: null,
        merkleRoot: null,
        merkleRiskScore: null,
        reason: 'RiskRegistry 档案被标记为 sanctioned',
      };
    }

    if (!this.merkleRegistry) {
      return {
        status: 'unknown',
        sanctioned: null,
        registrySanctioned: false,
        merkleVerified: null,
        merkleRoot: null,
        merkleRiskScore: null,
        reason:
          '未配置 merkleRiskRegistry —— 已部署的 OFAC 名单在 MerkleRiskRegistry 上，无法确认该地址是否在名单内',
      };
    }
    const merkle = this.merkleRegistry;

    const merkleRoot: string = await merkle.getMerkleRoot();
    if (!merkleRoot || merkleRoot === ZERO_HASH) {
      return {
        status: 'unknown',
        sanctioned: null,
        registrySanctioned: false,
        merkleVerified: null,
        merkleRoot: merkleRoot ?? null,
        merkleRiskScore: null,
        reason: 'Merkle root 为空 —— OFAC 名单尚未发布，无法确认',
      };
    }

    const riskScore: bigint = await merkle.getAddressRiskScore(address);
    if (riskScore >= BigInt(OFAC_RISK_SCORE)) {
      return {
        status: 'sanctioned',
        sanctioned: true,
        registrySanctioned: false,
        merkleVerified: null,
        merkleRoot,
        merkleRiskScore: Number(riskScore),
        reason: 'MerkleRiskRegistry 上该地址的风险分已达制裁阈值',
      };
    }

    const proof =
      options.proof ??
      (this.merkleProofProvider ? await this.merkleProofProvider(address, merkleRoot) : null);
    if (!proof) {
      return {
        status: 'unknown',
        sanctioned: null,
        registrySanctioned: false,
        merkleVerified: null,
        merkleRoot,
        merkleRiskScore: Number(riskScore),
        reason: '缺少 Merkle proof —— 链上只保存了名单 root，没有 proof 无法证明成员资格，也无法证否',
      };
    }

    const merkleVerified: boolean = await merkle.verifyAddress(
      address,
      OFAC_RISK_SCORE,
      OFAC_RISK_TIER,
      proof
    );
    if (merkleVerified) {
      return {
        status: 'sanctioned',
        sanctioned: true,
        registrySanctioned: false,
        merkleVerified: true,
        merkleRoot,
        merkleRiskScore: Number(riskScore),
        reason: 'Merkle proof 在链上核验通过 —— 该地址在 OFAC 名单内',
      };
    }
    return {
      status: 'clear',
      sanctioned: false,
      registrySanctioned: false,
      merkleVerified: false,
      merkleRoot,
      merkleRiskScore: Number(riskScore),
      reason: 'RiskRegistry 未标记，且 Merkle proof 核验未通过 —— 已确认不在名单内',
    };
  }

  /**
   * 地址是否在制裁名单。
   *
   * [AUDIT FIX 2026-12-10 P1-2] fail-closed：无法确认（unknown）时抛 SanctionStatusUnknownError，
   * 绝不静默返回 false。需要三态请直接用 getSanctionStatus()。
   */
  async isSanctioned(address: string, options: SanctionCheckOptions = {}): Promise<boolean> {
    const check = await this.getSanctionStatus(address, options);
    if (check.status === 'unknown') {
      throw new SanctionStatusUnknownError(check);
    }
    return check.sanctioned === true;
  }

  /** 当前 OFAC/Merkle 名单 root */
  async getMerkleRoot(): Promise<string> {
    await this.assertChainId();
    if (!this.merkleRegistry) {
      throw new FidesOriginError(
        'FidesOriginSDK: 未配置 merkleRiskRegistry，无法读取 OFAC 名单 root',
        'MERKLE_REGISTRY_MISSING'
      );
    }
    return this.merkleRegistry.getMerkleRoot();
  }

  /** 用 Merkle proof 在链上核验地址是否在 OFAC 名单内（leaf 固定 score=100 / tier=4） */
  async verifyOfacMembership(address: string, proof: string[]): Promise<boolean> {
    await this.assertChainId();
    if (!this.merkleRegistry) {
      throw new FidesOriginError(
        'FidesOriginSDK: 未配置 merkleRiskRegistry，无法核验 OFAC 名单',
        'MERKLE_REGISTRY_MISSING'
      );
    }
    return this.merkleRegistry.verifyAddress(address, OFAC_RISK_SCORE, OFAC_RISK_TIER, proof);
  }

  /** Get risk tier (0=UNKNOWN, 1=LOW, 2=MEDIUM, 3=HIGH) */
  async getRiskTier(address: string): Promise<RiskTier> {
    await this.assertChainId();
    const tier = await this.riskRegistry.getRiskTier(address);
    return Number(tier) as RiskTier;
  }

  /** Get risk score (0-100) */
  async getRiskScore(address: string): Promise<number> {
    await this.assertChainId();
    const score = await this.riskRegistry.getRiskScore(address);
    return Number(score);
  }

  /**
   * Check if address has a specific tag.
   *
   * [AUDIT 2026-12-07] 已部署的 RiskRegistry 没有 hasTag(address,bytes32)
   * （只有未部署的 RiskRegistryV2 有）。原实现直接调用该选择器，任何调用都会
   * 以「function selector not recognized」revert。改为读 getTags 后在客户端比对。
   */
  async hasTag(address: string, tag: string): Promise<boolean> {
    await this.assertChainId();
    const wanted = ethers.encodeBytes32String(tag).toLowerCase();
    const tags: string[] = await this.riskRegistry.getTags(address);
    return tags.some((t: string) => t.toLowerCase() === wanted);
  }

  /** Get all tags for an address */
  async getTags(address: string): Promise<string[]> {
    await this.assertChainId();
    const tags = await this.riskRegistry.getTags(address);
    return tags.map((t: string) => decodeTagSafe(t));
  }

  /** Get contract risk info from ComplianceEngine (returns string contractType) */
  async getContractRisk(address: string): Promise<ContractRiskInfo> {
    await this.assertChainId();
    const [verified, riskScore, contractType] = await this.complianceEngine.getContractRisk(address);
    return {
      verified,
      riskScore: Number(riskScore),
      contractType,
    };
  }

  // ============================================================================
  // Transfer Validation (Gas-free)
  // ============================================================================

  /**
   * Validate a transfer through the compliance engine
   * @returns Decision and reason string
   */
  async validateTransfer(
    from: string,
    to: string,
    amount: bigint,
    assetContract: string
  ): Promise<TransferValidationResult> {
    await this.assertChainId();
    try {
      const [decision, reason] = await this.complianceEngine.validateTransfer(from, to, amount, assetContract);
      return {
        wouldSucceed: [Decision.ALLOW, Decision.FLAG].includes(Number(decision)),
        decision: Number(decision) as Decision,
        reason,
      };
    } catch (error) {
      // [AUDIT FIX 2026-12-10 P1-3] 合约要求 msg.sender == from 或调用方持有 OPERATOR_ROLE，
      // 第三方调用会以不透明 revert 失败。识别后抛出可操作的错误类型。
      if (isUnauthorizedCaller(error)) {
        throw new UnauthorizedCallerError(
          from,
          '合约要求 msg.sender == from 或调用方持有 OPERATOR_ROLE；第三方集成请改用免鉴权路径。'
        );
      }
      throw error;
    }
  }

  /** Quick check: would transfer succeed? */
  async wouldTransferSucceed(
    from: string,
    to: string,
    amount: bigint,
    assetContract: string
  ): Promise<boolean> {
    // [AUDIT FIX 2026-12-10 P1-3] 改为委托 validateTransfer，复用链闸门与 UnauthorizedCaller 映射。
    const result = await this.validateTransfer(from, to, amount, assetContract);
    return result.wouldSucceed;
  }

  // ============================================================================
  // Operation Validation (Gas-free)
  // ============================================================================

  /**
   * Validate a wallet operation
   */
  async simulateOperation(
    walletOwner: string,
    op: Operation,
    wallet: string
  ): Promise<OperationSimulationResult> {
    await this.assertChainId();
    // [Audit 2026-12-07 #18 P2] 原实现把 riskScore 恒定写成 0、tier 恒定写成
    // UNKNOWN —— 任何操作（包括针对被制裁目标的操作）读到的都是「无风险」。
    // 现在并发读取引擎自己的评估结果（analyzeOperationRisk）。
    const [[decision, reason], assessment] = await Promise.all([
      this.complianceEngine.validateOperation(
        walletOwner,
        this._toSolidityOp(op),
        wallet
      ),
      this.analyzeOperationRisk(op),
    ]);
    return {
      wouldSucceed: [Decision.ALLOW, Decision.FLAG].includes(Number(decision)),
      decision: Number(decision) as Decision,
      reason,
      riskScore: assessment.riskScore,
      tier: assessment.tier,
    };
  }

  /**
   * Analyze operation risk characteristics
   */
  async analyzeOperationRisk(op: Operation): Promise<{ riskScore: number; tier: RiskTier; factors: string }> {
    await this.assertChainId();
    const [riskScore, tier, factors] = await this.complianceEngine.analyzeOperationRisk(this._toSolidityOp(op));
    return {
      riskScore: Number(riskScore),
      tier: Number(tier) as RiskTier,
      factors,
    };
  }

  // ============================================================================
  // Policy Queries (Gas-free)
  // ============================================================================

  /** Get issuer policy for a specific asset */
  async getIssuerPolicy(issuer: string): Promise<IssuerPolicy> {
    await this.assertChainId();
    const policy = await this.complianceEngine.getIssuerPolicy(issuer);
    return this._parseIssuerPolicy(policy);
  }

  /** Get daily spent amount for an account on an asset */
  async getDailySpent(account: string, asset: string): Promise<bigint> {
    await this.assertChainId();
    return this.complianceEngine.getDailySpent(account, asset);
  }

  /**
   * Get default issuer policy.
   *
   * [AUDIT 2026-12-07] PolicyEngine.defaultIssuerPolicy 是 public 状态变量的
   * 自动 getter，Solidity 会省略结构体里的动态数组成员，因此该路径拿不到
   * blockedTokens —— _parseIssuerPolicy 会把它填成空数组。
   * 要读完整 8 字段策略请用 getIssuerPolicy(issuer)。
   */
  async getDefaultIssuerPolicy(): Promise<IssuerPolicy> {
    await this.assertChainId();
    const policy = await this.policyEngine.defaultIssuerPolicy();
    return this._parseIssuerPolicy(policy);
  }

  // ============================================================================
  // StableCoin Integration Helpers
  // ============================================================================

  /** Get a CompliantStableCoin contract instance */
  getStableCoinContract(address: string): Contract {
    // [AUDIT FIX 2026-09-18 R3-L14] 原直接使用地址（构造函数的零地址/校验和
    // 验证被绕过）。补 ethers.getAddress 校验（非法/零地址抛错）。
    const checked = ethers.getAddress(address);
    if (checked === ethers.ZeroAddress) throw new Error('Zero address not allowed');
    return new ethers.Contract(checked, CompliantStableCoinABI, this.signer || this.provider);
  }

  /** Simulate a stablecoin transfer */
  async simulateStableCoinTransfer(
    coinAddress: string,
    from: string,
    to: string,
    amount: bigint
  ): Promise<TransferValidationResult> {
    await this.assertChainId();
    const coin = this.getStableCoinContract(coinAddress);
    const [, rawDecision, reason] = await coin.simulateTransfer(from, to, amount);
    const decision = Number(rawDecision) as Decision;
    // [AUDIT FIX 2026-12-09 P0] 合约返回的 wouldSucceed 是 fail-open 的，不能直接
    // 透传：CompliantStableCoin.sol:373 `return (d != BLOCK, d, r)` —— HOLD(3) 也
    // 返回 true，而 HOLD 的语义是资金进隔离而非转账成功；:376 引擎不可达/未授权时
    // 更是返回 (true, ALLOW, "engine check skipped ...")，把「未做合规检查」报成
    // 「可以转账」。原实现原样透传该布尔值，调用方据此放行会直接绕过合规。
    // 这里与 validateTransfer（本文件 :176）保持同一判据，并与
    // packages/on-chain-sdk/src/index.ts:77 的 deriveSimulationOutcome 对齐：
    // 只有 ALLOW / FLAG 算可执行，HOLD 与引擎不可达一律不算。
    const engineUnavailable = reason === ENGINE_CHECK_SKIPPED_REASON;
    const wouldSucceed = !engineUnavailable && (decision === Decision.ALLOW || decision === Decision.FLAG);
    return {
      wouldSucceed,
      decision,
      reason,
    };
  }

  // ============================================================================
  // Quarantine Management
  // ============================================================================
  //
  // [AUDIT 2026-12-07] 原实现调用 releaseHold / getHeldFunds / getAllHoldRecords /
  // getHoldRecord —— 这四个函数在已部署合约里根本不存在（apps/contracts 全仓 grep
  // 零命中），任何调用都会以「function selector not recognized」revert。
  // 真实入口是 AdminFacet 的隔离（quarantine）API：
  //   releaseQuarantine / getQuarantineRecord / getQuarantineListLength /
  //   getQuarantineListPaginated。
  //
  // getHeldFunds(owner, asset) 没有链上对应物：隔离记录按 quarantineId 存储，
  // 合约不维护「某地址在某资产上的隔离总额」聚合量，因此该方法已移除；
  // 请用 getHoldRecord(id) 逐条读取后自行汇总。

  /** Release a quarantine record by ID (caller must hold OPERATOR_ROLE on the Diamond). */
  async releaseHold(holdId: string): Promise<ethers.TransactionReceipt> {
    if (!this.signer) throw new Error('Signer required for write operations');
    await this.assertChainId();
    if (!/^0x[0-9a-fA-F]{64}$/.test(holdId)) throw new Error('Invalid hold ID');
    const tx = await this.complianceEngine.releaseQuarantine(holdId);
    const receipt = await tx.wait();
    // [R3-L14] tx.wait() 在网络异常时可返回 null
    if (!receipt || receipt.status !== 1) throw new Error('Transaction failed: releaseQuarantine reverted or dropped');
    return receipt;
  }

  /** Get all quarantine record IDs (one page covering the whole list). */
  async getAllHoldRecords(): Promise<string[]> {
    await this.assertChainId();
    const total: bigint = await this.complianceEngine.getQuarantineListLength();
    if (total === 0n) return [];
    return this.complianceEngine.getQuarantineListPaginated(0, total);
  }

  /** Get quarantine record details. */
  async getHoldRecord(holdId: string): Promise<{ owner: string; asset: string; amount: bigint; timestamp: Date; reason: string; released: boolean }> {
    if (!/^0x[0-9a-fA-F]{64}$/.test(holdId)) throw new Error('Invalid hold ID');
    await this.assertChainId();
    const record = await this.complianceEngine.getQuarantineRecord(holdId);
    return {
      owner: record.from,
      asset: record.token,
      amount: record.amount,
      timestamp: new Date(Number(record.timestamp) * 1000),
      reason: record.reason,
      released: Boolean(record.released),
    };
  }

  // ============================================================================
  // Event Listeners
  // ============================================================================

  /**
   * Listen for compliance validation events. Returns unsubscribe function.
   *
   * [AUDIT 2026-12-07] ⚠ TransferValidated 只在 IAssetCompliance.sol:89 声明，
   * apps/contracts 全仓没有任何 emit —— 已部署的 Diamond 上该事件永不触发，
   * 本方法因此是死监听。引擎真实发出的是 TransferRecorded
   * （AssetComplianceFacet.postTransferHook），请改用 onTransferRecorded()。
   * 保留本方法仅为兼容未来可能补 emit 的 facet。
   */
  onTransferValidated(
    callback: (asset: string, from: string, to: string, amount: bigint, decision: Decision, reason: string) => void
  ): () => void {
    this.complianceEngine.on('TransferValidated', callback);
    return () => this.complianceEngine.off('TransferValidated', callback);
  }

  /**
   * Listen for the engine's real post-transfer record event.
   *
   * 对应 AssetComplianceFacet.postTransferHook 发出的
   * TransferRecorded(asset, from, to, amount, success)。
   * 注意 success 是底层转账是否成功，不是合规决策。
   */
  onTransferRecorded(
    callback: (asset: string, from: string, to: string, amount: bigint, success: boolean) => void
  ): () => void {
    this.complianceEngine.on('TransferRecorded', callback);
    return () => this.complianceEngine.off('TransferRecorded', callback);
  }

  /**
   * Listen for sanction additions. Returns unsubscribe function.
   *
   * [AUDIT 2026-12-07] 已部署的 RiskRegistry 没有 SanctionAdded 事件（只有未部署的
   * RiskRegistryV2 有），原实现订阅它 → 永不触发。改为从真实存在的
   * RiskProfileUpdated 派生：仅当 isSanctioned 为 true 时回调。
   */
  onSanctionAdded(callback: (account: string, reason: string) => void): () => void {
    const listener = (
      account: string,
      riskScore: bigint,
      tier: bigint,
      isSanctioned: boolean
    ) => {
      if (!isSanctioned) return;
      callback(
        account,
        'RiskProfileUpdated: riskScore=' + Number(riskScore) + ' tier=' + Number(tier) + ' sanctioned=true'
      );
    };
    this.riskRegistry.on('RiskProfileUpdated', listener);
    return () => this.riskRegistry.off('RiskProfileUpdated', listener);
  }

  /** Remove all listeners */
  removeAllListeners(): void {
    this.complianceEngine.removeAllListeners();
    this.riskRegistry.removeAllListeners();
    this.policyEngine.removeAllListeners();
    this.riskOracle.removeAllListeners();
  }

  // ============================================================================
  // Internal Helpers
  // ============================================================================

  private _toSolidityOp(op: Operation): any {
    return {
      opType: op.opType,
      target: op.target,
      value: op.value,
      data: op.data,
      token: op.token,
      tokenAmount: op.tokenAmount,
      chainId: op.chainId,
    };
  }

  /**
   * [AUDIT 2026-12-07] 链上 IssuerPolicy 是 8 字段 struct（含 address[] blockedTokens）。
   * PolicyEngine.defaultIssuerPolicy 的自动 getter 省略动态数组成员，此时
   * policy.blockedTokens 为 undefined —— 统一降级为空数组。
   */
  private _parseIssuerPolicy(policy: any): IssuerPolicy {
    return {
      maxTxAmount: policy.maxTxAmount,
      dailyLimit: policy.dailyLimit,
      allowMediumRisk: policy.allowMediumRisk,
      allowHighRisk: policy.allowHighRisk,
      blockMixer: policy.blockMixer,
      requireDestinationKYC: policy.requireDestinationKYC,
      cooldownPeriod: Number(policy.cooldownPeriod),
      blockedTokens: ((policy.blockedTokens ?? []) as string[]).map((t) => ethers.getAddress(t)),
    };
  }
}
