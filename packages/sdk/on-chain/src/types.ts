/**
 * Core TypeScript types for FidesOrigin On-Chain SDK
 * Mirrors the Solidity enums and structs from IAssetCompliance and IWalletCompliance
 */

/** 合规决策类型 */
export enum Decision {
  ALLOW = 0,   // 放行
  BLOCK = 1,   // 阻止
  FLAG = 2,    // 标记
  HOLD = 3,    // 冻结
}

/** 风险等级 */
export enum RiskTier {
  UNKNOWN = 0,  // 未知
  LOW = 1,      // 低风险
  MEDIUM = 2,   // 中风险
  HIGH = 3,     // 高风险
  // [Audit 2026-12-07 #18 P2] 合约枚举有 5 个成员
  // （IAssetCompliance.sol:20-26: UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL），
  // 而 RiskRegistry.getRiskTier 对每一个被制裁地址返回 CRITICAL(4)。
  // 此前本 SDK 漏掉 CRITICAL → 最高危档位在 formatRiskTier / getRiskColor /
  // getRiskIcon 里全部落到 'Unknown' / 灰色 ❓ 分支，被制裁地址看起来「未分类」。
  // 与 packages/on-chain-sdk/src/types.ts 保持一致。
  CRITICAL = 4, // 极高风险（已制裁）
}

/** 钱包操作类型 */
export enum OperationType {
  TRANSFER = 0,
  CONTRACT_CALL = 1,
  TOKEN_APPROVE = 2,
  TOKEN_TRANSFER = 3,
  TOKEN_TRANSFER_FROM = 4,
  SWAP = 5,
  BRIDGE = 6,
  STAKE = 7,
  UNSTAKE = 8,
  CLAIM = 9,
  DELEGATE = 10,
  GOVERNANCE_VOTE = 11,
}

/** 合约地址配置 */
export interface ContractAddresses {
  complianceEngine: string;
  riskRegistry: string;
  policyEngine: string;
  riskOracle: string;
  /**
   * [AUDIT FIX 2026-12-10 P1-2] MerkleRiskRegistry 地址（可选，但强烈建议）。
   * 已部署的 OFAC 名单在这份合约上（DEPLOYED.md:71 / :83），RiskRegistry 上没有 merkle 逻辑；
   * 不配置时制裁判定只能是 unknown（fail-closed，绝不静默返回「未制裁」）。
   */
  merkleRiskRegistry?: string;
}

/** 风险档案 */
export interface RiskProfile {
  riskScore: number;      // 0-100
  tier: RiskTier;
  tags: string[];
  isSanctioned: boolean;
  lastUpdated: Date;
}

/** 资产发行方策略 */
export interface IssuerPolicy {
  maxTxAmount: bigint;
  dailyLimit: bigint;
  allowMediumRisk: boolean;
  allowHighRisk: boolean;
  blockMixer: boolean;
  requireDestinationKYC: boolean;
  cooldownPeriod: number;
  /**
   * [AUDIT 2026-12-07] 链上 IssuerPolicy 是 8 字段 struct，此前本类型漏掉第 8 个
   * 成员 blockedTokens（IAssetCompliance.sol:38-47）。
   * PolicyEngine.defaultIssuerPolicy 的自动 getter 省略该动态数组，此时为 []。
   */
  blockedTokens: string[];
}

/** 钱包策略 */
export interface WalletPolicy {
  maxTxValue: bigint;
  maxTokenTxAmount: bigint;
  dailyEthLimit: bigint;
  dailyTokenLimit: bigint;
  blockContractCalls: boolean;
  blockUnknownTokens: boolean;
  requireWhitelist: boolean;
  allowedDex: string[];
  blockedContracts: string[];
  /**
   * [AUDIT 2026-12-07] 链上是 bytes32[]（IWalletCompliance.WalletPolicy 的第 10 个
   * 成员），地址左补零成 bytes32；此处保留为 hex 字符串数组。
   * 注意：PolicyEngine 自己的 WalletPolicy 是另一个类型（bool blockUnknownToken +
   * address[] whitelistedContracts），两者不可互换。
   */
  whitelistedContracts: string[];
}

/** 钱包操作 */
export interface Operation {
  opType: OperationType;
  target: string;
  value: bigint;
  data: string;
  token: string;
  tokenAmount: bigint;
  chainId: number;
}

/** 转账验证结果 */
export interface TransferValidationResult {
  wouldSucceed: boolean;
  decision: Decision;
  reason: string;
}

/** 操作模拟结果 */
export interface OperationSimulationResult {
  wouldSucceed: boolean;
  decision: Decision;
  reason: string;
  riskScore: number;
  tier: RiskTier;
}

/** 合约风险信息 */
export interface ContractRiskInfo {
  verified: boolean;
  riskScore: number;
  contractType: string;
}


/* -- [AUDIT FIX 2026-12-10] 三条 P1 的类型与错误定义 ---------------------------
 * 依据 packages/sdk/on-chain/src/index.ts 的 DEPRECATED 横幅所列 3 条 P1，
 * 修复语义与 packages/on-chain-sdk/src/types.ts 对齐。
 * ------------------------------------------------------------------------- */

/** SDK 构造选项 */
export interface SDKOptions {
  /**
   * 期望的 chainId（必填）。
   * 本包不做「按已知地址推断链」的兜底 —— 推断不出就必须显式声明，
   * 绝不允许「不知道链却照常读」：主网 provider 指向测试网地址会静默读到空档案并回答「未制裁」。
   */
  chainId: number;
  /** OFAC / Merkle proof 获取器（链下）。拿不到时制裁状态为 unknown（fail-closed）。 */
  merkleProofProvider?: MerkleProofProvider;
}

/** OFAC / Merkle 名单的链下 proof 获取器 */
export type MerkleProofProvider = (
  address: string,
  merkleRoot: string
) => Promise<string[] | null> | string[] | null;

/** 制裁判定三态 */
export type SanctionStatus = 'sanctioned' | 'clear' | 'unknown';

/** 制裁判定详情 */
export interface SanctionCheck {
  /** 命中的注册表或集合。混合根的成员资格不能证明某个来源列名。 */
  scope: 'risk-registry' | 'merkle-root' | null;
  status: SanctionStatus;
  /** true=已制裁，false=已确认未制裁，null=无法确认 */
  sanctioned: boolean | null;
  /** RiskRegistry 档案里的 sanctioned 标志 */
  registrySanctioned: boolean;
  /** Merkle 名单核验结果；null=未提供 proof / 未配置注册表 */
  merkleVerified: boolean | null;
  /** MerkleRiskRegistry 当前 root（null=未配置或读取失败） */
  merkleRoot: string | null;
  /** MerkleRiskRegistry 上记录的逐地址风险分（0=未写入） */
  merkleRiskScore: number | null;
  /** 结论依据 */
  reason: string;
}

/** 制裁判定选项 */
export interface SanctionCheckOptions {
  /** 该地址在当前 merkleRoot 下的 Merkle proof（不提供则状态为 unknown） */
  proof?: string[];
}

/* -- 错误类型 --------------------------------------------------------------- */

/** SDK 错误基类 */
export class FidesOriginError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'FidesOriginError';
    this.code = code;
  }
}

/** provider 的 chainId 与期望链不符 */
export class ChainMismatchError extends FidesOriginError {
  readonly actualChainId: number;
  readonly expectedChainId: number;
  constructor(actual: number, expected: number) {
    super(
      'FidesOriginSDK: provider chainId=' + actual + ' 与期望链 chainId=' + expected +
        ' 不符 —— 已拒绝读链上数据',
      'CHAIN_ID_MISMATCH'
    );
    this.name = 'ChainMismatchError';
    this.actualChainId = actual;
    this.expectedChainId = expected;
  }
}

/** 引擎 validateTransfer 的调用方受限（msg.sender != from 且无 OPERATOR_ROLE） */
export class UnauthorizedCallerError extends FidesOriginError {
  readonly caller: string;
  constructor(caller: string, detail: string) {
    super(
      'FidesOriginSDK: 引擎拒绝了本次 validateTransfer 调用（UnauthorizedCaller）—— ' + detail,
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
      'FidesOriginSDK: 制裁状态无法确认（unknown）—— ' + check.reason +
        '。无法确认时必须按受限处理，禁止当作「未制裁」。',
      'SANCTION_STATUS_UNKNOWN'
    );
    this.name = 'SanctionStatusUnknownError';
    this.check = check;
  }
}
