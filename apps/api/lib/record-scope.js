'use strict';

const HISTORICAL_REASON = 'scam_sniffer_historical';
const SCOPES = new Set(['live', 'historical_only']);
const FAILURES = new Set(['timeout', 'evaluation_failed', 'invalid_address']);

// The backend is authoritative. The gateway derives the field only while a
// rolling deployment can still return the previous response shape.
function expectedRecordScope(data) {
  if (FAILURES.has(data?.error_code)) return 'unavailable';
  const screening = data?.screening;
  const historical =
    Array.isArray(screening?.reason_codes) && screening.reason_codes.includes(HISTORICAL_REASON);
  const live =
    screening?.list_status === 'match' ||
    screening?.registry_flag === true ||
    (Array.isArray(screening?.sources) && screening.sources.length > 0) ||
    (Array.isArray(data?.risk_factors) && data.risk_factors.length > 0) ||
    Number(data?.risk_score) > 0;
  return historical && !live ? 'historical_only' : 'live';
}

function validRecordScope(data) {
  if (data?.error_code != null) {
    return FAILURES.has(data.error_code) && data.record_scope === 'unavailable' &&
      data.evaluation_status === (data.error_code === 'invalid_address' ? 'invalid' : 'unavailable');
  }
  if (data?.record_scope === undefined) return true;
  if (!SCOPES.has(data.record_scope)) return false;
  // List/search records can carry the backend's authoritative scope without a
  // screening decision. There is no gateway evidence to derive or compare.
  if (data?.screening === undefined) return true;
  return data.record_scope === expectedRecordScope(data);
}

function withRecordScope(data) {
  if (!validRecordScope(data)) return null;
  // Legacy unscoped reads stay byte-compatible until the backend returns a
  // screening decision. They must never be labelled from missing evidence.
  if (data?.screening === undefined || data.record_scope !== undefined) return data;
  return { ...data, record_scope: expectedRecordScope(data) };
}

// Older backends filled failed batch slots with live/UNKNOWN. Accept that
// shape only without the new evaluation status and never forward it as live.
function withBatchRecordScope(data) {
  if (!data || typeof data !== 'object') return null;
  const code = data.error_code;
  const s = data.screening;
  const failures = Array.isArray(s?.reason_codes) ? s.reason_codes.filter(r => FAILURES.has(r)) : [];
  if (code == null) {
    if (failures.length || (data.evaluation_status !== undefined && data.evaluation_status !== 'completed')) return null;
    const scoped = withRecordScope(data);
    if (!scoped || !scoped.screening) return scoped;
    return { ...scoped, evaluation_status: 'completed' };
  }
  const status = code === 'invalid_address' ? 'invalid' : 'unavailable';
  if (!FAILURES.has(code) || !s || s.action !== 'review' || s.transaction_authorized !== false ||
      s.degraded !== true || failures.length !== 1 || failures[0] !== code ||
      s.list_status !== 'unknown' || s.quality !== 'unavailable' || data.risk_score !== 0 ||
      data.risk_level !== 'UNKNOWN' || data.known_address === true || s.known_address === true || s.registry_flag === true ||
      data.risk_factors?.length || s.sources?.length || s.community_listed === true) return null;
  const legacy = data.evaluation_status === undefined &&
    (data.record_scope === undefined || data.record_scope === 'live');
  if (!legacy && (data.evaluation_status !== status || data.record_scope !== 'unavailable')) return null;
  return { ...data, evaluation_status: status, record_scope: 'unavailable' };
}

module.exports = { expectedRecordScope, validRecordScope, withRecordScope, withBatchRecordScope };
