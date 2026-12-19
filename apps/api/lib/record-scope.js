'use strict';

const HISTORICAL_REASON = 'scam_sniffer_historical';
const SCOPES = new Set(['live', 'historical_only']);

// The backend is authoritative. The gateway derives the field only while a
// rolling deployment can still return the previous response shape.
function expectedRecordScope(data) {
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

module.exports = { expectedRecordScope, validRecordScope, withRecordScope };
