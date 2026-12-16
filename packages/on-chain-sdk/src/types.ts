/**
 * FidesOrigin On-Chain SDK — 类型定义
 * 与合约 IAssetCompliance / RiskRegistry / MerkleRiskRegistry 的链上形状一一对应。
 */

/** 合规决策（对应合约 IAssetCompliance.Decision 枚举序） */
export enum Decision {
  ALLOW = 0, // 放行
  BLOCK = 1, // 阻止（revert transaction）
  FLAG = 2,  // 标记（记录可疑但放行）
  HOLD = 3,  // 冻结（转入托管等待审核）
}

/** 风险等级（对应合约 RiskTier 枚举序） */
export enum RiskTier {
  UNKNOWN = 0,
  LOW = 1,     // 低风险/VIP
  MEDIUM = 2,  // 中风险/灰名单
  HIGH = 3,    // 高风险/黑名单
  CRITICAL = 4 // 极高风险/严重制裁
}

/** 合约地址集（new FidesOriginSDK 的第一个参数） */
export interface ContractAddresses {
  /** GuardedComplianceEngine / DiamondComplianceEngine 地址（validateTransfer 所在） */
  complianceEngine: string;
  /** RiskRegistry 地址（风险画像只读查询所在） */
  riskRegistry: string;
  /** PolicyEngine 地址（可选，预留） */
  policyEngine?: string;
  /** RiskOracle 地址（可选，预留） */
  riskOracle?: string;
  /**
   * MerkleRiskRegistry 地址（可选，但强烈建议）。
   * 注册表未标记且缺少 Merkle 证据时，名单状态为 unknown。
   */
  merkleRiskRegistry?: string;
  /** CompliantStableCoin 地址（可选，用于 simulateStableCoinTransfer） */
  compliantStableCoin?: string;
}

import type { MerkleProofProvider, SanctionCheck } from './sanctions';
export type { MerkleProofProvider, SanctionCheck, SanctionCheckOptions, SanctionStatus } from './sanctions';

/** SDK 构造选项 */
export interface SDKOptions {
  /**
   * 期望的 chainId。
   * 不传时按已知部署地址（KNOWN_DEPLOYMENT_CHAIN_IDS）自动推断；
   * 推断不出则构造时抛错 —— 绝不允许「不知道链却照常读」。
   */
  chainId?: number;
  /**
   * 对「RiskRegistry 中无档案」的未知地址是否按 fail-closed 处理（阻断）。
   * 默认 true。链上引擎自身的 blockUnknownProfiles 开关不可读，故取安全默认值。
   */
  strictUnknown?: boolean;
  /** Merkle proof 获取器（链下） */
  merkleProofProvider?: MerkleProofProvider;
}

/** validateTransfer 的返回 */
export interface TransferValidation {
  decision: Decision;
  reason: string;
}

/** getRiskProfile 的返回（组合 RiskRegistry 的完整画像） */
export interface RiskProfile {
  /** 0-100 风险评分 */
  riskScore: number;
  /** 风险等级 */
  tier: RiskTier;
  /** 标签（如 "exchange", "whale"；bytes32 已解码为可读字符串） */
  tags: string[];
  /** 是否在制裁名单 */
  isSanctioned: boolean;
  /** 最后更新时间（unix 秒） */
  lastUpdated: number;
}

/**
 * getAddressRisk 的返回 —— 对应 IAssetCompliance.RiskProfile。
 * 字段顺序与合约 struct 一致：riskScore, tier, tags, lastUpdated, isSanctioned。
 */
export interface AddressRiskProfile {
  riskScore: number;
  tier: RiskTier;
  tags: string[];
  lastUpdated: number;
  isSanctioned: boolean;
}

/**
 * getIssuerPolicy 的返回 —— 对应 IAssetCompliance.IssuerPolicy（8 个字段）。
 * blockedTokens 是动态数组：扁平 ABI 会把 offset 当成 maxTxAmount 读出静默错误值。
 */
export interface IssuerPolicy {
  maxTxAmount: bigint;
  dailyLimit: bigint;
  allowMediumRisk: boolean;
  allowHighRisk: boolean;
  blockMixer: boolean;
  requireDestinationKYC: boolean;
  cooldownPeriod: bigint;
  blockedTokens: string[];
}

/**
 * 隔离（hold）记录 —— 对应 LibComplianceStorage.QuarantineRecord（8 个字段）。
 * 仓库中不存在 getHeldFunds / getHoldRecord 这类接口，真实入口见
 * Diamond AdminFacet.getQuarantineRecord / getQuarantineListPaginated。
 */
export interface QuarantineRecord {
  from: string;
  to: string;
  amount: bigint;
  token: string;
  timestamp: number;
  released: boolean;
  operator: string;
  reason: string;
}

/** 转账模拟的结论分类 */
export type SimulationOutcome =
  /** 可以执行 */
  | 'allowed'
  /** 被阻止 */
  | 'blocked'
  /** 被冻结进隔离（不可执行） */
  | 'held'
  /** 引擎不可达/未授权，判定不可信（不可执行） */
  | 'engine-unavailable';

/** 转账模拟结果 */
export interface TransferSimulation {
  /** 是否可以执行 —— 只有 outcome === 'allowed' 才为 true */
  wouldSucceed: boolean;
  /** 合约返回的 decision */
  decision: Decision;
  /** 合约返回的 reason */
  reason: string;
  /** 归一化后的结论 */
  outcome: SimulationOutcome;
  /** 合约自己返回的 wouldSucceed（原样保留，便于审计对照；HOLD 时合约会错误地返回 true） */
  contractWouldSucceed: boolean;
}

/** 免鉴权预检结果（供无 OPERATOR_ROLE 的第三方使用） */
export interface TransferPrecheck {
  decision: Decision;
  reason: string;
  wouldSucceed: boolean;
  /** 发送方或接收方在 RiskRegistry 中没有档案 */
  unknownProfile: boolean;
  /** 本次预检使用的未知地址策略 */
  strictUnknown: boolean;
  /** 是否已评估 PolicyEngine 规则钩子（当前恒为 false：SDK 无权限调用策略引擎） */
  policyHooksEvaluated: boolean;
}

/** TransferValidated 事件回调 */
export type TransferValidatedCallback = (
  asset: string,
  from: string,
  to: string,
  amount: bigint,
  decision: Decision,
  reason: string
) => void;

/**
 * TransferRecorded 事件回调。
 *
 * [AUDIT 2026-12-07] 这是引擎 postTransferHook 真实发出的事件
 * （AssetComplianceFacet.sol:135）；TransferValidated 虽在 IAssetCompliance.sol:89
 * 声明，但全仓无任何 emit，永不触发。
 * ⚠ success 表示底层转账是否成功，不是合规决策。
 */
export type TransferRecordedCallback = (
  asset: string,
  from: string,
  to: string,
  amount: bigint,
  success: boolean
) => void;

/** SanctionAdded 事件回调 */
export type SanctionAddedCallback = (account: string, reason: string) => void;

/** RiskProfileUpdated 事件回调 */
export type RiskProfileUpdatedCallback = (
  account: string,
  riskScore: number,
  tier: RiskTier,
  isSanctioned: boolean
) => void;

/* ── 错误类型 ──────────────────────────────────────────────────────────────── */

/** SDK 错误基类 */
export class FidesOriginError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'FidesOriginError';
    this.code = code;
  }
}

/** 合约地址非法（零地址 / 非法 checksum） */
export class InvalidAddressError extends FidesOriginError {
  constructor(field: string, detail: string) {
    super(`FidesOriginSDK: addresses.${field} 非法 —— ${detail}`, 'INVALID_ADDRESS');
    this.name = 'InvalidAddressError';
  }
}

/** provider 的 chainId 与期望链不符 */
export class ChainMismatchError extends FidesOriginError {
  readonly actualChainId: number;
  readonly expectedChainId: number;
  constructor(actual: number, expected: number) {
    super(
      `FidesOriginSDK: provider chainId=${actual} 与期望链 chainId=${expected} 不符 —— 已拒绝读链上数据`,
      'CHAIN_ID_MISMATCH'
    );
    this.name = 'ChainMismatchError';
    this.actualChainId = actual;
    this.expectedChainId = expected;
  }
}

/**
 * 引擎 validateTransfer 的调用方受限。
 * 合约要求 msg.sender == from 或持有 OPERATOR_ROLE，否则 revert UnauthorizedCaller(address)。
 */
export class UnauthorizedCallerError extends FidesOriginError {
  readonly caller: string;
  constructor(caller: string, detail: string) {
    super(
      `FidesOriginSDK: 引擎拒绝了本次 validateTransfer 调用（UnauthorizedCaller）—— ${detail}`,
      'UNAUTHORIZED_CALLER'
    );
    this.name = 'UnauthorizedCallerError';
    this.caller = caller;
  }
}

/** 制裁状态无法确认 —— 禁止当作「未制裁」使用 */
export class SanctionStatusUnknownError extends FidesOriginError {
  readonly check: SanctionCheck;
  constructor(check: SanctionCheck) {
    super(
      `FidesOriginSDK: 制裁状态无法确认（unknown）—— ${check.reason}。` +
        '无法确认时必须按受限处理，禁止当作「未制裁」。',
      'SANCTION_STATUS_UNKNOWN'
    );
    this.name = 'SanctionStatusUnknownError';
    this.check = check;
  }
}
