'use strict';

// Read-only production audit. SQL returns aggregates and public release
// metadata only. The script never prints addresses, row contents, database
// URLs, credentials, RPC payloads or provider error bodies.
const { Interface, toQuantity } = require('ethers');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { matchesScope } = require('../../apps/api/lib/decision');
const { readPair, readOnly } = require('../src/sepoliaRead');
const { UNMATCHED_COUNT_SQL, VISIBILITY_CTE } = require('../src/riskVisibility');

const METHODOLOGY = 'sepolia-attributed-v2';
const MERKLE = '0x31A034efbe22eDc1a78ceb37F52BA869D869c33B';
const ARCHIVE_COUNT = 2530;
const ARCHIVE_SHA256 = 'f98357d00bce95aaedcd0585449571b868da8775b5af36bca3284464265d5226';
const ARCHIVE_UPDATED_AT = '2024-02-28T16:32:49Z';
const ARCHIVE_SOURCE_URL = 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/address.json';
const ARCHIVE_CONTENTS_URL = 'https://api.github.com/repos/scamsniffer/scam-database/contents/blacklist/address.json?ref=main';
const PUBLIC_STATS_URLS = [
  'https://api.fidesorigin.com/v1/public/stats',
  'https://fidesorigin.com/api/v1/public/stats',
];
const PUBLIC_RISK_URLS = [
  'https://api.fidesorigin.com/v1/public/risk-check',
  'https://fidesorigin.com/api/v1/public/risk-check',
];
const MAX_EVIDENCE_WINDOW_MS = 26 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const LIVE_SOURCES = ['ofac', 'hmt', 'openSanctions'];
const PUBLIC_SCOPE_ATTEMPTS = 12;
const PUBLIC_SCOPE_RETRY_MS = 30 * 1000;
const rootAbi = new Interface(['function merkleRoot() view returns(bytes32)']);

const RELEASE_SQL = `
  -- name: active-release
  WITH active AS (
    SELECT version, chain, status, activated_at, block_number, block_hash, manifest
    FROM daily_sync_releases
    WHERE chain = 'sepolia' AND status = 'active'
  ), members AS (
    SELECT member.* FROM active
    CROSS JOIN LATERAL jsonb_each(manifest->'members') AS member(address, entry)
  ), candidates AS (
    SELECT jsonb_array_elements_text(manifest->'review_candidates') AS address FROM active
  ), published AS (
    SELECT address FROM members
    UNION ALL SELECT address FROM candidates
    UNION ALL SELECT jsonb_array_elements_text(manifest->'pending_removals') FROM active
    UNION ALL SELECT jsonb_array_elements_text(manifest->'removed') FROM active
  ), attributed AS (
    SELECT address, jsonb_array_elements_text(entry->'sources') AS source FROM members
    UNION ALL SELECT address, 'openSanctions' FROM candidates
  ), membership AS (
    -- Reproduce dailyRelease.digest(sortedAddresses) over the canonical JSON
    -- string array, independently of source counts and physical risk rows.
    SELECT source, count(*) AS total, count(DISTINCT address) AS unique_count,
      encode(sha256(convert_to('[' || string_agg(to_json(address)::text, ',' ORDER BY address COLLATE "C")
        || ']', 'UTF8')), 'hex') AS digest
    FROM attributed GROUP BY source
  )
  SELECT
    version, chain, status, activated_at, block_number, block_hash,
    manifest->>'schema' AS format_id,
    (manifest->>'chain_id')::bigint AS chain_id,
    (manifest->>'complete')::boolean AS complete,
    (manifest->>'evidence_at')::timestamptz AS evidence_at,
    (manifest->>'expires_at')::timestamptz AS expires_at,
    manifest->>'root' AS root,
    (SELECT count(*) FROM jsonb_object_keys(manifest->'members')) AS member_count,
    jsonb_array_length(manifest->'review_candidates') AS review_count,
    jsonb_array_length(manifest->'pending_removals') AS pending_count,
    (SELECT count(*) FROM jsonb_each(manifest->'members') AS member
      WHERE (member.value->>'score')::integer >= 80) AS high_count,
    (SELECT count(*) FROM jsonb_each(manifest->'members') AS member
      WHERE member.value->'review' = 'false'::jsonb
        AND member.value->'sources' ?| ARRAY['ofac','hmt']) AS official_count,
    (manifest->'sources'->'ofac'->>'count')::integer AS ofac_count,
    (manifest->'sources'->'hmt'->>'count')::integer AS uksl_count,
    (manifest->'sources'->'openSanctions'->>'count')::integer AS opensanctions_count,
    (SELECT count(*) FROM jsonb_object_keys(manifest->'sources')) AS source_key_count,
    (manifest->>'chain' = chain AND jsonb_typeof(manifest->'removed') = 'array'
      AND (SELECT count(*) = count(DISTINCT address) AND bool_and(
        address ~ '^0x[0-9a-f]{40}$' AND address <> '0x' || repeat('0', 40)
      ) FROM published)
      AND (SELECT bool_and((
        jsonb_typeof(entry->'review') = 'boolean' AND jsonb_typeof(entry->'score') = 'number'
        AND (entry->>'score')::integer BETWEEN 0 AND 100
        AND jsonb_array_length(entry->'sources') > 0
        AND entry->'sources' <@ '["ofac","hmt","openSanctions"]'::jsonb
      ) IS TRUE) FROM members)
    ) IS TRUE AS manifest_scope_valid,
    (SELECT bool_and((
        id IN ('ofac','hmt','openSanctions') AND m.unique_count = m.total AND m.total > 0
        AND proof->'count' = to_jsonb(m.total) AND proof->>'digest' = m.digest
        AND proof->'healthy' = 'true'::jsonb
        AND proof->>'authority' = CASE WHEN id = 'openSanctions' THEN 'aggregator' ELSE 'official' END
        AND (proof->>'observed_at')::timestamptz <= (manifest->>'evidence_at')::timestamptz
        AND (manifest->>'expires_at')::timestamptz <= (proof->>'observed_at')::timestamptz + interval '26 hours'
      ) IS TRUE)
      FROM jsonb_each(manifest->'sources') AS src(id, proof)
      LEFT JOIN membership m ON m.source = src.id
    ) IS TRUE AS source_memberships_valid,
    (manifest->'sources' ? 'scam_sniffer') AS source_has_scam_sniffer,
    (SELECT count(*) FROM jsonb_each(manifest->'members') AS member
      WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(member.value->'sources') AS source
        WHERE source IN ('SCAM_SNIFFER', 'SCAM_SNIFFER_STATIC', 'scam_sniffer', 'community')
      )) AS active_scam_members,
    manifest->'community'->>'scope' AS archive_scope,
    (manifest->'community'->'archive'->>'address_count')::integer AS archive_count,
    manifest->'community'->'archive'->>'sha256' AS archive_sha256,
    (manifest->'community'->'archive'->>'updated_at')::timestamptz AS archive_updated_at,
    jsonb_array_length(manifest->'risk_only') +
      jsonb_array_length(manifest->'community'->'excluded') AS archive_member_count,
    (SELECT encode(sha256(convert_to(string_agg(address, E'\\n' ORDER BY address COLLATE "C"), 'UTF8')), 'hex')
      FROM jsonb_array_elements_text((manifest->'risk_only') || (manifest->'community'->'excluded')) AS archive(address))
      AS archive_members_sha256,
    (manifest->'community'->>'healthy')::boolean AS archive_healthy,
    (manifest->'community'->>'observed_at')::timestamptz AS archive_checked_at
  FROM active
`;

const PROJECTION_SQL = `
  -- name: database-projection
  ${VISIBILITY_CTE}, ranked_archive AS (
    -- Position in the complete archive, before removing any live overlaps.
    SELECT address, (row_number() OVER (ORDER BY address COLLATE "C") - 1)::integer AS position
    FROM archive
  ), overlapping AS (
    SELECT jsonb_array_elements_text(manifest->'community'->'excluded') AS address FROM active
    UNION SELECT address FROM evidence WHERE chain = 'sepolia' OR chain IS NULL
    UNION SELECT address FROM projected WHERE chain = 'sepolia'
      AND record_scope IS DISTINCT FROM 'historical_only'
  ), eligible AS (
    SELECT array_agg(position ORDER BY position) AS positions
    FROM ranked_archive a
    WHERE NOT EXISTS (SELECT 1 FROM overlapping o WHERE o.address = a.address)
  )
  SELECT
    (SELECT CASE WHEN cardinality(positions) >= 3 THEN ARRAY[
        positions[1], positions[(cardinality(positions) + 1) / 2], positions[cardinality(positions)]
      ] ELSE ARRAY[]::integer[] END FROM eligible) AS archive_sample_indices,
    count(*) FILTER (WHERE record_scope = 'live') AS live_projection_rows,
    count(*) FILTER (WHERE record_scope = 'historical_only') AS historical_projection_rows,
    count(*) FILTER (WHERE pending_unmatched AND record_scope IS NOT NULL) AS exposed_unmatched_rows,
    count(*) FILTER (WHERE chain = 'sepolia' AND marked AND archive_fields AND NOT protected
      AND record_scope IS NOT NULL AND projected_score > 0) AS active_scam_sniffer_rows,
    count(*) FILTER (WHERE chain = 'sepolia' AND archive_fields AND risk_score = 75
      AND record_scope IS NOT NULL AND projected_score <> 0) AS legacy_75_exposed_rows,
    count(*) FILTER (WHERE chain = 'sepolia' AND archive_fields AND risk_score = 75
      AND record_scope IS NOT NULL AND projected_score = 0) AS legacy_75_archived_rows,
    (SELECT CASE WHEN count(*) = count(DISTINCT lower(risk.address)) THEN count(*) END FROM address_risks risk
      CROSS JOIN active
      CROSS JOIN LATERAL jsonb_object_keys(active.manifest->'members') AS member(address)
      WHERE risk.chain = 'sepolia' AND lower(risk.address) = member.address) AS member_rows,
    (SELECT CASE WHEN count(*) = count(DISTINCT lower(risk.address)) THEN count(*) END FROM address_risks risk
      CROSS JOIN active
      CROSS JOIN LATERAL jsonb_array_elements_text(active.manifest->'review_candidates') AS review(address)
      WHERE risk.chain = 'sepolia' AND lower(risk.address) = review.address) AS review_rows,
    (SELECT count(*) FROM address_risks risk
      CROSS JOIN active
      CROSS JOIN LATERAL jsonb_each(active.manifest->'members') AS member
      WHERE risk.chain = 'sepolia' AND lower(risk.address) = member.key
        AND risk.risk_score IS DISTINCT FROM (member.value->>'score')::numeric)
      AS member_score_mismatches
  FROM projected
`;

class AuditError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function check(condition, code) {
  if (!condition) throw new AuditError(code);
}

function integer(value) {
  // PostgreSQL returns bigint aggregates as decimal strings. In particular a
  // missing value must never be coerced into a successful zero-anomaly check.
  check(typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)), 'invalid_aggregate');
  const number = Number(value);
  check(Number.isSafeInteger(number) && number >= 0, 'invalid_aggregate');
  return number;
}

function instant(value, code = 'invalid_timestamp') {
  if (!(value instanceof Date)) {
    check(typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value), code);
    const day = value.slice(0, 10);
    check(Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day), code);
  }
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  check(Number.isFinite(time), code);
  return time;
}

function version(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && !/^0+$/.test(value);
}

function hash(value) {
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0+$/i.test(value);
}

function normalizeRelease(row) {
  return {
    version: row.version,
    chain: row.chain,
    status: row.status,
    activated_at: new Date(instant(row.activated_at)).toISOString(),
    block_number: integer(row.block_number),
    block_hash: row.block_hash,
    format_id: row.format_id,
    chain_id: integer(row.chain_id),
    complete: row.complete,
    evidence_at: new Date(instant(row.evidence_at)).toISOString(),
    expires_at: new Date(instant(row.expires_at)).toISOString(),
    root: row.root,
    member_count: integer(row.member_count),
    review_count: integer(row.review_count),
    pending_count: integer(row.pending_count),
    high_count: integer(row.high_count),
    official_count: integer(row.official_count),
    ofac_count: integer(row.ofac_count),
    uksl_count: integer(row.uksl_count),
    opensanctions_count: integer(row.opensanctions_count),
    source_key_count: integer(row.source_key_count),
    manifest_scope_valid: row.manifest_scope_valid,
    source_memberships_valid: row.source_memberships_valid,
    source_has_scam_sniffer: row.source_has_scam_sniffer,
    active_scam_members: integer(row.active_scam_members),
    archive_scope: row.archive_scope,
    archive_count: integer(row.archive_count),
    archive_sha256: row.archive_sha256,
    archive_updated_at: new Date(instant(row.archive_updated_at)).toISOString(),
    archive_member_count: integer(row.archive_member_count),
    archive_members_sha256: row.archive_members_sha256,
    archive_healthy: row.archive_healthy,
    archive_checked_at: row.archive_checked_at == null
      ? null
      : new Date(instant(row.archive_checked_at)).toISOString(),
  };
}

function normalizeProjection(row) {
  return Object.fromEntries([
    'live_projection_rows', 'historical_projection_rows', 'exposed_unmatched_rows',
    'active_scam_sniffer_rows', 'legacy_75_exposed_rows', 'legacy_75_archived_rows',
    'member_rows', 'review_rows', 'member_score_mismatches',
  ].map(key => [key, integer(row[key])]));
}

function checkUnmatched(row) {
  const total = integer(row.unmatched_rows);
  const legacy = integer(row.legacy_unmatched_rows);
  const unexpected = integer(row.unexpected_unmatched_rows);
  check(total === legacy + unexpected, 'unmatched_row_counts');
  check(unexpected === 0, 'unmatched_risk_rows');
  const fields = [
    'total_rows', 'case_conflict_groups', 'null_score_rows', 'null_level_rows', 'null_status_rows',
    'live_rows', 'historical_rows', 'hidden_rows', 'live_zero_rows',
    'live_zero_with_factors', 'live_zero_with_list_factor', 'live_zero_protected',
    'archive_rows', 'archive_first_seen_rows', 'archive_null_score_rows',
    'archive_null_level_rows', 'archive_null_status_rows',
  ];
  return {
    unmatched_rows: total, legacy_unmatched_rows: legacy, unexpected_unmatched_rows: unexpected,
    chain_diagnostics: Object.fromEntries(['ethereum', 'sepolia'].map(chain => [
      chain, Object.fromEntries(fields.map(key => [key, integer(row.chain_diagnostics?.[chain]?.[key])])),
    ])),
  };
}

function validateRelease(release, now) {
  const evidence = instant(release.evidence_at);
  const expiry = instant(release.expires_at);
  const activated = instant(release.activated_at);
  check(release.chain === 'sepolia' && release.status === 'active', 'release_not_active');
  check(version(release.version) && release.format_id === 'fidesorigin.daily.v1' &&
    release.chain_id === 11155111, 'release_identity');
  check(release.complete === true && release.pending_count === 0, 'release_incomplete');
  check(release.block_number > 0 && hash(release.block_hash) && hash(release.root), 'release_chain_reference');
  check(evidence <= activated && activated <= now && now < expiry, 'release_outside_window');
  check(expiry - evidence > 0 && expiry - evidence <= MAX_EVIDENCE_WINDOW_MS, 'release_window');
  check(release.member_count > 0 && release.high_count <= release.member_count &&
    release.official_count <= release.member_count, 'release_totals');
  check(release.source_key_count === 3 && release.source_has_scam_sniffer === false, 'live_source_scope');
  check(release.active_scam_members === 0, 'active_scam_sniffer_member');
  check(release.manifest_scope_valid === true, 'invalid_manifest_scope');
  check(release.source_memberships_valid === true, 'source_membership_mismatch');
  check(release.archive_scope === 'historical_only' && release.archive_healthy === true, 'archive_scope');
  check(release.archive_count === ARCHIVE_COUNT && release.archive_member_count === ARCHIVE_COUNT, 'archive_count');
  check(release.archive_sha256 === ARCHIVE_SHA256 && release.archive_members_sha256 === ARCHIVE_SHA256, 'archive_hash');
  check(instant(release.archive_updated_at) === instant(ARCHIVE_UPDATED_AT), 'archive_updated_at');
  const checked = instant(release.archive_checked_at, 'archive_observation');
  check(checked <= evidence && expiry <= checked + MAX_EVIDENCE_WINDOW_MS, 'archive_observation');
}

function validateProjection(release, projection) {
  check(projection.exposed_unmatched_rows === 0, 'exposed_unmatched_row');
  check(projection.active_scam_sniffer_rows === 0, 'active_scam_sniffer_row');
  check(projection.legacy_75_exposed_rows === 0, 'legacy_75_exposed_row');
  check(projection.member_rows === release.member_count, 'member_projection_count');
  // Publication signs and writes only formal members. A review candidate can
  // already have an independent row but publication must never create one.
  check(projection.review_rows <= release.review_count, 'review_projection_count');
  check(projection.member_score_mismatches === 0, 'member_projection_score');
}

function expectedStats(release) {
  const total = release.member_count + release.review_count;
  return {
    methodology: METHODOLOGY,
    data_version: release.version,
    block_number: release.block_number,
    root: release.root,
    official_list_addresses: release.official_count,
    review_required_addresses: total - release.official_count,
    risk_addresses_total: total,
    risk_addresses_high: release.high_count,
    sanctions_addresses: total,
    phishing_addresses: 0,
    overlap_addresses: 0,
    sources: {
      ofac: release.ofac_count,
      uksl: release.uksl_count,
      opensanctions: release.opensanctions_count,
      scam_sniffer: 0,
    },
    archive: {
      source: 'scam_sniffer',
      status: 'historical',
      address_count: ARCHIVE_COUNT,
      updated_at: ARCHIVE_UPDATED_AT,
      checked_at: release.archive_checked_at,
      sha256: ARCHIVE_SHA256,
    },
    evidence_at: release.evidence_at,
    expires_at: release.expires_at,
  };
}

function sameObject(actual, expected) {
  return actual !== null && typeof actual === 'object' && !Array.isArray(actual) &&
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => actual[key] === value);
}

function sameArchive(actual, expected) {
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual) ||
      Object.keys(actual).length !== Object.keys(expected).length) return false;
  for (const key of ['source', 'status', 'address_count', 'sha256']) {
    if (actual[key] !== expected[key]) return false;
  }
  return instant(actual.updated_at) === instant(expected.updated_at) &&
    (actual.checked_at === null || expected.checked_at === null
      ? actual.checked_at === expected.checked_at
      : instant(actual.checked_at) === instant(expected.checked_at));
}

function validatePublic(stats, release, now) {
  const expected = expectedStats(release);
  check(stats && typeof stats === 'object' && stats.methodology === METHODOLOGY, 'public_methodology');
  for (const key of [
    'risk_addresses_total', 'risk_addresses_high', 'sanctions_addresses',
    'phishing_addresses', 'overlap_addresses',
  ]) check(stats[key] === expected[key], 'public_total_mismatch');
  // A compatible client may display older statistics. Neither public route
  // can establish a production proof without its own identity and split.
  for (const key of ['data_version', 'block_number', 'root']) {
    check(Object.hasOwn(stats, key) && stats[key] === expected[key], 'public_release_mismatch');
  }
  for (const key of ['official_list_addresses', 'review_required_addresses']) {
    check(Object.hasOwn(stats, key) && stats[key] === expected[key], 'public_split_mismatch');
  }
  check(sameObject(stats.sources, expected.sources), 'public_source_mismatch');
  check(sameArchive(stats.archive, expected.archive), 'public_archive_mismatch');
  check(instant(stats.evidence_at) === instant(expected.evidence_at), 'public_evidence_mismatch');
  check(instant(stats.expires_at) === instant(expected.expires_at), 'public_expiry_mismatch');
  const generated = instant(stats.generated_at);
  check(instant(release.activated_at) <= generated && generated <= now + MAX_CLOCK_SKEW_MS &&
    generated < instant(stats.expires_at), 'public_generation_time');
  check(stats.risk_addresses_total === stats.sanctions_addresses, 'public_total_identity');
  check(stats.phishing_addresses === 0 && stats.sources.scam_sniffer === 0, 'public_live_scam_count');
}

async function readPublic(url, request) {
  const response = await request(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(35000),
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
  });
  check(response.status === 200, 'public_unavailable');
  const stats = await response.json();
  check(stats && typeof stats === 'object', 'public_invalid');
  return stats;
}

function validateArchiveDecision(sample, address, release, now) {
  const code = 'public_archive_decision';
  const s = sample.screening;
  const context = { chain: release.chain, fields: { operation: 'screen' } };
  check(matchesScope(sample, address, context) && sample.error_code == null &&
    typeof s.decision_id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s.decision_id) &&
    sample.known_address === true && s.known_address === true &&
    [sample.tags, sample.risk_factors, s.sources, s.triggered_rule_ids].every(
      items => Array.isArray(items) && items.length === 0
    ) &&
    s.action === 'review' && s.quality === 'valid' && s.degraded === false &&
    s.list_status === 'no_match' && s.registry_flag === false && s.reason_codes.length === 1 &&
    Array.isArray(s.covered_sources) && s.covered_sources.length === LIVE_SOURCES.length &&
    LIVE_SOURCES.every(source => s.covered_sources.includes(source)), code);
  check(version(s.policy_version) && s.data_version === release.version &&
    s.block_number === release.block_number && s.block_hash === release.block_hash &&
    s.root === release.root, code);
  const evidence = instant(s.evidence_at, code);
  const expiry = instant(s.expires_at, code);
  const read = instant(s.read_at, code);
  const registry = instant(s.registry_read_at, code);
  const evaluated = instant(s.evaluated_at, code);
  // The score can be cached while the registry observation is refreshed, or
  // vice versa. Both must belong to this evidence window before the read.
  check(evidence === instant(release.evidence_at) && expiry === instant(release.expires_at) &&
    evidence <= registry && registry <= read && evidence <= evaluated && evaluated <= read &&
    instant(release.activated_at) <= read && read <= now + MAX_CLOCK_SKEW_MS && read < expiry, code);
}

async function readPublicArchiveSample(url, address, request, {
  release, clock,
  attempts = PUBLIC_SCOPE_ATTEMPTS,
  retryDelay = PUBLIC_SCOPE_RETRY_MS,
} = {}) {
  const target = new URL(url);
  target.searchParams.set('address', address);
  target.searchParams.set('chain', 'sepolia');
  target.searchParams.set('operation', 'screen');
  let sample;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response;
    try {
      response = await request(target.toString(), {
        redirect: 'error',
        signal: AbortSignal.timeout(35000),
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      });
    } catch {
      if (attempt === attempts) throw new AuditError('public_archive_unavailable');
      await new Promise(resolve => setTimeout(resolve, retryDelay));
      continue;
    }
    const rolling = [429, 502, 503, 504].includes(response.status);
    if (rolling && attempt < attempts) {
      await new Promise(resolve => setTimeout(resolve, retryDelay));
      continue;
    }
    check(response.status === 200, 'public_archive_unavailable');
    sample = await response.json();
    // The audit workflow starts on the merge commit while backend and gateway
    // deployments can still be rolling. Wait only for the additive field or a
    // transient deployment response. A wrong scope or score fails immediately.
    if (sample?.record_scope === undefined && attempt < attempts) {
      await new Promise(resolve => setTimeout(resolve, retryDelay));
      continue;
    }
    break;
  }
  check(sample && typeof sample === 'object', 'public_archive_invalid');
  check(sample.record_scope === 'historical_only', 'public_archive_scope');
  check(sample.risk_score === 0 && sample.risk_level === 'UNKNOWN', 'public_archive_score');
  const screening = sample.screening;
  check(screening && screening.community_scope === 'historical_only' &&
    screening.community_listed === true &&
    Array.isArray(screening.reason_codes) &&
    screening.reason_codes.includes('scam_sniffer_historical'), 'public_archive_membership');
  validateArchiveDecision(sample, address, release, clock());
  return sample;
}

function fingerprintArchive(rows, sampleIndices) {
  check(Array.isArray(rows) && rows.length > 0 &&
    rows.every(value => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) &&
      !/^0x0{40}$/i.test(value)), 'archive_source_invalid');
  const members = new Set(rows.map(value => value.toLowerCase()));
  const sorted = [...members].sort();
  const sha256 = createHash('sha256').update(sorted.join('\n')).digest('hex');
  check(members.size === rows.length, 'archive_source_invalid');
  const indexes = sampleIndices ?? [0, Math.floor((sorted.length - 1) / 2), sorted.length - 1];
  return {
    address_count: members.size,
    sha256,
    samples: [...new Set(indexes.map(index => sorted[index]))],
  };
}

async function verifySourceArchive(request = fetch, sampleIndices) {
  for (const [url, accept] of [
    [ARCHIVE_SOURCE_URL, 'application/json'],
    [ARCHIVE_CONTENTS_URL, 'application/vnd.github.raw+json'],
  ]) {
    let response;
    try {
      response = await request(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(35000),
        headers: { Accept: accept },
      });
    } catch {
      continue;
    }
    if (response.status !== 200) continue;
    const proof = fingerprintArchive(await response.json(), sampleIndices);
    check(proof.address_count === ARCHIVE_COUNT && proof.sha256 === ARCHIVE_SHA256,
      'archive_source_mismatch');
    return proof;
  }
  throw new AuditError('archive_source_unavailable');
}

async function verifyChain(release, readPairOperation = readPair, read = readOnly) {
  const data = rootAbi.encodeFunctionData('merkleRoot');
  const at = toQuantity(release.block_number);
  const observations = await readPairOperation(async url => {
    check(BigInt(await read(url, 'eth_chainId', [])) === 11155111n, 'chain_id');
    const block = await read(url, 'eth_getBlockByNumber', [at, false]);
    check(block && BigInt(block.number) === BigInt(release.block_number) &&
      String(block.hash).toLowerCase() === release.block_hash.toLowerCase(), 'chain_block');
    const encoded = await read(url, 'eth_call', [{ to: MERKLE, data }, at]);
    const [root] = rootAbi.decodeFunctionResult('merkleRoot', encoded);
    check(String(root).toLowerCase() === release.root.toLowerCase(), 'chain_root');
    return { block_hash: String(block.hash).toLowerCase(), root: String(root).toLowerCase() };
  });
  check(observations.length === 2 && JSON.stringify(observations[0]) === JSON.stringify(observations[1]),
    'chain_readers_disagree');
  return { readers: observations.length, root_matches: true };
}

async function readDatabase(client) {
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const release = await client.query(RELEASE_SQL);
    const projection = await client.query(PROJECTION_SQL);
    const unmatched = await client.query(UNMATCHED_COUNT_SQL);
    await client.query('ROLLBACK');
    return { release: release.rows, projection: projection.rows, unmatched: unmatched.rows };
  } finally {
    await client.end();
  }
}

async function audit({ client, request = fetch, readPairOperation = readPair, read = readOnly,
  now, publicUrls = PUBLIC_STATS_URLS, verifyArchive = verifySourceArchive,
  publicRetryDelay = PUBLIC_SCOPE_RETRY_MS, publicRetryAttempts = PUBLIC_SCOPE_ATTEMPTS }) {
  const clock = () => now ?? Date.now();
  const database = await readDatabase(client);
  check(database.release.length === 1 && database.projection.length === 1 &&
    database.unmatched.length === 1, 'active_release_count');
  const release = normalizeRelease(database.release[0]);
  const projection = normalizeProjection(database.projection[0]);
  validateRelease(release, clock());
  validateProjection(release, projection);
  const unmatched = checkUnmatched(database.unmatched[0]);

  check(Array.isArray(publicUrls) && publicUrls.length === PUBLIC_STATS_URLS.length, 'public_route_count');
  check(PUBLIC_STATS_URLS.every(url => publicUrls.includes(url)), 'public_routes_invalid');
  const stats = await Promise.all(publicUrls.map(url => readPublic(url, request)));
  for (const row of stats) validatePublic(row, release, clock());
  const comparable = stats.map(({ generated_at, ...other }) => other);
  check(isDeepStrictEqual(comparable[0], comparable[1]), 'public_routes_disagree');

  // SQL never returns addresses. Resolve positions against the independently
  // downloaded full list and require both hashes before querying any sample.
  const indices = database.projection[0].archive_sample_indices;
  check(Array.isArray(indices) && indices.length === 3 && indices.every((index, i) =>
    Number.isSafeInteger(index) && index >= 0 && index < ARCHIVE_COUNT && (!i || indices[i - 1] < index)
  ), 'archive_sample_selection');
  const source = await verifyArchive(request, indices);
  check(source.address_count === ARCHIVE_COUNT && source.sha256 === ARCHIVE_SHA256,
    'archive_source_mismatch');
  check(Array.isArray(source.samples) && source.samples.length === 3 && new Set(source.samples).size === 3 &&
    source.samples.every(address => typeof address === 'string' && /^0x[0-9a-f]{40}$/.test(address) &&
      !/^0x0+$/.test(address)), 'archive_source_invalid');
  const archiveSamples = await Promise.all(PUBLIC_RISK_URLS.flatMap(url =>
    source.samples.map(address => readPublicArchiveSample(url, address, request, {
      release, clock,
      attempts: publicRetryAttempts, retryDelay: publicRetryDelay,
    }))));
  check(new Set(archiveSamples.map(sample => sample.screening.policy_version)).size === 1, 'public_policy_mismatch');

  const chain = await verifyChain(release, readPairOperation, read);
  const checkedAt = clock();
  validateRelease(release, checkedAt);
  return {
    schema: 'screening-integrity-audit.v1',
    checked_at: new Date(checkedAt).toISOString(),
    methodology: METHODOLOGY,
    release: {
      version: release.version,
      evidence_at: release.evidence_at,
      expires_at: release.expires_at,
      block_number: release.block_number,
    },
    totals: {
      risk_addresses_total: release.member_count + release.review_count,
      official_list_addresses: release.official_count,
      review_required_addresses: release.member_count + release.review_count - release.official_count,
      risk_addresses_high: release.high_count,
      sanctions_addresses: release.member_count + release.review_count,
      phishing_addresses: 0,
    },
    archive: {
      scope: 'historical_only',
      address_count: ARCHIVE_COUNT,
      sha256: ARCHIVE_SHA256,
      source_verified: true,
    },
    database: { ...projection, review_candidates: release.review_count, ...unmatched },
    public: { routes: stats.length, consistent: true, archive_samples: archiveSamples.length },
    chain,
  };
}

function createClient(connectionString) {
  const { Client } = require('pg');
  return new Client({
    connectionString,
    application_name: 'fidesorigin-screening-integrity-audit',
    statement_timeout: 30000,
    query_timeout: 30000,
  });
}

async function main(env = process.env) {
  check(typeof env.BACKEND_DATABASE_URL === 'string' && env.BACKEND_DATABASE_URL.length > 0,
    'database_configuration');
  const urls = typeof env.PUBLIC_STATS_URLS === 'string' && env.PUBLIC_STATS_URLS.trim()
    ? env.PUBLIC_STATS_URLS.split(',').map(value => value.trim()).filter(Boolean)
    : PUBLIC_STATS_URLS;
  const result = await audit({ client: createClient(env.BACKEND_DATABASE_URL), publicUrls: urls });
  const output = JSON.stringify(result);
  check(!/0x[0-9a-f]{40}/i.test(output) && !output.includes(env.BACKEND_DATABASE_URL), 'sensitive_output');
  console.log(output);
  if (env.GITHUB_STEP_SUMMARY) {
    require('node:fs').appendFileSync(env.GITHUB_STEP_SUMMARY,
      '## Screening integrity audit\n\n' + output + '\n');
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('::error::Screening integrity audit failed: ' + (error?.code || 'unavailable'));
    process.exitCode = 1;
  });
}

module.exports = {
  ARCHIVE_COUNT,
  ARCHIVE_SHA256,
  PUBLIC_STATS_URLS,
  PUBLIC_RISK_URLS,
  ARCHIVE_SOURCE_URL,
  ARCHIVE_CONTENTS_URL,
  RELEASE_SQL,
  PROJECTION_SQL,
  audit,
  createClient,
  expectedStats,
  fingerprintArchive,
  normalizeProjection,
  normalizeRelease,
  validateProjection,
  validatePublic,
  validateRelease,
  verifySourceArchive,
  verifyChain,
};
