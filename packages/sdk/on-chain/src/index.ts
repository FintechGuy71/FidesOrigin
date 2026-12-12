// ============================================================================
// DEPRECATED — 孤儿的第二套链上 SDK 实现，不要在新代码中使用。
// ----------------------------------------------------------------------------
// [Audit 2026-12-07 #18] 本包（packages/sdk/on-chain，@fidesorigin/on-chain-sdk）
// 与 packages/on-chain-sdk（@fintechguy71/on-chain-sdk）包装同一套已部署合约，但它：
//   * 不在 pnpm workspace 内（pnpm-workspace.yaml 的 packages/* 不匹配孙目录），
//     因此没有 node_modules、无法被 pnpm --filter 构建、也没有任何 CI / 测试；
//   * 没有发布流程（无 publishConfig、无 publish 脚本、无 workflow），包名
//     @fidesorigin/on-chain-sdk 在 npmjs 上不存在（registry 返回 404）；
//   * 仓库内零运行时引用（只有自身文件与注释提到它）。
//
// [AUDIT FIX 2026-12-10] 原「三条 P1 缺陷在本包未修复」已**全部修复**：
//   1. chain-id 校验 —— 构造器强制要求显式 options.chainId（否则抛
//      FidesOriginError / CHAIN_ID_UNKNOWN）；所有读/写路径首行调用 assertChainId()，
//      provider 链不匹配即抛 ChainMismatchError，且在接触合约之前就拒绝。
//   2. 制裁查询 fail-closed —— 新增 getSanctionStatus() 同时读 RiskRegistry 与
//      MerkleRiskRegistry（已部署 OFAC 名单所在，DEPLOYED.md:71 / :83）；
//      无法确认（缺 proof / 未配置注册表 / root 为空）时 isSanctioned() 抛
//      SanctionStatusUnknownError，绝不静默返回 false。
//   3. validateTransfer 识别 UnauthorizedCaller —— 抛 UnauthorizedCallerError 并
//      给出「改用免鉴权路径」的可操作提示；其它错误原样上抛。
//
// ⚠ 仍然建议改用 packages/on-chain-sdk（已全部修复，且有 CI / 测试 / 发布流程）。
//   正确做法是删除整个包（本机删除命令被策略拒绝，故此处标注 DEPRECATED）。
//
// dist/ 已于 2026-12-10 随本次修复重建（tsc + tsconfig.cjs.json + write-esm-pkg.cjs，
// 三步均 EXIT=0），因此按路径 require 本目录不再拿到旧的 fail-open 行为。
// ============================================================================

/**
 * @fileoverview FidesOrigin On-Chain SDK
 * 
 * TypeScript SDK for direct smart contract interaction with FidesOrigin protocol.
 * Provides type-safe access to ComplianceEngine, RiskRegistry, PolicyEngine, and RiskOracle.
 * 
 * @example
 * ```typescript
 * import { FidesOriginSDK } from '@fidesorigin/on-chain-sdk';
 * 
 * // [AUDIT FIX 2026-12-10 P1-1] options.chainId 现为必填
 * const sdk = new FidesOriginSDK(addresses, provider, undefined, { chainId: 11155111 });
 * const result = await sdk.validateTransfer(from, to, amount, asset);
 * if (result.decision === Decision.BLOCK) {
 *   console.warn('Transfer blocked:', result.reason);
 * }
 * ```
 */

export { FidesOriginSDK } from './compliance';
export { 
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
  // [AUDIT FIX 2026-12-10] 三条 P1 修复引入的类型与错误
  type SDKOptions,
  type MerkleProofProvider,
  type SanctionStatus,
  type SanctionCheck,
  type SanctionCheckOptions,
  FidesOriginError,
  ChainMismatchError,
  UnauthorizedCallerError,
  SanctionStatusUnknownError,
} from './types';

export {
  formatDecision,
  formatRiskTier,
  isBlocked,
  parseRiskProfile,
  getRiskColor,
  getRiskIcon,
  isValidAddress,
  shortenAddress,
  formatAmount,
} from './utils';
