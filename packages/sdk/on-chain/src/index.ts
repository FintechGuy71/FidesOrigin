/**
 * @deprecated Repository-only compatibility client. New integrations should use
 * @fintechguy71/on-chain-sdk. Both clients share the scoped membership reader.
 * Build from the repository root so the sibling source is available.
 */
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

export { FidesOriginSDK } from './compliance.js';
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
} from './types.js';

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
} from './utils.js';
