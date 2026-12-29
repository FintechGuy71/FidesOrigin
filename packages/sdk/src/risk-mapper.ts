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

export function riskFlags(result: RiskCheckResult): AddressRisk['flags'] {
  const flags = new Set(result.flags ?? []);
  for (const factor of result.risk_factors ?? []) {
    const name = typeof factor === 'string' ? factor : factor?.name;
    flags.add((name || 'suspicious_activity') as AddressRisk['flags'][number]);
  }
  return [...flags];
}

function evaluationFields(result: Pick<RiskCheckResult, 'index' | 'record_scope' | 'evaluation_status' | 'error_code'>) {
  return {
    ...(result.index !== undefined ? { index: result.index } : {}),
    ...(result.record_scope !== undefined ? { recordScope: result.record_scope } : {}),
    ...(result.evaluation_status !== undefined ? { evaluationStatus: result.evaluation_status } : {}),
    ...(result.error_code ? { errorCode: result.error_code } : {}),
  };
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
    flags: riskFlags(result),
    assessedAt: result.screening?.evaluated_at ?? result.timestamp ?? null,
    ...(result.screening ? { screening: result.screening } : {}),
    ...(result.issuer_screening ? { issuerScreening: result.issuer_screening } : {}),
    ...evaluationFields(result),
  };
}

export function toBatchRiskCheckResponse(result: BatchRiskCheckResult): BatchRiskCheckResponse {
  if (!result || !Array.isArray(result.results)) {
    throw new FidesOriginError('Empty response body for batch risk', 'API_ERROR');
  }
  return {
    results: result.results.map(toAddressRisk),
    summary: result.summary,
    ...(result.errors ? { errors: result.errors.map(row => ({
      address: row.address, error: row.error, ...evaluationFields(row),
    })) } : {}),
    ...(result.failed ? { failed: result.failed } : {}),
  };
}
