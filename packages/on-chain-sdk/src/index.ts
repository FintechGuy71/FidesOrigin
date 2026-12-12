/**
 * FidesOrigin On-Chain SDK —— 主类
 * 直接合约交互：Guard 交易前校验（零 Gas view 调用）+ 风险画像只读查询 + 事件监听。
 *
 * 安全姿态（本次审计修复后）：
 *  - 所有读路径都校验 provider 的 chainId，不匹配直接报错；
 *  - 制裁判定 fail-closed：无法确认时返回 unknown，绝不静默返回「未制裁」；
 *  - HOLD / 引擎不可达 一律报告为「不可执行」，不沿用合约的 fail-open 布尔值。
 */
import {
  Contract,
  type Provider,
  type Listener,
  decodeBytes32String,
  getAddress,
  id,
} from 'ethers';
import {
  COMPLIANCE_ENGINE_ABI,
  MERKLE_REGISTRY_ABI,
  RISK_REGISTRY_ABI,
  STABLE_COIN_ABI,
  SEPOLIA_ADDRESSES,
  SEPOLIA_CHAIN_ID,
  KNOWN_DEPLOYMENT_CHAIN_IDS,
} from './abi';
import {
  Decision,
  RiskTier,
  ChainMismatchError,
  FidesOriginError,
  InvalidAddressError,
  SanctionStatusUnknownError,
  UnauthorizedCallerError,
  type AddressRiskProfile,
  type ContractAddresses,
  type IssuerPolicy,
  type MerkleProofProvider,
  type QuarantineRecord,
  type RiskProfile,
  type RiskProfileUpdatedCallback,
  type SanctionAddedCallback,
  type SanctionCheck,
  type SanctionCheckOptions,
  type SDKOptions,
  type SimulationOutcome,
  type TransferPrecheck,
  type TransferRecordedCallback,
  type TransferSimulation,
  type TransferValidation,
  type TransferValidatedCallback,
} from './types';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ZERO_HASH = '0x' + '00'.repeat(32);

/** OFAC 名单在链上的 leaf 编码（DEPLOYED.md：76 个地址全部 score=100 / tier=4 CRITICAL） */
export const OFAC_RISK_SCORE = 100;
export const OFAC_RISK_TIER = 4;

/** CompliantStableCoin.simulateTransfer 在引擎不可达/未授权时返回的 reason */
export const ENGINE_CHECK_SKIPPED_REASON = 'engine check skipped (unauthorized or unavailable)';

/** IComplianceErrors.sol → error UnauthorizedCaller(address caller) 的选择器 */
const UNAUTHORIZED_CALLER_SELECTOR = id('UnauthorizedCaller(address)').slice(0, 10);

/**
 * 由 decision + reason 推导「是否可执行」。
 *
 * 合约自己的 wouldSucceed 是 fail-open 的：HOLD 也返回 true，
 * 引擎不可达时甚至返回 (true, ALLOW, "engine check skipped ...")。
 * SDK 必须自己按语义判定：
 *  - 引擎不可达/未授权 → engine-unavailable（不可执行）
 *  - BLOCK              → blocked
 *  - HOLD               → held（资金进隔离，不是成功）
 *  - ALLOW / FLAG       → allowed
 */
export function deriveSimulationOutcome(decision: Decision, reason: string): SimulationOutcome {
  if (reason === ENGINE_CHECK_SKIPPED_REASON) return 'engine-unavailable';
  if (decision === Decision.BLOCK) return 'blocked';
  if (decision === Decision.HOLD) return 'held';
  return 'allowed';
}

/**
 * 由 RiskProfileUpdated 事件派生「新增制裁地址」通知。
 * 已部署的 RiskRegistry 没有 SanctionAdded 事件，只有 RiskProfileUpdated，
 * 因此只有在 isSanctioned 为 true 时才算一次制裁新增。
 */
export function deriveSanctionAdded(args: {
  account: string;
  riskScore: number;
  tier: number;
  isSanctioned: boolean;
}): { account: string; reason: string } | null {
  if (!args.isSanctioned) return null;
  return {
    account: args.account,
    reason: `RiskProfileUpdated: riskScore=${args.riskScore} tier=${args.tier} sanctioned=true`,
  };
}

function requireAddress(value: string | undefined, field: string): string {
  if (!value || typeof value !== 'string' || value.trim() === '') {
    throw new InvalidAddressError(field, '必填');
  }
  let checksummed: string;
  try {
    checksummed = getAddress(value);
  } catch {
    throw new InvalidAddressError(field, `不是合法地址（EIP-55 checksum 不符）：${value}`);
  }
  if (checksummed === ZERO_ADDRESS) {
    throw new InvalidAddressError(field, '不允许零地址');
  }
  return checksummed;
}

function resolveExpectedChainId(explicit: number | undefined, addresses: string[]): number | null {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;
  for (const address of addresses) {
    const hit = KNOWN_DEPLOYMENT_CHAIN_IDS[address.toLowerCase()];
    if (hit !== undefined) return hit;
  }
  return null;
}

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

export class FidesOriginSDK {
  private readonly provider: Provider;
  private readonly engine: Contract;
  private readonly registry: Contract;
  private readonly merkleRegistry: Contract | null;
  private readonly addresses: ContractAddresses;
  private readonly expectedChainId: number;
  private readonly strictUnknown: boolean;
  private readonly merkleProofProvider?: MerkleProofProvider;
  private engineRegistry?: Contract;
  private coin?: Contract;

  /**
   * @param addresses 合约地址集（至少需 complianceEngine 与 riskRegistry）
   * @param provider  ethers v6 Provider（如 new JsonRpcProvider(rpcUrl)）
   * @param options   期望链 / 未知地址策略 / Merkle proof 获取器
   */
  constructor(addresses: ContractAddresses, provider: Provider, options: SDKOptions = {}) {
    if (!provider) {
      throw new FidesOriginError('FidesOriginSDK: provider is required', 'PROVIDER_REQUIRED');
    }
    const complianceEngine = requireAddress(addresses?.complianceEngine, 'complianceEngine');
    const riskRegistry = requireAddress(addresses?.riskRegistry, 'riskRegistry');
    const merkleRiskRegistry =
      addresses?.merkleRiskRegistry === undefined
        ? null
        : requireAddress(addresses.merkleRiskRegistry, 'merkleRiskRegistry');

    const expectedChainId = resolveExpectedChainId(options.chainId, [
      complianceEngine,
      riskRegistry,
      merkleRiskRegistry ?? '',
    ]);
    if (expectedChainId === null) {
      throw new FidesOriginError(
        'FidesOriginSDK: 无法确定期望的 chainId —— 请在 options.chainId 中显式声明' +
          '（否则主网 provider 会对测试网地址静默返回「未制裁」）',
        'CHAIN_ID_UNKNOWN'
      );
    }

    this.addresses = { ...addresses, complianceEngine, riskRegistry };
    this.provider = provider;
    this.expectedChainId = expectedChainId;
    this.strictUnknown = options.strictUnknown ?? true;
    this.merkleProofProvider = options.merkleProofProvider;
    this.engine = new Contract(complianceEngine, COMPLIANCE_ENGINE_ABI, provider);
    this.registry = new Contract(riskRegistry, RISK_REGISTRY_ABI, provider);
    this.merkleRegistry = merkleRiskRegistry
      ? new Contract(merkleRiskRegistry, MERKLE_REGISTRY_ABI, provider)
      : null;
  }

  /** 期望的 chainId */
  get chainId(): number {
    return this.expectedChainId;
  }

  /** 是否配置了 MerkleRiskRegistry（OFAC 名单所在） */
  get hasMerkleRegistry(): boolean {
    return this.merkleRegistry !== null;
  }

  /* ── chain-id 闸门 ──────────────────────────────────────────────────────── */

  /**
   * 校验 provider 连接的链与期望链一致。
   * 所有读路径的第一行都调用它 —— 主网 provider 指向测试网地址时必须报错，
   * 而不是读到空档案后回答「未制裁」。
   */
  private async assertChainId(): Promise<void> {
    const network = await this.provider.getNetwork();
    const actual = Number(network.chainId);
    if (actual !== this.expectedChainId) {
      throw new ChainMismatchError(actual, this.expectedChainId);
    }
  }

  /* ── Guard：交易前校验（零 Gas view）──────────────────────────────────── */

  /**
   * 校验一笔转账的合规性（直连引擎路径）。
   *
   * ⚠ 引擎的 validateTransfer 受调用方限制：
   *   AssetComplianceFacet.sol → msg.sender != from 且调用方没有 OPERATOR_ROLE 时
   *   revert UnauthorizedCaller(address)。此时本方法抛 UnauthorizedCallerError，
   *   请改用 precheckTransfer()（免鉴权路径）。
   *
   * @returns { decision, reason } —— decision ∈ Decision.ALLOW / BLOCK / FLAG / HOLD
   */
  async validateTransfer(
    from: string,
    to: string,
    amount: bigint,
    token: string
  ): Promise<TransferValidation> {
    await this.assertChainId();
    try {
      const [decision, reason]: [bigint, string] = await this.engine.validateTransfer(
        from,
        to,
        amount,
        token
      );
      return { decision: Number(decision) as Decision, reason };
    } catch (error) {
      if (isUnauthorizedCaller(error)) {
        throw new UnauthorizedCallerError(
          from,
          '合约要求 msg.sender == from 或调用方持有 OPERATOR_ROLE；' +
            '第三方集成请改用 precheckTransfer()（免鉴权预检）。'
        );
      }
      throw error;
    }
  }

  /**
   * 快速判断一笔转账是否会成功（不被 BLOCK/HOLD）。
   * @returns true = 会成功（ALLOW 或 FLAG 放行）
   */
  async wouldTransferSucceed(
    from: string,
    to: string,
    amount: bigint,
    token: string
  ): Promise<boolean> {
    const { decision } = await this.validateTransfer(from, to, amount, token);
    return decision === Decision.ALLOW || decision === Decision.FLAG;
  }

  /**
   * 免鉴权转账预检 —— 供没有 OPERATOR_ROLE 的第三方使用。
   *
   * 复刻链上引擎的判定逻辑（AssetComplianceFacet._validateTransferLogic /
   * ComplianceViews.evaluateTransfer 中不涉及 PolicyEngine 的分支）：
   *   风险档案 → 制裁/高分 → 收款方黑名单 → 单笔限额 → 日限额 → 冷却期（HOLD）。
   *
   * ⚠ 不评估 PolicyEngine 的规则钩子（SDK 无权限调用策略引擎），
   *   也无法读取引擎的 blockUnknownProfiles 开关 —— 未知地址按 options.strictUnknown
   *   （默认 fail-closed）处理。
   */
  async precheckTransfer(
    from: string,
    to: string,
    amount: bigint,
    token: string,
    options: { strictUnknown?: boolean } = {}
  ): Promise<TransferPrecheck> {
    await this.assertChainId();
    const strictUnknown = options.strictUnknown ?? this.strictUnknown;
    const base = { unknownProfile: false, strictUnknown, policyHooksEvaluated: false };

    if (from === ZERO_ADDRESS || to === ZERO_ADDRESS) {
      return { ...base, decision: Decision.BLOCK, reason: 'Invalid address', wouldSucceed: false };
    }

    const registry = await this.resolveRegistry();
    const [fromProfile, toProfile] = await Promise.all([
      registry.getProfile(from),
      registry.getProfile(to),
    ]);

    const unknownProfile = !fromProfile.exists || !toProfile.exists;
    if (!fromProfile.exists && strictUnknown) {
      return {
        ...base,
        unknownProfile: true,
        decision: Decision.BLOCK,
        reason: 'No profile - fail closed',
        wouldSucceed: false,
      };
    }
    if (!toProfile.exists && strictUnknown) {
      return {
        ...base,
        unknownProfile: true,
        decision: Decision.BLOCK,
        reason: 'No profile - fail closed',
        wouldSucceed: false,
      };
    }

    const risk = (profile: { exists: boolean; sanctioned: boolean; riskScore: bigint }) => {
      if (!profile.exists) return undefined;
      if (profile.sanctioned) return 'Sanctioned';
      if (profile.riskScore >= 95n) return 'Critical';
      if (profile.riskScore >= 80n) return 'High risk';
      return undefined;
    };
    const fromRisk = risk(fromProfile);
    if (fromRisk) {
      return { ...base, decision: Decision.BLOCK, reason: fromRisk, wouldSucceed: false };
    }
    const toRisk = risk(toProfile);
    if (toRisk) {
      return { ...base, decision: Decision.BLOCK, reason: toRisk, wouldSucceed: false };
    }

    const policy: IssuerPolicy = await this.readIssuerPolicy(token);
    if (policy.blockedTokens.some((blocked) => blocked.toLowerCase() === to.toLowerCase())) {
      return { ...base, decision: Decision.BLOCK, reason: 'Dest blocked', wouldSucceed: false };
    }
    if (policy.maxTxAmount > 0n && amount > policy.maxTxAmount) {
      return { ...base, decision: Decision.BLOCK, reason: 'Max tx', wouldSucceed: false };
    }
    if (policy.dailyLimit > 0n) {
      const spent: bigint = await this.engine.getDailySpent(from, token);
      if (spent + amount > policy.dailyLimit) {
        return {
          ...base,
          decision: Decision.BLOCK,
          reason: 'Daily limit exceeded',
          wouldSucceed: false,
        };
      }
    }
    if (policy.cooldownPeriod > 0n) {
      const lastTransfer: bigint = await this.engine.lastTransferTime(from);
      if (lastTransfer !== 0n) {
        const block = await this.provider.getBlock('latest');
        if (!block) {
          throw new FidesOriginError(
            'FidesOriginSDK: 无法读取最新区块时间戳，无法评估冷却期',
            'BLOCK_UNAVAILABLE'
          );
        }
        if (BigInt(block.timestamp) - lastTransfer < policy.cooldownPeriod) {
          return { ...base, decision: Decision.HOLD, reason: 'Cooldown', wouldSucceed: false };
        }
      }
    }

    return {
      ...base,
      unknownProfile,
      decision: Decision.ALLOW,
      reason: 'Transfer allowed',
      wouldSucceed: true,
    };
  }

  /* ── 风险画像（gas-free 只读）─────────────────────────────────────────── */

  /**
   * 获取地址完整风险画像。
   * bytes32 标签解码为可读字符串；tier 数值转 RiskTier 枚举。
   *
   * 字段顺序严格按 RiskRegistry.sol → getRiskProfile：
   *   (riskScore, tier, tags, lastUpdated, sanctioned)
   */
  async getRiskProfile(address: string): Promise<RiskProfile> {
    await this.assertChainId();
    const [riskScore, tier, tags, lastUpdated, sanctioned]: [
      bigint,
      bigint,
      string[],
      bigint,
      boolean
    ] = await this.registry.getRiskProfile(address);
    return {
      riskScore: Number(riskScore),
      tier: Number(tier) as RiskTier,
      tags: (tags as unknown as string[]).map((t) => {
        try {
          return decodeBytes32String(t);
        } catch {
          return t; // 非标准 bytes32 字符串时原样返回
        }
      }),
      lastUpdated: Number(lastUpdated),
      isSanctioned: Boolean(sanctioned),
    };
  }

  /** 地址风险等级（RiskTier 枚举） */
  async getRiskTier(address: string): Promise<RiskTier> {
    await this.assertChainId();
    const tier: bigint = await this.registry.getRiskTier(address);
    return Number(tier) as RiskTier;
  }

  /** 地址风险标签（bytes32 → 可读字符串） */
  async getTags(address: string): Promise<string[]> {
    await this.assertChainId();
    const tags: string[] = await this.registry.getTags(address);
    return tags.map((t) => {
      try {
        return decodeBytes32String(t);
      } catch {
        return t;
      }
    });
  }

  /**
   * 获取地址风险画像（引擎视角，struct 返回）。
   * 对应 IAssetCompliance.RiskProfile，字段顺序 riskScore/tier/tags/lastUpdated/isSanctioned。
   */
  async getAddressRisk(address: string): Promise<AddressRiskProfile> {
    await this.assertChainId();
    const profile = await this.engine.getAddressRisk(address);
    return {
      riskScore: Number(profile.riskScore),
      tier: Number(profile.tier) as RiskTier,
      tags: (profile.tags as string[]).map((t) => {
        try {
          return decodeBytes32String(t);
        } catch {
          return t;
        }
      }),
      lastUpdated: Number(profile.lastUpdated),
      isSanctioned: Boolean(profile.isSanctioned),
    };
  }

  /**
   * 读取发行方策略（8 字段 struct）。
   * ⚠ 必须用 tuple ABI —— 扁平 ABI 会把动态数组的 offset 当成 maxTxAmount 读出静默错误值。
   */
  async getIssuerPolicy(issuer: string): Promise<IssuerPolicy> {
    await this.assertChainId();
    return this.readIssuerPolicy(issuer);
  }

  private async readIssuerPolicy(issuer: string): Promise<IssuerPolicy> {
    const policy = await this.engine.getIssuerPolicy(issuer);
    return {
      maxTxAmount: policy.maxTxAmount,
      dailyLimit: policy.dailyLimit,
      allowMediumRisk: policy.allowMediumRisk,
      allowHighRisk: policy.allowHighRisk,
      blockMixer: policy.blockMixer,
      requireDestinationKYC: policy.requireDestinationKYC,
      cooldownPeriod: policy.cooldownPeriod,
      blockedTokens: (policy.blockedTokens as string[]).map((t) => getAddress(t)),
    };
  }

  /* ── 制裁判定（fail-closed）───────────────────────────────────────────── */

  /**
   * 三态制裁判定。
   *
   * 数据来源：
   *  1. RiskRegistry 档案里的 sanctioned 标志（可枚举，非 OFAC 名单）；
   *  2. MerkleRiskRegistry 的 OFAC 名单 —— 已部署的 76 个 OFAC 地址只以 Merkle root
   *     形式存在于链上（data-sync 只调 updateMerkleRootFromOracle），
   *     链上无法凭地址直接查成员资格，必须带 Merkle proof 才能核验。
   *
   * 因此：拿不到 proof 时状态是 unknown，而不是「未制裁」。
   */
  async getSanctionStatus(
    address: string,
    options: SanctionCheckOptions = {}
  ): Promise<SanctionCheck> {
    await this.assertChainId();
    const registrySanctioned: boolean = await this.registry.isSanctioned(address);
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
          '未配置 merkleRiskRegistry —— 已部署的 OFAC 名单在 MerkleRiskRegistry 上，' +
          '无法确认该地址是否在名单内',
      };
    }

    const merkleRoot: string = await this.merkleRegistry.getMerkleRoot();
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

    const riskScore: bigint = await this.merkleRegistry.getAddressRiskScore(address);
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
        reason:
          '缺少 Merkle proof —— 链上只保存了名单 root，' +
          '没有 proof 无法证明成员资格，也无法证否',
      };
    }

    const merkleVerified: boolean = await this.merkleRegistry.verifyAddress(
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
   * ⚠ fail-closed：无法确认（unknown）时抛 SanctionStatusUnknownError，
   *   绝不静默返回 false。请改用 getSanctionStatus() 显式处理三态。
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

  /**
   * 用 Merkle proof 在链上核验地址是否在 OFAC 名单内。
   * leaf 编码固定为 score=100 / tier=4（DEPLOYED.md 的 OFAC 名单约定）。
   */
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

  /* ── 隔离（hold）真实 API ─────────────────────────────────────────────── */

  /** 读取隔离记录（真实入口：AdminFacet.getQuarantineRecord） */
  async getQuarantineRecord(id: string): Promise<QuarantineRecord> {
    await this.assertChainId();
    const record = await this.engine.getQuarantineRecord(id);
    return {
      from: record.from,
      to: record.to,
      amount: record.amount,
      token: record.token,
      timestamp: Number(record.timestamp),
      released: Boolean(record.released),
      operator: record.operator,
      reason: record.reason,
    };
  }

  /** 隔离记录总数（真实入口：AdminFacet.getQuarantineListLength） */
  async getQuarantineListLength(): Promise<number> {
    await this.assertChainId();
    const length: bigint = await this.engine.getQuarantineListLength();
    return Number(length);
  }

  /** 分页读取隔离记录 id（真实入口：AdminFacet.getQuarantineListPaginated） */
  async getQuarantineListPaginated(offset: number, limit: number): Promise<string[]> {
    await this.assertChainId();
    return this.engine.getQuarantineListPaginated(offset, limit);
  }

  /* ── 转账模拟 ─────────────────────────────────────────────────────────── */

  /**
   * 模拟一笔稳定币转账是否会执行成功。
   *
   * 合约的 wouldSucceed 是 fail-open 的（HOLD 也给 true，引擎不可达也给 true/ALLOW），
   * 本方法按 decision + reason 自行推导：
   *   - HOLD / 引擎不可达 → 明确报告为不可执行；
   *   - 合约原始布尔值保留在 contractWouldSucceed 里供审计对照。
   *
   * @param coinAddress 可选；缺省用 addresses.compliantStableCoin
   */
  async simulateStableCoinTransfer(
    from: string,
    to: string,
    amount: bigint,
    coinAddress?: string
  ): Promise<TransferSimulation> {
    await this.assertChainId();
    const target = coinAddress ?? this.addresses.compliantStableCoin;
    if (!target) {
      throw new FidesOriginError(
        'FidesOriginSDK: simulateStableCoinTransfer 需要合规稳定币地址（addresses.compliantStableCoin 或 coinAddress 参数）',
        'STABLE_COIN_ADDRESS_MISSING'
      );
    }
    const coin = this.getCoinContract(target);
    const [contractWouldSucceed, rawDecision, reason]: [boolean, bigint, string] =
      await coin.simulateTransfer(from, to, amount);
    const decision = Number(rawDecision) as Decision;
    const outcome = deriveSimulationOutcome(decision, reason);
    return {
      wouldSucceed: outcome === 'allowed',
      decision,
      reason,
      outcome,
      contractWouldSucceed: Boolean(contractWouldSucceed),
    };
  }

  /* ── 事件监听 ──────────────────────────────────────────────────────────── */

  /**
   * 监听 TransferValidated 事件（Guard 校验结果）。
   *
   * ⚠ [AUDIT 2026-12-07] 该事件只在 IAssetCompliance.sol:89 声明，apps/contracts
   * 全仓没有任何 emit —— 已部署的 Diamond 上永不触发，本方法是死监听。
   * 需要真实事件请改用 onTransferRecorded()。
   * 保留本方法仅为兼容未来可能补 emit 的 facet。
   * @returns 退订函数
   */
  onTransferValidated(callback: TransferValidatedCallback): () => void {
    const listener: Listener = (
      asset: string,
      from: string,
      to: string,
      amount: bigint,
      decision: bigint,
      reason: string
    ) => {
      callback(asset, from, to, amount, Number(decision) as Decision, reason);
    };
    void this.engine.on('TransferValidated', listener);
    return () => {
      void this.engine.off('TransferValidated', listener);
    };
  }

  /**
   * 监听 TransferRecorded 事件 —— 引擎 postTransferHook 真实发出的唯一转账事件
   * （AssetComplianceFacet.sol:135）。
   *
   * ⚠ success 表示底层转账是否成功，不是合规决策；合规结论请用
   * validateTransfer() / precheckTransfer() / simulateStableCoinTransfer()。
   * @returns 退订函数
   */
  onTransferRecorded(callback: TransferRecordedCallback): () => void {
    const listener: Listener = (
      asset: string,
      from: string,
      to: string,
      amount: bigint,
      success: boolean
    ) => {
      callback(asset, from, to, amount, Boolean(success));
    };
    void this.engine.on('TransferRecorded', listener);
    return () => {
      void this.engine.off('TransferRecorded', listener);
    };
  }

  /**
   * 监听地址风险档案更新（已部署 RiskRegistry 唯一存在的档案事件）。
   */
  onRiskProfileUpdated(callback: RiskProfileUpdatedCallback): () => void {
    const listener: Listener = (
      account: string,
      riskScore: bigint,
      tier: bigint,
      isSanctioned: boolean
    ) => {
      callback(account, Number(riskScore), Number(tier) as RiskTier, Boolean(isSanctioned));
    };
    void this.registry.on('RiskProfileUpdated', listener);
    return () => {
      void this.registry.off('RiskProfileUpdated', listener);
    };
  }

  /**
   * 监听新增制裁地址。
   *
   * 已部署的 RiskRegistry **没有** SanctionAdded 事件（只有未部署的 RiskRegistryV2 有），
   * 所以这里基于真实存在的 RiskProfileUpdated 事件派生：只在 isSanctioned 为 true 时回调。
   */
  onSanctionAdded(callback: SanctionAddedCallback): () => void {
    const listener: Listener = (
      account: string,
      riskScore: bigint,
      tier: bigint,
      isSanctioned: boolean
    ) => {
      const derived = deriveSanctionAdded({
        account,
        riskScore: Number(riskScore),
        tier: Number(tier),
        isSanctioned: Boolean(isSanctioned),
      });
      if (derived) callback(derived.account, derived.reason);
    };
    void this.registry.on('RiskProfileUpdated', listener);
    return () => {
      void this.registry.off('RiskProfileUpdated', listener);
    };
  }

  /** 移除本 SDK 实例注册的全部事件监听 */
  removeAllListeners(): void {
    void this.engine.removeAllListeners();
    void this.registry.removeAllListeners();
    void this.merkleRegistry?.removeAllListeners();
    void this.coin?.removeAllListeners();
  }

  /* ── 内部辅助 ──────────────────────────────────────────────────────────── */

  /** 引擎实际使用的 RiskRegistry（优先读链上配置，失败则退回构造入参） */
  private async resolveRegistry(): Promise<Contract> {
    if (this.engineRegistry) return this.engineRegistry;
    try {
      const address: string = await this.engine.riskRegistry();
      this.engineRegistry =
        address && address !== ZERO_ADDRESS
          ? new Contract(address, RISK_REGISTRY_ABI, this.provider)
          : this.registry;
    } catch {
      this.engineRegistry = this.registry;
    }
    return this.engineRegistry;
  }

  private getCoinContract(address: string): Contract {
    if (!this.coin) {
      this.coin = new Contract(address, STABLE_COIN_ABI, this.provider);
    }
    return this.coin;
  }
}

/* 文档默认地址集（Sepolia）。生产集成应传入自己的地址集。 */
export { SEPOLIA_ADDRESSES, SEPOLIA_CHAIN_ID };

/* 枚举是运行时值（文档示例用 Decision.BLOCK），必须作值导出而非仅 type */
export { Decision, RiskTier };
export {
  ChainMismatchError,
  FidesOriginError,
  InvalidAddressError,
  SanctionStatusUnknownError,
  UnauthorizedCallerError,
};
export type {
  AddressRiskProfile,
  ContractAddresses,
  IssuerPolicy,
  MerkleProofProvider,
  QuarantineRecord,
  RiskProfile,
  RiskProfileUpdatedCallback,
  SanctionAddedCallback,
  SanctionCheck,
  SanctionCheckOptions,
  SDKOptions,
  SimulationOutcome,
  TransferPrecheck,
  TransferRecordedCallback,
  TransferSimulation,
  TransferValidation,
  TransferValidatedCallback,
};
