const { createHash } = require('node:crypto');
const { validRecordScope } = require('./record-scope');

// Mirrors the sorted ASCII schema keys in backend/app/services/screening.py.
// Decimal scores travel as strings. A checksum detects drift, not issuer authority.
function decisionDigest(fields) {
  const canonical = JSON.stringify(fields, (_key, value) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('Invalid decision number');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function validDecision(decision, score) {
  const { decision_digest, ...fields } = decision ?? {};
  if (fields.schema_version !== 'screening.v1' || typeof fields.address !== 'string' ||
      typeof fields.risk_score !== 'string' || !/^[0-9]+(?:\.[0-9]+)?$/.test(fields.risk_score) ||
      !Number.isFinite(score) || Number(fields.risk_score) !== score || score < 0 || score > 100) return false;
  try {
    return decisionDigest(fields) === decision_digest;
  } catch {
    return false;
  }
}

function completeNoMatch(s, data) {
  const now = Date.now();
  const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0+$/i.test(value);
  return s.operation === 'screen' && s.quality === 'valid' && s.list_status === 'no_match' &&
    s.degraded === false && !data.error_code && Number.isFinite(data.risk_score) &&
    (s.triggered_rule_ids === undefined || (Array.isArray(s.triggered_rule_ids) && !s.triggered_rule_ids.length)) &&
    (data.risk_factors === undefined || (Array.isArray(data.risk_factors) && !data.risk_factors.length)) &&
    (data.tags == null || (Array.isArray(data.tags) && data.tags.every(tag =>
      typeof tag === 'string' && tag !== 'registry_risk_signal' && tag !== 'database_risk_signal'))) &&
    data.risk_score >= 0 && data.risk_score < 80 && s.registry_flag === false && s.community_listed === false &&
    Array.isArray(s.sources) && !s.sources.length && Array.isArray(s.reason_codes) && !s.reason_codes.length &&
    Array.isArray(s.covered_sources) && s.covered_sources.length > 0 &&
    ['ofac', 'hmt', 'openSanctions'].every(name => s.covered_sources.includes(name)) &&
    s.covered_sources.every(source => typeof source === 'string' && source.length > 0) &&
    [s.policy_version, s.data_version].every(value => typeof value === 'string' && value.length > 0) &&
    typeof s.evidence_at === 'string' && typeof s.expires_at === 'string' &&
    Date.parse(s.evidence_at) <= now && now < Date.parse(s.expires_at) &&
    Number.isSafeInteger(s.block_number) && s.block_number > 0 && hash(s.block_hash) && hash(s.root);
}

// A hit in the archived set is a review signal. A degraded read can retain
// that warning without claiming verified membership in the current release.
function validArchiveScope(s, score) {
  const historical = Array.isArray(s.reason_codes) && s.reason_codes.includes('scam_sniffer_historical');
  if (s.community_scope === undefined) return !historical && [undefined, false, null].includes(s.community_listed);
  if (s.community_scope !== 'historical_only' || ![true, false, null].includes(s.community_listed)) return false;
  if (!historical) return s.community_listed !== true;
  if (s.community_listed === false || (s.community_listed === null && s.degraded !== true)) return false;
  if (s.list_status === 'match' || s.registry_flag === true) return s.action === 'block';
  const high = score >= 80;
  return s.reason_codes.includes('high_risk_score') === high && s.action === (high ? 'block' : 'review');
}

// During a rolling deployment the previous backend can answer unscoped reads.
// Require the echoed scope for any request that depends on the new protocol.
function matchesScope(data, address, context) {
  if (typeof data?.address !== 'string' || data.address.toLowerCase() !== address.toLowerCase() ||
      (data.chain !== undefined && data.chain !== context.chain)) return false;
  if (!validRecordScope(data)) return false;
  const s = data.screening;
  if (s === undefined) return Object.keys(context.fields).length === 0;
  if (!validDecision(s, data.risk_score) || !validArchiveScope(s, data.risk_score)) return false;
  return data.chain === context.chain && s?.chain === context.chain &&
    (s.address === undefined || (typeof s.address === 'string' && s.address.toLowerCase() === address.toLowerCase())) &&
    s.operation === (context.fields.operation ?? 'screen') &&
    (s.asset === null ? context.fields.asset === undefined :
      typeof s.asset === 'string' && s.asset.toLowerCase() === context.fields.asset) &&
    s.transaction_authorized === false &&
    ['match', 'no_match', 'unknown'].includes(s.list_status) &&
    ['valid', 'stale', 'conflict', 'unavailable'].includes(s.quality) &&
    ['block', 'review', 'allow'].includes(s.action) &&
    (s.action !== 'allow' || completeNoMatch(s, data));
}

module.exports = { decisionDigest, validDecision, matchesScope };
