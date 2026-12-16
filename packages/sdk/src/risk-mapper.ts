import type {
  AddressRisk,
  BatchRiskCheckResponse,
  BatchRiskCheckResult,
  RiskCheckResult,
  RiskLevel,
} from './types';
import { FidesOriginError } from './error';

const RISK_LEVELS = new Set<RiskLevel>(['low', 'medium', 'high', 'critical', 'unknown']);

/** Preserve uncertainty instead of silently converting it into a safe assessment. */
export function normalizeRiskLevel(value: unknown): RiskLevel {
  if (typeof value !== 'string') return 'unknown';
  const normalized = value.toLowerCase() as RiskLevel;
  return RISK_LEVELS.has(normalized) ? normalized : 'unknown';
}

export function toAddressRisk(result: RiskCheckResult): AddressRisk {
  // [P2-2] 空响应体（204 / 空 body）不得被解引用 —— 抛结构化的 SDK 错误
  if (!result || typeof result !== 'object') {
    throw new FidesOriginError('Empty response body for address risk', 'API_ERROR');
  }
  const level = normalizeRiskLevel(result.risk_level ?? result.overallLevel);
  return {
    address: result.address,
    chain: result.chain,
    type: result.addressType || 'unknown',
    knownAddress: result.knownAddress ?? result.known_address ?? result.screening?.known_address
      ?? (level === 'unknown' ? false : undefined),
    risk: {
      score: result.risk_score ?? result.overallScore ?? 0,
      level,
      confidence: result.confidence ?? null,
    },
    flags: (result.risk_factors ?? result.flags ?? []).map((factor) => (
      typeof factor === 'string' ? factor : factor.name || 'suspicious_activity'
    ) as AddressRisk['flags'][number]),
    assessedAt: result.screening?.evaluated_at ?? result.timestamp ?? null,
    ...(result.screening ? { screening: result.screening } : {}),
    ...(result.index !== undefined ? { index: result.index } : {}),
    ...(result.error_code ? { errorCode: result.error_code } : {}),
  };
}

export function toBatchRiskCheckResponse(result: BatchRiskCheckResult): BatchRiskCheckResponse {
  if (!result || !Array.isArray(result.results)) {
    throw new FidesOriginError('Empty response body for batch risk', 'API_ERROR');
  }
  return {
    results: result.results.map(toAddressRisk),
    ...(result.failed ? { failed: result.failed } : {}),
  };
}
