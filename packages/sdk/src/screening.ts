import type { AddressRisk, BatchRiskCheckResult, Chain, RiskCheckResult, Screening, ScreeningScope } from './types';
import { FidesOriginError } from './error';
import { sha256, toUtf8Bytes } from 'ethers';
import { consistentIssuer } from './issuer-screening';
import { normalizeRiskLevel } from './risk-mapper';

// Mirrors backend/app/services/screening.py. The schema encodes decimal scores as strings.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return '{' + fields.map(([key, field]) => JSON.stringify(key) + ':' + canonical(field)).join(',') + '}';
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string' ||
      Number.isSafeInteger(value)) return JSON.stringify(value);
  throw new Error('Unrepresentable screening field');
}

/** The digest detects changes. It cannot authenticate the server or confer authority. */
export function verifyScreeningDigest(input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const { decision_digest: digest, ...payload } = input as Record<string, unknown>;
  if (payload.schema_version !== 'screening.v1' || typeof digest !== 'string') return false;
  try {
    return sha256(toUtf8Bytes(canonical(payload))).slice(2) === digest;
  } catch {
    return false;
  }
}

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
    record_scope: 'unavailable',
    evaluation_status: code === 'invalid_address' ? 'invalid' : 'unavailable',
    screening: {
      address,
      covered_sources: [],
      degraded: true,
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
      expires_at: null,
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
    (value.schema_version === undefined || value.schema_version === 'screening.v1') &&
    value.transaction_authorized === false &&
    ['match', 'no_match', 'unknown'].includes(value.list_status) &&
    ['valid', 'stale', 'conflict', 'unavailable'].includes(value.quality) &&
    ['block', 'review', 'allow'].includes(value.action) &&
    (value.action !== 'allow' || (value.list_status === 'no_match' && value.quality === 'valid')) &&
    [value.sources, value.reason_codes, value.covered_sources ?? []].every(
      (items) => Array.isArray(items) && items.every((s) => typeof s === 'string')
    ) &&
    [value.evidence_at, value.evaluated_at, value.read_at].every(
      (time) => time === null || (typeof time === 'string' && Number.isFinite(Date.parse(time)))
    )
  );
}

function hash(value: unknown): boolean {
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0{64}$/i.test(value);
}

/** A no-match is scoped to the covered set. Its matching source list is empty by definition. */
function hasSnapshot(value: Screening): boolean {
  const covered = value.covered_sources;
  return value.list_status === 'no_match' && value.quality === 'valid' &&
    value.sources.length === 0 && value.registry_flag !== true &&
    typeof value.data_version === 'string' && !!value.data_version.trim() &&
    Array.isArray(covered) &&
    ['ofac', 'hmt', 'openSanctions'].every(source => covered.includes(source)) &&
    covered.every(source => typeof source === 'string' && !!source.trim()) &&
    Number.isSafeInteger(value.block_number) && value.block_number !== null && value.block_number > 0 &&
    hash(value.block_hash) && hash(value.root);
}

function currentEvidence(value: Screening): boolean {
  if (!value.evidence_at || typeof value.expires_at !== 'string' || !value.evaluated_at || !value.read_at) return false;
  const start = Date.parse(value.evidence_at);
  const end = Date.parse(value.expires_at);
  const evaluated = Date.parse(value.evaluated_at);
  const read = Date.parse(value.read_at);
  const now = Date.now();
  return start <= evaluated && evaluated <= read && read <= now && now < end &&
    end - start <= 26 * 3600 * 1000;
}

/** Check both the wire decision and its enclosing profile, including after caching. */
function decisionIssue(
  value: Screening, address: string, chain: Chain, score: number, errorCode?: string | null
): string | null {
  if (!validScreening(value)) return 'invalid_screening';
  if (value.chain !== chain || typeof address !== 'string' ||
      (value.address !== undefined &&
        (typeof value.address !== 'string' || value.address.toLowerCase() !== address.toLowerCase()))) {
    return 'scope_mismatch';
  }
  if (value.schema_version !== undefined || value.decision_digest !== undefined || value.action === 'allow') {
    if (!verifyScreeningDigest(value)) return 'digest_mismatch';
    if (!value.address || !/^0x[0-9a-f]{40}$/i.test(value.address)) return 'scope_mismatch';
    if (typeof value.risk_score !== 'string' || !/^[0-9]+(?:\.[0-9]+)?$/.test(value.risk_score) ||
        !Number.isFinite(score) || score < 0 || score > 100 || Number(value.risk_score) !== score) {
      return 'score_mismatch';
    }
  }
  if (value.list_status !== 'no_match') return null;
  if (!hasSnapshot(value)) return 'snapshot_unavailable';
  if (!currentEvidence(value)) return 'evidence_outside_window';
  // Community coverage can fail independently of list coverage. Preserve a review and its reasons.
  if (value.action !== 'allow') return null;
  if (errorCode != null) return errorCode || 'evaluation_failed';
  if (value.operation !== 'screen' || score >= 80 || value.registry_flag !== false ||
      value.community_listed !== false || value.degraded !== false ||
      typeof value.policy_version !== 'string' || !value.policy_version.trim() ||
      value.reason_codes.length !== 0 || (value.triggered_rule_ids !== undefined &&
        (!Array.isArray(value.triggered_rule_ids) || value.triggered_rule_ids.length !== 0))) {
    return 'policy_unavailable';
  }
  return null;
}

/** Accept absent status for older servers. Archive evidence cannot justify an allow. */
function evaluationIssue(
  record: RiskCheckResult['record_scope'],
  status: RiskCheckResult['evaluation_status'],
  action?: Screening['action'],
): string | null {
  if (status === 'invalid') return 'invalid_address';
  if (status !== undefined && status !== 'completed') return 'evaluation_failed';
  if (record === undefined || record === 'live' || (record === 'historical_only' && action !== 'allow')) return null;
  return 'evaluation_failed';
}

export function hasCurrentAllow(profile: AddressRisk): boolean {
  const value = profile.screening;
  return value?.action === 'allow' && value.known_address === true &&
    evaluationIssue(profile.recordScope, profile.evaluationStatus, value.action) === null &&
    decisionIssue(value, profile.address, profile.chain, profile.risk.score, profile.errorCode) === null &&
    consistentIssuer(value, profile.issuerScreening);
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
  const error = result.error_code || evaluationIssue(result.record_scope, result.evaluation_status, screening?.action);
  if (screening === undefined) {
    if (error) return unavailable(result.address, scope, error);
    // Only unscoped callers can use a pre-screening API response.
    return scope.asset === undefined && scope.operation === undefined && result.issuer_screening === undefined
      ? result
      : unavailable(address, scope, 'screening_unavailable');
  }
  if (!screening) return unavailable(address, scope, 'invalid_screening');
  if (
    screening.operation !== (scope.operation ?? 'screen') ||
    (screening.asset !== null && typeof screening.asset !== 'string') ||
    screening.asset?.toLowerCase() !== scope.asset?.toLowerCase()
  ) return unavailable(address, scope, 'scope_mismatch');
  const issue = decisionIssue(screening, address, scope.chain, result.risk_score, result.error_code);
  if (!issue) {
    // Gateway rows that failed evaluation are never sent for issuer screening.
    if (error && screening.action !== 'block') {
      const failure = unavailable(result.address, scope, error);
      if (screening.action === 'review' && screening.list_status === 'unknown' &&
          screening.quality === 'unavailable' && screening.reason_codes.includes(error) &&
          result.issuer_screening === undefined && !screening.issuer) failure.screening = screening;
      return failure;
    }
    if (consistentIssuer(screening, result.issuer_screening)) return result;
    if (screening.action === 'block') {
      return { ...result, issuer_screening: undefined, error_code: 'invalid_issuer_evidence' };
    }
    return unavailable(address, scope, 'invalid_issuer_evidence');
  }
  // Expiry invalidates the negative list evidence, not a separately bound
  // high-score block. Preserve the original digest and flag the stale input.
  if (issue === 'evidence_outside_window' && screening.action === 'block' &&
      result.risk_score >= 80 && screening.reason_codes.includes('high_risk_score') &&
      screening.decision_digest && screening.expires_at && Date.parse(screening.expires_at) <= Date.now()) {
    return { ...result, issuer_screening: undefined, error_code: issue, evaluation_status: 'unavailable' };
  }
  const failure = unavailable(address, scope, issue);
  if (issue === 'evidence_outside_window' && failure.screening) {
    failure.screening.quality = 'stale';
    failure.screening.evidence_at = screening.evidence_at;
    failure.screening.expires_at = screening.expires_at ?? null;
  }
  return failure;
}

/** Use the gateway's level buckets after local validation and index recovery. */
function summarize(results: RiskCheckResult[]): BatchRiskCheckResult['summary'] {
  const summary = { total: results.length, highRisk: 0, mediumRisk: 0, lowRisk: 0 };
  let unknownRisk = 0;
  for (const row of results) {
    const level = normalizeRiskLevel(row.risk_level ?? row.overallLevel);
    if (level === 'high' || level === 'critical') summary.highRisk++;
    else if (level === 'medium') summary.mediumRisk++;
    else if (level === 'low') summary.lowRisk++;
    else unknownRisk++;
  }
  return unknownRisk ? { ...summary, unknownRisk } : summary;
}

/** Indexed responses can be partial or out of order. Never shift a decision to another row. */
export function scopedBatch(
  batch: BatchRiskCheckResult,
  addresses: string[],
  scope: Scope
): BatchRiskCheckResult {
  if (!Array.isArray(batch.results) || (batch.errors != null && !Array.isArray(batch.errors))) {
    throw new FidesOriginError('Invalid batch response', 'API_ERROR');
  }
  const indexed = batch.results.some((row) => row?.index !== undefined);
  const rows = new Map<number, RiskCheckResult | null>();
  batch.results.forEach((row, position) => {
    const index = indexed ? row?.index : position;
    if (!row || index === undefined || !Number.isSafeInteger(index) ||
        index < 0 || index >= addresses.length) return;
    rows.set(index, rows.has(index) ? null : row);
  });
  // The gateway returns invalid inputs separately. Never move their error to another slot.
  const errors: NonNullable<BatchRiskCheckResult['errors']> = [];
  const inputs = addresses.map(address => address.toLowerCase());
  for (const error of batch.errors ?? []) {
    if (typeof error?.address !== 'string' || typeof error.error !== 'string' ||
        (error.error_code != null && typeof error.error_code !== 'string')) {
      throw new FidesOriginError('Invalid batch error', 'API_ERROR');
    }
    const address = error.address.toLowerCase();
    // Older responses omit the index. An address repeated in the request cannot identify a single slot.
    const index = error.index === undefined ? inputs.indexOf(address) : error.index;
    if (!Number.isSafeInteger(index) || inputs[index] !== address || rows.has(index) ||
        (error.index === undefined && inputs.lastIndexOf(address) !== index)) {
      throw new FidesOriginError('Unmatched or duplicate batch error', 'API_ERROR');
    }
    const failure = unavailable(error.address, scope, error.error_code || 'invalid_address');
    const { error_code, record_scope, evaluation_status } = failure;
    if ((error.record_scope !== undefined && error.record_scope !== record_scope) ||
        (error.evaluation_status !== undefined && error.evaluation_status !== evaluation_status)) {
      throw new FidesOriginError('Inconsistent batch error status', 'API_ERROR');
    }
    rows.set(index, failure);
    errors.push({ index, address: error.address, error: error.error, error_code, record_scope, evaluation_status });
  }
  const results = addresses.map((address, index) => {
    const row = rows.get(index);
    const result = row
      ? scopedResult(row, address, scope)
      : unavailable(address, scope, row === null ? 'duplicate_index' : 'missing_result');
    return { ...result, index };
  });
  const failed = results.filter(row => row.error_code).map(row => row.address);
  return {
    results, summary: summarize(results),
    ...(failed.length ? { failed } : {}),
    ...(errors.length ? { errors } : {}),
  };
}
