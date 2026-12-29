import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const digest = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const positive = (n) => Number.isSafeInteger(n) && n > 0;

export function renewalIdentity(manifest, env = process.env) {
  const { address, asset, tx, idx } = manifest.issuer_probe;
  const probe = { address, asset, tx, idx };
  const { run_id: run, issuer_labels: { anchor, active, addresses } } = manifest;
  const membership = manifest.membership?.sha256;
  const { RENEWAL_PROBE, RENEWAL_RUN } = env;
  if (
    !digest(manifest.sha256) || !digest(membership) ||
    manifest.membership.file !== `membership-${membership}.json.gz` ||
    !positive(manifest.membership.size) || manifest.membership.size > 1000000 ||
    typeof run !== 'string' || !/^[1-9]\d*$/.test(run) ||
    !positive(anchor.block) || !positive(anchor.source_block) ||
    !positive(active) || !positive(addresses) || addresses > active || active > 2 * addresses ||
    manifest.transaction_authorized !== false ||
    typeof tx !== 'string' || !/^0x[0-9a-f]{64}$/.test(tx) ||
    !Number.isSafeInteger(idx) || idx < 0 || idx > 0xffffffff ||
    (RENEWAL_RUN !== undefined && RENEWAL_RUN !== run) ||
    (RENEWAL_PROBE !== undefined && !isDeepStrictEqual(JSON.parse(RENEWAL_PROBE), probe))
  ) throw Error('Unexpected renewal identity');
  return { run, membership, active, addresses, probe, anchorBlock: anchor.block };
}

// A valid overlap is sufficient for normal lookups. Audit both exact commitments.
export function checkSnapshot(state, { root, active, anchor }) {
  if (
    state[0] !== root || state[1] !== BigInt(anchor.source_block) ||
    Number(state[2]) * 1000 !== Date.parse(anchor.valid_until) || state[3] !== BigInt(active)
  ) throw Error('Unconfirmed renewal');
}

// Same sorted keys and decimal string representation as the gateway.
function validDigest({ decision_digest, ...fields }) {
  const data = JSON.stringify(fields, (_key, value) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw Error('Invalid score');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
  return decision_digest === createHash('sha256').update(data).digest('hex');
}

// Ethereum issuer checks currently run outside the base list's Sepolia scope.
// An explicit absence of coverage is distinct from stale or conflicting data.
function validQuality(decision) {
  if (decision.quality === 'valid') {
    return decision.degraded === false && Date.parse(decision.expires_at) > Date.now();
  }
  return decision.quality === 'unavailable' && decision.degraded === true &&
    decision.list_status === 'unknown' && decision.reason_codes.includes('chain_not_covered') &&
    decision.root === null && decision.block_number === null &&
    decision.data_version === null && decision.expires_at === null;
}

export function renewalAssessment(query, label, observed, stats, website) {
  const { screening: decision, issuer_screening: finding } = observed;
  const { issuer_labels: summary } = query.evidence;
  const union = stats.risk_union;
  const { issuer_block: issuerBlock, issuer_generated_at: issuerGenerated } = union;
  const issued = Date.parse(issuerGenerated);
  const current = Date.parse(query.evidence.generated);
  if (
    union.issuer_root !== summary.root || !positive(issuerBlock) ||
    !(issued <= current && current <= Date.now()) ||
    Math.sign(issued - current) !== Math.sign(issuerBlock - summary.as_of_block) ||
    !(Date.parse(union.expires_at) > Date.now() &&
      Date.parse(union.expires_at) <= issued + 3 * 3600_000)
  ) throw Error('Inconsistent website issuer release');
  if (website !== undefined && (
    website?.stale !== false || website.transaction_authorized !== false ||
    website.sha256 !== query.evidence.sha256 ||
    !isDeepStrictEqual(website.issuer_labels, summary) ||
    issuerBlock !== summary.as_of_block || issued !== current
  )) throw Error('Website has not activated this exact release');
  const { issuer, action: observedAction } = decision;
  const { policy_version: policyVersion, reason_codes: reasonCodes, quality, degraded } = decision;
  const { base_action: baseAction, base_risk_score: score } = issuer;
  const baseScore = Number(score);
  if (
    observed.chain !== 'ethereum' || observed.address !== query.address ||
    decision.schema_version !== 'screening.v1' || !validDigest(decision) ||
    !digest(policyVersion) || !Array.isArray(reasonCodes) ||
    !reasonCodes.every((code) => typeof code === 'string' && /^[a-z0-9_]+$/.test(code)) ||
    !validQuality(decision) ||
    decision.address !== query.address || decision.asset !== query.token ||
    decision.operation !== 'screen' || decision.chain !== 'ethereum' ||
    typeof score !== 'string' || !/^\d+(?:\.\d+)?$/.test(score) || baseScore > 100 ||
    !['block', 'review', 'allow'].includes(baseAction) ||
    observedAction !== (baseAction === 'block' ? 'block' : 'review') ||
    typeof decision.risk_score !== 'string' || Number(decision.risk_score) !== observed.risk_score ||
    issuer.sha256 !== query.evidence.sha256 || issuer.valid_until !== summary.anchor.valid_until ||
    issuer.expires_at !== summary.expires_at || !isDeepStrictEqual(issuer.assets, [label.asset]) ||
    finding.action !== 'review' || finding.risk_score !== 75 ||
    finding.evidence.transaction_authorized !== false || finding.evidence.stale !== false ||
    !isDeepStrictEqual(finding.evidence.issuer_labels, summary) ||
    !isDeepStrictEqual(finding.evidence.labels, [label]) ||
    !digest(stats.data_version) || !(Date.parse(stats.expires_at) > Date.now()) ||
    union.methodology !== 'evm-address-union-v1' ||
    !Number.isSafeInteger(union.screening) || union.screening < 0 ||
    !(Date.parse(summary.expires_at) > Date.now() && Date.parse(summary.anchor.valid_until) > Date.now())
  ) throw Error('Inconsistent renewal assessment');
  return {
    screening: union.screening, baseVersion: stats.data_version, baseScore,
    issuerBlock, issuerGenerated, quality, degraded, policyVersion, reasonCodes,
    baseAction, observedAction, observedAt: Math.floor(Date.now() / 1000),
  };
}
