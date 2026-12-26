/**
 * FidesOrigin SDK - Main Entry Point
 * Core client, utilities, error handling, and WebSocket support
 */

import type { ClientOptions } from './types';

// Configuration Constants
export {
  DEFAULT_API_BASE_URL,
  DEFAULT_WEBSOCKET_URL,
  DEFAULT_SEPOLIA_RPC_URL,
  DEFAULT_RISK_REGISTRY_ADDRESS,
} from './config';

// Core Client
export { FidesOriginClient } from './client';
export { verifyScreeningDigest } from './screening';
export { isValidChainId, validateChainId, validateAmount, isValidAddress, resolveChainId } from './client';
export type { ClientOptions, FidesOriginConfig, FidesOriginClientConfig } from './types';

// Error Handling
export { FidesOriginError } from './error';
export type { ErrorCode, ErrorContext } from './error';

// Utilities
export {
  isAddress,
  validateAddress,
  formatAddress,
  normalizeAddress,
  getExplorerUrl,
  calculateBackoff,
  sleep,
  generateRequestId,
  deepMerge,
  sanitizeApiKey,
} from './utils';

// WebSocket
export { FidesOriginWebSocket } from './websocket';
export type {
  WebSocketClientOptions,
  WebSocketEventCallback,
  WebSocketErrorCallback,
  WebSocketConnectCallback,
  WebSocketDisconnectCallback,
} from './websocket';

// [P1-1] 文档公开的 risk.ts / rules.ts 此前完全没有从包入口导出 →
// isRisky / RulesManager / createRuleBuilder / RuleTemplates / checkAddress /
// RiskAssessor 在消费方全是 undefined。
// 必须是显式具名导出：两个模块都以 `export * from './types'` 结尾，
// `export *` 会造成重复导出冲突。
export {
  checkAddress,
  checkBatchAddresses,
  isRisky,
  isSafe,
  getRiskColor,
  getRiskLabel,
  filterByRiskLevel,
  sortByRiskScore,
  getRiskStatistics,
  RiskAssessor,
} from './risk';

export {
  RuleBuilder,
  createRuleBuilder,
  RuleTemplates,
  RulesManager,
} from './rules';

export type {
  AddressRisk,
  BatchRiskCheckInput,
  BatchRiskCheckResult,
  BatchRiskCheckResponse,
  Chain,
  CreateRuleRequest,
  IssuerAsset,
  IssuerDecision,
  IssuerEvidence,
  IssuerScreening,
  RiskCheckOptions,
  RiskCheckInput,
  RiskCheckResult,
  Screening,
  ScreeningScope,
  RiskLevel,
  Rule,
  RuleListOptions,
  RuleListResponse,
  RuleStatus,
  UpdateRuleRequest,
} from './types';

// [P3-1] 构建时由 tsup define 注入 package.json 的版本号；此处仅为
// 未经过构建（例如源码直引、测试）的回退值。
declare const __SDK_VERSION__: string | undefined;

// Convenience export
export const fides = {
  version: typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : '0.5.0',
  createClient: async (options: ClientOptions) => new (await import('./client')).FidesOriginClient(options),
  // [Audit 2026-12-07 #18 P3] fides 对象此前只有 version / createClient，
  // 文档里的快速检查流程 fides.checkAddress(...) 直接抛
  // "TypeError: fides.checkAddress is not a function"（被示例的 catch 吞掉，
  // 看起来像网络问题）。checkAddress 一直作为具名导出存在，这里补到便捷对象上。
  checkAddress: (address: string, apiKey: string, options?: Parameters<typeof import('./risk').checkAddress>[2]) =>
    import('./risk').then((m) => m.checkAddress(address, apiKey, options)),
};
