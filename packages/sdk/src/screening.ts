import type { BatchRiskCheckResult, Chain, RiskCheckResult, Screening, ScreeningScope } from './types';
import { FidesOriginError } from './error';

interface Scope extends ScreeningScope {
  chain: Chain;
}

/** A local failure is not a new assessment. It has no decision id, source or timestamp. */
function unavailable(address: string, scope: Scope, code: string): RiskCheckResult {
  return {
    address,
    chain: scope.chain,
    risk_score: 0,
    risk_level: 'UNKNOWN',
    risk_factors: [],
    confidence: null,
    known_address: false,
    error_code: code,
    screening: {
      chain: scope.chain,
      asset: scope.asset ?? null,
      operation: scope.operation ?? 'screen',
      list_status: 'unknown',
      quality: 'unavailable',
      action: 'review',
      reason_codes: [code],
      transaction_authorized: false,
      sources: [],
      policy_version: null,
      data_version: null,
      decision_id: null,
      evidence_at: null,
      evaluated_at: null,
      read_at: null,
      block_number: null,
      block_hash: null,
      root: null,
    },
  };
}

function validScreening(value: Screening): boolean {
  return (
    value.transaction_authorized === false &&
    ['match', 'no_match', 'unknown'].includes(value.list_status) &&
    ['valid', 'stale', 'conflict', 'unavailable'].includes(value.quality) &&
    ['block', 'review', 'allow'].includes(value.action) &&
    (value.action !== 'allow' || (value.list_status === 'no_match' && value.quality === 'valid')) &&
    [value.sources, value.reason_codes].every(
      (items) => Array.isArray(items) && items.every((s) => typeof s === 'string')
    ) &&
    [value.evidence_at, value.evaluated_at, value.read_at].every(
      (time) => time === null || (typeof time === 'string' && Number.isFinite(Date.parse(time)))
    )
  );
}

/** Bind the assessment to the requested address, network and intent before exposing it. */
export function scopedResult(
  result: RiskCheckResult,
  address: string,
  scope: Scope
): RiskCheckResult {
  if (
    typeof result.address !== 'string' ||
    result.address.toLowerCase() !== address.toLowerCase() ||
    result.chain !== scope.chain
  ) return unavailable(address, scope, 'scope_mismatch');

  const screening = result.screening;
  if (screening === undefined) {
    // Only unscoped callers can use a pre-screening API response.
    return scope.asset === undefined && scope.operation === undefined
      ? result
      : unavailable(address, scope, 'screening_unavailable');
  }
  if (!screening || !validScreening(screening)) {
    return unavailable(address, scope, 'invalid_screening');
  }
  if (
    screening.chain !== scope.chain ||
    screening.operation !== (scope.operation ?? 'screen') ||
    (screening.asset !== null && typeof screening.asset !== 'string') ||
    screening.asset?.toLowerCase() !== scope.asset?.toLowerCase()
  ) return unavailable(address, scope, 'scope_mismatch');
  return result;
}

/** Indexed responses can be partial or out of order. Never shift a decision to another row. */
export function scopedBatch(
  batch: BatchRiskCheckResult,
  addresses: string[],
  scope: Scope
): BatchRiskCheckResult {
  if (!Array.isArray(batch.results)) throw new FidesOriginError('Invalid batch response', 'API_ERROR');
  const indexed = batch.results.some((row) => row?.index !== undefined);
  const rows = new Map<number, RiskCheckResult | null>();
  batch.results.forEach((row, position) => {
    const index = indexed ? row?.index : position;
    if (!row || index === undefined || !Number.isSafeInteger(index) ||
        index < 0 || index >= addresses.length) return;
    rows.set(index, rows.has(index) ? null : row);
  });
  const results = addresses.map((address, index) => {
    const row = rows.get(index);
    const result = row
      ? scopedResult(row, address, scope)
      : unavailable(address, scope, row === null ? 'duplicate_index' : 'missing_result');
    return { ...result, index };
  });
  const failed = new Set([...(batch.failed ?? []), ...results.filter(r => r.error_code).map(r => r.address)]);
  return { ...batch, results, ...(failed.size ? { failed: [...failed] } : {}) };
}
