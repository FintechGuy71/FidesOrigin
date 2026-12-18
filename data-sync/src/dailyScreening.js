'use strict';

const { digest } = require('./dailyRelease');

const sources = ['hmt', 'ofac', 'openSanctions'];
const exactSet = (actual, expected) => Array.isArray(actual) &&
  digest([...actual].sort()) === digest([...expected].sort());

// ScreeningPolicy.from_active can hash an incomplete or unexecutable policy.
// Only known evidence and scoring reasons are safe to accept before signing.
const scoringReasons = ['address_history_unavailable', 'high_risk_score', 'registry_risk_signal'];
const readFallbacks = ['rpc_unavailable', 'database_tag_fallback'];
const databaseMarkers = new Set(['OFAC', 'sanctioned', 'sdn', 'STATIC_SNAPSHOT']);
const archiveReason = 'scam_sniffer_historical';
const bootstrapReasons = new Set([...scoringReasons, ...readFallbacks, 'no_confirmed_version', archiveReason]);
const publishedReasons = new Set([
  ...scoringReasons, archiveReason, 'risk_signals', 'community_unavailable', 'incomplete_release',
  'pending_removal', 'source_review_required',
]);
const refreshReasons = new Set([
  ...publishedReasons, ...readFallbacks, 'release_in_progress', 'evidence_outside_window',
]);

// Same canonical JSON contract as apps/api/lib/decision.js. The digest checks
// integrity only. Compare the evidence to the independent database/chain view.
function validScope(data, address) {
  const { decision_digest: checksum, ...s } = data?.screening ?? {};
  const score = data?.risk_score;
  return data?.address === address && data.chain === 'sepolia' && !data.error_code &&
    s.schema_version === 'screening.v1' && s.address === address && s.chain === 'sepolia' &&
    s.operation === 'screen' && s.asset === null && s.transaction_authorized === false &&
    typeof s.policy_version === 'string' && /^[0-9a-f]{64}$/.test(s.policy_version) &&
    typeof s.risk_score === 'string' && /^[0-9]+(?:\.[0-9]+)?$/.test(s.risk_score) &&
    Number.isFinite(score) && score >= 0 && score <= 100 && Number(s.risk_score) === score &&
    ['match', 'no_match', 'unknown'].includes(s.list_status) &&
    ['valid', 'stale', 'conflict', 'unavailable'].includes(s.quality) &&
    ['block', 'review', 'allow'].includes(s.action) && typeof s.degraded === 'boolean' &&
    Array.isArray(s.reason_codes) && s.reason_codes.every(r => typeof r === 'string' && r.length) &&
    digest(s) === checksum;
}

// Each scored rule has one ID. Independent fallback signals have none, even
// though their weighted scores still contribute to the capped total.
function validFactors(data, independent) {
  const ids = data.screening.triggered_rule_ids;
  const factors = data.risk_factors;
  return data.screening.known_address === true && Array.isArray(ids) &&
    ids.length === factors.length - Number(independent) &&
    ids.every(Number.isSafeInteger) && new Set(ids).size === ids.length &&
    new Set(factors.map(f => f.name)).size === factors.length &&
    factors.every(f => typeof f.name === 'string' && f.name.length > 0 &&
      Number.isFinite(f.weight) && f.weight > 0 && f.weight <= 1 &&
      Number.isFinite(f.score) && f.score > 0 && f.score <= 100 * f.weight + 1e-12) &&
    Math.min(100, factors.reduce((sum, f) => sum + f.score, 0)) === data.risk_score;
}

// A source-scoped rule cannot claim a registry hit without a confirmed match
// from that source. The separate signal still blocks, regardless of its weight.
function validSignals(data, has) {
  const s = data.screening;
  const registry = s.registry_flag;
  if (![true, false, null].includes(registry) || has('rpc_unavailable') !== (registry === null)) return false;
  const highScore = registry !== true && data.risk_score >= 80;
  if (has('high_risk_score') !== highScore || (s.action === 'block') !== (registry === true || highScore)) {
    return false;
  }
  const factors = data.risk_factors ?? [];
  const signal = factors.some(f => f.name === 'registry_risk_signal');
  const database = factors.some(f => f.name === 'database_risk_signal');
  const sanctioned = factors.some(f => f.name === 'sanctioned_list');
  if (signal !== has('registry_risk_signal')) return false;
  // An unscoped rule retains its own ID on a legacy tag fallback.
  if (database || has('database_tag_fallback') || (sanctioned && registry === null)) {
    return registry === null && s.degraded && has('database_tag_fallback') && !signal &&
      database !== sanctioned && Array.isArray(data.tags) && data.tags.some(tag => databaseMarkers.has(tag)) &&
      validFactors(data, database);
  }
  if (!signal) return !sanctioned || registry === true;
  const ofac = s.quality === 'valid' && s.list_status === 'match' && s.sources.includes('ofac');
  return registry === true && !ofac && !sanctioned && validFactors(data, true);
}

function matchesDecision(data, address, { release, snapshot, pending, preflight }, now) {
  if (!validScope(data, address)) return false;
  const s = data.screening;
  const reasons = !release ? bootstrapReasons : preflight ? refreshReasons : publishedReasons;
  if (s.reason_codes.some(code => !reasons.has(code))) return false;
  const has = code => s.reason_codes.includes(code);
  if (!validSignals(data, has)) return false;
  if (!release) return preflight && s.data_version === null && has('no_confirmed_version') &&
    s.root === null && s.block_hash === null && s.block_number === null &&
    s.evidence_at === null && s.expires_at === null && s.community_listed === null &&
    exactSet(s.sources, []) && exactSet(s.covered_sources, []) &&
    s.list_status === 'unknown' && s.quality === 'unavailable' && s.degraded && s.action !== 'allow';

  const m = release.manifest;
  const member = m.members[address];
  const held = m.pending_removals.includes(address);
  const review = m.review_candidates.includes(address) || member?.review === true;
  const incomplete = !m.complete || m.pending_removals.length > 0;
  const expired = now >= Date.parse(m.expires_at);
  const community = m.community?.healthy === true;
  const unavailable = s.registry_flag === null && has('rpc_unavailable');
  const updating = pending === true;
  if (expired || updating || unavailable) {
    // A failed or delayed release may leave an old version in a safe degraded
    // state. This is a reason to refresh, never a valid post-publication result.
    if (!preflight || s.action === 'allow' || !s.degraded) return false;
  }
  if (s.data_version !== release.version || s.root !== m.root ||
      s.block_hash !== snapshot.block_hash || s.block_number !== snapshot.block_number ||
      Date.parse(s.evidence_at) !== Date.parse(m.evidence_at) || Date.parse(m.evidence_at) > now ||
      Date.parse(s.expires_at) !== Date.parse(m.expires_at) ||
      !exactSet(s.covered_sources, sources) || !exactSet(s.sources, member?.sources ?? [])) return false;

  const quality = expired ? 'stale' : incomplete || updating || unavailable ? 'unavailable' : 'valid';
  const status = quality !== 'valid' || review || held ? 'unknown' : member ? 'match' : 'no_match';
  const communityHit = expired || !community ? null : m.risk_only.includes(address);
  if (s.quality !== quality || s.list_status !== status || s.community_listed !== communityHit ||
      (!unavailable && s.registry_flag !== Boolean(member || held)) ||
      has('release_in_progress') !== updating || has('incomplete_release') !== incomplete ||
      has('evidence_outside_window') !== expired || has('pending_removal') !== (held && !expired) ||
      has('source_review_required') !== (review && !expired) ||
      (!expired && has('community_unavailable') === community) ||
      ((quality !== 'valid' || !community) && !s.degraded)) return false;

  if (s.community_scope !== 'historical_only' ||
      (communityHit !== null && communityHit !== has(archiveReason)) ||
      (has(archiveReason) && s.action === 'allow')) return false;
  if (communityHit && data.risk_score > 0 && !validFactors(data, false)) return false;
  if (!preflight && member && data.risk_score < member.score) return false;
  if (s.registry_flag === true || status === 'match') return s.action === 'block';
  if (data.risk_score >= 80) return s.action === 'block' && has('high_risk_score');
  if (s.action === 'allow') return status === 'no_match' && quality === 'valid' && !s.degraded &&
    !s.reason_codes.length && s.registry_flag === false && communityHit === false;
  return s.action === 'review' && s.reason_codes.length > 0 &&
    (s.degraded || has(archiveReason) || has('risk_signals') || has('source_review_required'));
}

function verifySamples(rows, context, now = Date.now()) {
  try {
    if (!rows.length) return false;
    if (context.release) {
      const { release, snapshot } = context;
      if (release.manifest.chain !== 'sepolia' || release.manifest.chain_id !== 11155111 ||
          digest(release.manifest) !== release.version ||
          !Number.isSafeInteger(snapshot?.block_number) || snapshot.block_number < 1 ||
          ![snapshot.block_hash, release.manifest.root].every(v => /^0x[0-9a-f]{64}$/.test(v) && BigInt(v))) {
        return false;
      }
    }
    return rows.every(([address, data]) => matchesDecision(data, address, context, now)) &&
      new Set(rows.map(([, data]) => data.screening.policy_version)).size === 1;
  } catch {
    return false;
  }
}

module.exports = { verifySamples };
