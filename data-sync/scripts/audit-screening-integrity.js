'use strict';

// Read-only production audit. Selected public addresses and scoring rules
// stay in memory. Never print addresses, row contents, database URLs,
// credentials, RPC payloads or provider error bodies.
const { Interface, toQuantity } = require('ethers');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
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
  'https://api.fidesorigin.com/v1/public/risk-observation',
  'https://fidesorigin.com/api/v1/public/risk-observation',
];
const MAX_EVIDENCE_WINDOW_MS = 26 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const LIVE_SOURCES = ['ofac', 'hmt', 'openSanctions'];
// Both public gateways allow 35s + 1s backoff + 15s upstream. Leave time for transit.
const PUBLIC_REQUEST_TIMEOUT_MS = 60_000;
// Share the retry window across all batches. The job also needs database and chain reads.
const PUBLIC_WINDOW_MS = 9 * 60_000;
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
    SELECT address, (row_number() OVER (ORDER BY address COLLATE "C") - 1)::integer AS position,
      count(*) OVER () AS total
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
  ), controls AS (
    SELECT positions, CASE WHEN cardinality(positions) >= 3 THEN ARRAY[
      positions[1], positions[(cardinality(positions) + 1) / 2], positions[cardinality(positions)]
    ] ELSE ARRAY[]::integer[] END AS chosen FROM eligible
  ), stored AS (
    SELECT lower(address) AS address, address AS raw_address, risk_score,
      COALESCE(NULLIF(tags::jsonb, 'null'::jsonb), '[]'::jsonb) AS tags
    FROM address_risks WHERE chain = 'sepolia'
  ), member_projection AS (
    SELECT member.key, count(risk.address) AS copies,
      bool_or(risk.raw_address = member.key) AS canonical,
      bool_or(member.value->'sources' ? 'openSanctions') AS in_opensanctions,
      bool_or(risk.risk_score IS NULL OR
        risk.risk_score IS DISTINCT FROM (member.value->>'score')::numeric) AS wrong_score
    FROM active
    CROSS JOIN LATERAL jsonb_each(active.manifest->'members') AS member
    LEFT JOIN stored risk ON risk.address = member.key
    WHERE member.key ~ '^0x[0-9a-f]{40}$' AND member.key !~ '^0x0+$'
    GROUP BY member.key
  ), candidates AS (
    SELECT DISTINCT review.address
    FROM active
    CROSS JOIN LATERAL jsonb_array_elements_text(active.manifest->'review_candidates') AS review(address)
    WHERE review.address ~ '^0x[0-9a-f]{40}$' AND review.address !~ '^0x0+$'
      AND NOT (active.manifest->'members' ? review.address)
      AND NOT (COALESCE(active.manifest->'removed', '[]'::jsonb) ? review.address)
      AND NOT (COALESCE(active.manifest->'pending_removals', '[]'::jsonb) ? review.address)
  ), ranked AS (
    SELECT address, row_number() OVER (ORDER BY address COLLATE "C") AS position,
      count(*) OVER () AS total
    FROM candidates
  ), sample_keys AS (
    SELECT address, position, false AS selected
    FROM ranked_archive WHERE position IN (0, (total - 1) / 2, total - 1)
    UNION ALL
    SELECT address, position, true FROM ranked WHERE position IN (1, (total + 1) / 2, total)
  ), samples AS (
    SELECT position, selected, jsonb_build_object(
      'address', sample.address,
      'candidate', EXISTS (SELECT 1 FROM candidates c WHERE c.address = sample.address),
      'historical', COALESCE(active.manifest->'risk_only', '[]'::jsonb) ? sample.address,
      'excluded', COALESCE(active.manifest->'community'->'excluded', '[]'::jsonb) ? sample.address,
      'member', CASE WHEN member IS NOT NULL THEN jsonb_build_object(
        'sources', member->'sources', 'score', member->'score', 'review', member->'review') END,
      'scam', EXISTS (SELECT 1 FROM stored risk WHERE risk.address = sample.address AND (
        risk.tags ?| ARRAY['fraud','phishing','hack'] OR
        (risk.tags ? 'scam' AND NOT (risk.tags ?| ARRAY['SCAM_SNIFFER','SCAM_SNIFFER_STATIC'])))),
      'reports', (SELECT count(*) FROM address_reports report WHERE report.address = sample.address
        AND report.chain = 'sepolia' AND report.status = 'confirmed')
    ) AS evidence
    FROM sample_keys sample CROSS JOIN active
    CROSS JOIN LATERAL (SELECT active.manifest->'members'->sample.address AS member) m
  ), rule_inputs AS (
    SELECT id, name, risk_weight, risk_score_impact, condition,
      CASE WHEN name = 'large_amount_transfer' THEN
        CASE WHEN condition::jsonb = '{}'::jsonb THEN 100e18
          WHEN jsonb_typeof(condition::jsonb->'threshold_eth') = 'number'
            AND condition::jsonb = jsonb_build_object('threshold_eth', condition::jsonb->'threshold_eth')
          THEN (condition::jsonb->>'threshold_eth')::numeric * 1e18 END
      END AS threshold_wei
    FROM risk_rules WHERE is_active IS TRUE
  ), active_rules AS (
    -- The engine truncates the query threshold to whole wei, then scores
    -- against the original threshold. Match the policy's 1e-18 .. 1e18 ETH.
    SELECT rule_inputs.*, CASE WHEN threshold_wei BETWEEN 1 AND 1e36 THEN
      risk_score_impact * trunc(threshold_wei) / threshold_wei * risk_weight
    END AS transfer_min FROM rule_inputs
  ), audited AS (
    -- A normal risk query replaces scores and factors, preserving old tags.
    -- A live row must explain its entire score without the historical import.
    SELECT p.*, CASE WHEN p.chain = 'sepolia' AND p.marked AND NOT p.protected
      AND p.tags <@ '["SCAM_SNIFFER","SCAM_SNIFFER_STATIC","scam"]'::jsonb THEN
      (p.record_scope = 'live' AND p.risk_score >= 0 AND (
        SELECT count(*) BETWEEN 1 AND 3 AND count(*) = count(DISTINCT item->>'name')
          AND bool_and((
            rule.name IN ('new_address','large_amount_transfer','high_frequency_transactions')
            AND rule.risk_weight > 0 AND rule.risk_weight <= 1
            AND item->'weight' = to_jsonb(rule.risk_weight)
            AND rule.risk_score_impact > 0 AND rule.risk_score_impact <= 100
            AND points > 0 AND points <= 100 * rule.risk_weight + 1e-12
            AND CASE WHEN rule.name = 'new_address'
              THEN points <= rule.risk_score_impact * rule.risk_weight + 1e-12
              WHEN rule.name = 'large_amount_transfer' THEN points + 1e-12 >= rule.transfer_min
              ELSE points + 1e-12 >= rule.risk_score_impact * rule.risk_weight END
          ) IS TRUE)
          -- The engine adds floats in factor order and stores the decimal
          -- string of the capped total. A positive hit can round to 0.00.
          AND round(least(100::float8, sum(points::float8 ORDER BY ord))::text::numeric, 2) = p.risk_score
          AND p.risk_level::text = CASE WHEN sum(points::float8 ORDER BY ord) >= 95 THEN 'CRITICAL'
            WHEN sum(points::float8 ORDER BY ord) >= 80 THEN 'HIGH'
            WHEN sum(points::float8 ORDER BY ord) >= 50 THEN 'MEDIUM' ELSE 'LOW' END
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.factors) = 'array' THEN p.factors END)
          WITH ORDINALITY AS f(item, ord)
        LEFT JOIN active_rules rule ON rule.name = item->>'name'
        CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(item->'score') = 'number'
          THEN (item->>'score')::numeric END AS points) value
      )) IS NOT TRUE ELSE false END AS unexplained_marker
    FROM projected p
  )
  SELECT
    (SELECT chosen FROM controls) AS archive_sample_indices,
    -- Prefer the fixed archive samples we already check on both routes.
    ARRAY(SELECT n FROM controls CROSS JOIN LATERAL unnest(positions) AS remaining(n)
      WHERE n <> ALL(chosen)
      ORDER BY n IN (SELECT position FROM sample_keys WHERE NOT selected) DESC, n
      LIMIT 3) AS archive_reserve_indices,
    count(*) FILTER (WHERE record_scope = 'live') AS live_projection_rows,
    count(*) FILTER (WHERE record_scope = 'historical_only') AS historical_projection_rows,
    count(*) FILTER (WHERE pending_unmatched AND record_scope IS NOT NULL) AS exposed_unmatched_rows,
    -- Only an empty, recomputed UNKNOWN is a clean zero. A NULL or malformed
    -- factor must never grant the historical exemption to a marked 75.
    count(*) FILTER (WHERE unexplained_marker AND risk_score IS DISTINCT FROM 75
      AND (risk_score = 0 AND risk_level = 'UNKNOWN' AND factors = '[]'::jsonb) IS NOT TRUE)
      AS active_scam_sniffer_rows,
    count(*) FILTER (WHERE chain = 'sepolia' AND risk_score = 75 AND (
      (archive_fields AND record_scope IS NOT NULL AND projected_score <> 0)
      OR (unexplained_marker AND archive_fields IS NOT TRUE)
    )) AS legacy_75_exposed_rows,
    count(*) FILTER (WHERE chain = 'sepolia' AND archive_fields AND risk_score = 75
      AND record_scope IS NOT NULL AND projected_score = 0) AS legacy_75_archived_rows,
    (SELECT count(*) FROM member_projection WHERE copies = 1 AND canonical) AS member_rows,
    (SELECT count(*) FROM member_projection WHERE in_opensanctions) AS opensanctions_members,
    (SELECT count(*) FROM candidates) AS review_candidates,
    (SELECT count(*) FROM candidates JOIN stored USING (address)) AS review_rows,
    (SELECT count(*) - count(DISTINCT address) FROM candidates JOIN stored USING (address))
      AS review_duplicate_rows,
    COALESCE((SELECT jsonb_agg(evidence ORDER BY position) FROM samples WHERE selected), '[]'::jsonb)
      AS review_samples,
    (SELECT jsonb_agg(evidence ORDER BY position) FROM samples WHERE NOT selected) AS archive_samples,
    (SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'weight', risk_weight,
        'impact', risk_score_impact, 'transfer_min', transfer_min, 'min_reports', CASE WHEN name = 'reported_address'
          THEN COALESCE(condition::jsonb->'min_reports', '1'::jsonb) END,
        'scoped', name = 'sanctioned_list' AND
          condition::jsonb = '{"source":"OFAC SDN"}'::jsonb))
      FROM active_rules) AS scoring_rules,
    (SELECT count(*) FROM member_projection WHERE copies > 0 AND wrong_score) AS member_score_mismatches
  FROM audited
`;

class AuditError extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

function check(condition, code, detail) {
  if (!condition) throw new AuditError(code, detail);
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
    'member_rows', 'opensanctions_members', 'review_candidates', 'review_rows', 'review_duplicate_rows',
    'member_score_mismatches',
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
  check(projection.review_candidates === release.review_count, 'review_manifest_scope');
  check(projection.opensanctions_members + projection.review_candidates === release.opensanctions_count,
    'review_source_count');
  // Candidates live in the manifest. Previously known addresses may already
  // have an independent risk row, but publication need not create one.
  check(projection.review_rows <= release.review_count && projection.review_duplicate_rows === 0,
    'review_projection_count');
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
    signal: AbortSignal.timeout(PUBLIC_REQUEST_TIMEOUT_MS),
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
  });
  check(response.status === 200, 'public_unavailable');
  const stats = await response.json();
  check(stats && typeof stats === 'object', 'public_invalid');
  return stats;
}

async function readPublicStats(urls, request, release, clock, retryDelay) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const rows = await Promise.all(urls.map(url => readPublic(url, request)));
    for (const row of rows) validatePublic(row, release, clock());
    check(rows.every(row => [row.monitored_transactions, row.blocked_today].every(
      value => Number.isSafeInteger(value) && value >= 0)), 'public_routes_disagree');
    const [first, second] = rows.map(({ generated_at, ...other }) => other);
    if (isDeepStrictEqual(first, second)) return rows;
    // The two gateway caches can straddle a transaction or UTC midnight.
    // Only valid operational counters may drift. Recheck both full proofs once.
    const stable = rows.map(({ generated_at, monitored_transactions, blocked_today, ...other }) => other);
    if (attempt === 2 || instant(rows[0].generated_at) === instant(rows[1].generated_at) ||
        !isDeepStrictEqual(stable[0], stable[1])) break;
    await new Promise(resolve => setTimeout(resolve, 2 * retryDelay)); // 60 s aggregate cache TTL
  }
  throw new AuditError('public_routes_disagree');
}

function validateSampleWindow(s, release, now, code) {
  check(typeof s.decision_id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s.decision_id), code, 'decision_id');
  check(version(s.policy_version) && s.data_version === release.version &&
    s.block_number === release.block_number && s.block_hash === release.block_hash &&
    s.root === release.root, code, 'release');
  const evidence = instant(s.evidence_at, code);
  const expiry = instant(s.expires_at, code);
  const read = instant(s.read_at, code);
  const registry = instant(s.registry_read_at, code);
  const evaluated = instant(s.evaluated_at, code);
  // The score can be cached while the registry observation is refreshed, or
  // vice versa. Both must belong to this evidence window before the read.
  check(evidence === instant(release.evidence_at) && expiry === instant(release.expires_at) &&
    evidence <= registry && registry <= read && evidence <= evaluated && evaluated <= read &&
    instant(release.activated_at) <= read && read <= now + MAX_CLOCK_SKEW_MS && read < expiry, code, 'window');
}

function validateArchiveDecision(sample, address, release, now) {
  const code = 'public_archive_decision';
  const s = sample.screening;
  const context = { chain: release.chain, fields: { operation: 'screen' } };
  check(s.quality === 'valid' && s.degraded === false && sample.error_code == null, code, 'quality');
  check(matchesScope(sample, address, context), code, 'scope');
  check(sample.known_address === true && s.known_address === true &&
    [sample.tags, sample.risk_factors, s.sources, s.triggered_rule_ids].every(
      items => Array.isArray(items) && items.length === 0
    ), code, 'independent_evidence');
  check(s.action === 'review' && s.list_status === 'no_match' &&
    s.registry_flag === false && s.reason_codes.length === 1, code, 'decision');
  check(Array.isArray(s.covered_sources) && s.covered_sources.length === LIVE_SOURCES.length &&
    LIVE_SOURCES.every(source => s.covered_sources.includes(source)), code, 'coverage');
  validateSampleWindow(s, release, now, code);
}

function sameSet(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    expected.every(name => actual.includes(name));
}

function validateScreening(sample, { address, member }, release, now) {
  const s = sample.screening;
  check(sample.error_code == null && matchesScope(sample, address, {
    chain: release.chain, fields: { operation: 'screen' },
  }), 'public_sample_scope');
  validateSampleWindow(s, release, now, 'public_sample_evidence');
  check(s.quality === 'valid' && s.degraded === false && s.registry_flag === Boolean(member) &&
    sameSet(s.covered_sources, LIVE_SOURCES) && sameSet(s.sources, member?.sources ?? []) &&
    // The stored projection must match exactly. Public screening can add
    // independent factors, so dailyScreening uses the member score as a floor.
    (!member || sample.risk_score >= member.score), 'public_sample_evidence');
}

function expectedReportScore(count, rule) {
  if (!rule) return 0;
  const minimum = rule.min_reports ?? 1;
  check(Number.isInteger(minimum) && minimum > 0, 'public_sample_rules');
  return count >= minimum ? Math.min(count * rule.impact, 100) * rule.weight : 0;
}

function validateFactors(sample, probe, rules) {
  const s = sample.screening;
  const factors = sample.risk_factors;
  const ids = s.triggered_rule_ids;
  check(Array.isArray(factors) && factors.every(factor =>
    typeof factor?.name === 'string' && factor.name.length > 0 &&
    Number.isFinite(factor.weight) && factor.weight > 0 && factor.weight <= 1 &&
    Number.isFinite(factor.score) && factor.score > 0 && factor.score <= 100 * factor.weight + 1e-12),
  'public_sample_factors');
  const names = new Set(factors.map(f => f.name));
  const signal = names.has('registry_risk_signal');
  const sanctioned = names.has('sanctioned_list');
  const registryRule = rules.get('sanctioned_list');
  const attributed = !registryRule?.scoped || (s.list_status === 'match' && s.sources.includes('ofac'));
  const reportScore = expectedReportScore(probe.reports, rules.get('reported_address'));
  // A registry signal without OFAC attribution is not a triggered rule.
  // A database fallback is never valid for the required non-degraded read.
  check(names.size === factors.length && !names.has('database_risk_signal') &&
    sanctioned === (s.registry_flag && attributed) && signal === (s.registry_flag && !attributed) &&
    names.has('scam_list') === probe.scam &&
    names.has('reported_address') === (reportScore > 0) &&
    s.known_address === (probe.historical || s.registry_flag || names.has('scam_list') || names.has('reported_address')) &&
    Math.min(100, factors.reduce((sum, factor) => sum + factor.score, 0)) === sample.risk_score &&
    Array.isArray(ids) && ids.length === factors.length - Number(signal) &&
    ids.every(Number.isSafeInteger) && new Set(ids).size === ids.length,
  'public_sample_factors');
  // Transaction and age scores vary at read time. Recompute only the list
  // and report factors supported by this database snapshot.
  for (const factor of factors) {
    const reserved = factor.name === 'registry_risk_signal';
    const rule = reserved ? registryRule : rules.get(factor.name);
    check(rule && factor.weight === rule.weight && (reserved || ids.includes(rule.id)),
      'public_sample_factors');
    if (rule === registryRule || rule.name === 'scam_list') {
      check(factor.score === Math.min(100, Math.min(rule.impact, 100) * rule.weight), 'public_sample_factors');
    } else if (rule.name === 'reported_address') {
      check(factor.score === reportScore, 'public_sample_factors');
    } else {
      check(Number.isFinite(rule.impact) && rule.impact > 0 && rule.impact <= 100, 'public_sample_factors');
      // Age decays from the weighted impact. Frequency grows from it to the cap.
      const base = rule.impact * rule.weight;
      if (rule.name === 'new_address') check(factor.score <= base, 'public_sample_factors');
      if (rule.name === 'high_frequency_transactions') check(factor.score >= base, 'public_sample_factors');
      if (rule.name === 'large_amount_transfer') {
        check(Number.isFinite(rule.transfer_min) && rule.transfer_min > 0 &&
          factor.score + 1e-12 >= rule.transfer_min, 'public_sample_factors');
      }
    }
  }
  const score = sample.risk_score;
  const level = !factors.length ? 'UNKNOWN' : score >= 95 ? 'CRITICAL' :
    score >= 80 ? 'HIGH' : score >= 50 ? 'MEDIUM' : 'LOW';
  check(sample.risk_level === level, 'public_archive_score');
  return signal;
}

function screeningProbes(archive, projection, reviewCount) {
  const samples = projection.review_samples;
  const retained = projection.archive_samples;
  check(Array.isArray(samples) && samples.length === Math.min(3, reviewCount) &&
    new Set(samples.map(row => row?.address)).size === samples.length, 'review_sample_count');
  check(Array.isArray(retained) && retained.length === 3 &&
    new Set(retained.map(row => row?.address)).size === 3 &&
    retained.every(row => row?.historical !== row?.excluded), 'archive_sample_scope');
  check(samples.every(row => row?.candidate === true), 'review_sample_scope');
  const probes = new Map();
  for (const row of [...retained, ...samples]) {
    check(typeof row?.address === 'string' && /^0x[0-9a-f]{40}$/.test(row.address) &&
      !/^0x0+$/.test(row.address) &&
      Number.isSafeInteger(row.reports) && row.reports >= 0 &&
      [row.historical, row.excluded, row.candidate, row.scam].every(v => typeof v === 'boolean'),
    'review_sample_scope');
    const m = row.member;
    check(row.excluded ? !row.candidate && !row.historical && typeof m?.review === 'boolean' &&
      Number.isInteger(m.score) && m.score >= 0 && m.score <= 100 &&
      Array.isArray(m.sources) && m.sources.length > 0 && new Set(m.sources).size === m.sources.length &&
      m.sources.every(name => LIVE_SOURCES.includes(name)) : m === null, 'archive_sample_scope');
    const overlap = probes.get(row.address);
    check(!overlap || isDeepStrictEqual(overlap, row), 'review_sample_scope');
    probes.set(row.address, row);
  }
  // A database-eligible control can still have a transaction or age score
  // calculated at read time. Keep verified spare positions in the same batch.
  for (const [index, address] of archive.entries()) {
    const existing = probes.get(address);
    check(!existing || (existing.historical && !existing.candidate && !existing.scam && !existing.reports),
      'archive_sample_scope');
    probes.set(address, {
      address, historical: true, scam: false, reports: 0, control: true, spare: index >= 3 && !existing,
    });
  }
  return [...probes.values()];
}

async function readPublicSample(url, probe, request, release, rules, {
  clock,
  deadline,
  attempts = PUBLIC_SCOPE_ATTEMPTS,
  retryDelay = PUBLIC_SCOPE_RETRY_MS,
} = {}) {
  const { address, historical, member, candidate } = probe;
  const target = new URL(url);
  target.searchParams.set('address', address);
  target.searchParams.set('chain', 'sepolia');
  target.searchParams.set('operation', 'screen');
  target.searchParams.set('read_only', 'true');
  let sample;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (attempt > 1) {
      try {
        await sleep(retryDelay, undefined, { signal: deadline });
      } catch {
        throw new AuditError('public_archive_unavailable');
      }
    }
    check(!deadline.aborted, 'public_archive_unavailable');
    let response;
    try {
      response = await request(target.toString(), {
        redirect: 'error',
        signal: AbortSignal.any([deadline, AbortSignal.timeout(PUBLIC_REQUEST_TIMEOUT_MS)]),
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      });
    } catch {
      if (deadline.aborted || attempt === attempts) throw new AuditError('public_archive_unavailable');
      continue;
    }
    const rolling = [429, 502, 503, 504].includes(response.status);
    if (rolling && attempt < attempts) continue;
    check(response.status === 200, 'public_archive_unavailable');
    check(response.headers?.get('X-FidesOrigin-Read-Only') === 'true', 'public_read_only_unconfirmed');
    // Quoted directive arguments may contain commas and are not directives.
    const cache = (response.headers.get('Cache-Control') ?? '').replace(/"(?:[^"\\]|\\.)*(?:"|\\?$)/g, '""');
    check(cache.split(',').some(value => value.trim().toLowerCase() === 'no-store'),
      'public_observation_cacheable');
    sample = await response.json();
    // The audit workflow starts on the merge commit while backend and gateway
    // deployments can still be rolling. Wait only for the additive field or a
    // transient deployment response. A wrong scope or score fails immediately.
    if (sample?.record_scope === undefined && attempt < attempts) continue;
    break;
  }
  check(sample && typeof sample === 'object', 'public_archive_invalid');
  const dynamic = probe.control && sample.record_scope === 'live' &&
    sample.known_address === true && Array.isArray(sample.tags) && !sample.tags.length &&
    Array.isArray(sample.risk_factors) && sample.risk_factors.length > 0 &&
    sample.risk_factors.every(factor =>
      ['new_address', 'large_amount_transfer', 'high_frequency_transactions'].includes(factor?.name));
  if ((probe.control && !dynamic) || (historical && !candidate && !sample.risk_factors?.length)) {
    check(sample.record_scope === 'historical_only', 'public_archive_scope');
    check(sample.risk_score === 0 && sample.risk_level === 'UNKNOWN', 'public_archive_score');
  }
  const screening = sample.screening;
  check(screening && screening.community_scope === 'historical_only' &&
    screening.community_listed === historical &&
    Array.isArray(screening.reason_codes) &&
    screening.reason_codes.includes('scam_sniffer_historical') === historical, 'public_archive_membership');
  if (probe.control && !dynamic) {
    validateArchiveDecision(sample, address, release, clock());
    return { policy: screening.policy_version, zero: true };
  }
  validateScreening(sample, probe, release, clock());
  const signal = validateFactors(sample, probe, rules);
  const review = candidate || (member && (member.review ||
    !member.sources.some(name => name === 'ofac' || name === 'hmt')));
  const high = !member && sample.risk_score >= 80;
  const reasons = [
    ...(historical ? ['scam_sniffer_historical'] : []),
    ...(review ? ['source_review_required'] : []),
    ...(signal ? ['registry_risk_signal'] : []),
    ...(high ? ['high_risk_score'] : []),
  ];
  check(sample.record_scope !== undefined &&
    screening.list_status === (review ? 'unknown' : member ? 'match' : 'no_match') &&
    sameSet(screening.reason_codes, reasons) &&
    screening.action === (member || high ? 'block' : 'review'),
  review ? 'public_review_status' : 'public_sample_evidence');
  // Each route has its own read time and decision ID. Compare the public
  // decision and the contributions before the score cap, ignoring display text.
  const outcome = {
    action: screening.action, list: screening.list_status, reasons: screening.reason_codes.toSorted(),
    scope: sample.record_scope, known: sample.known_address, level: sample.risk_level, score: sample.risk_score,
    factors: Object.fromEntries(sample.risk_factors.map(({ name, weight, score }) => [name, [weight, score]])),
  };
  return { policy: screening.policy_version, zero: false, outcome };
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
  const deadline = AbortSignal.timeout(PUBLIC_WINDOW_MS);
  const stats = await readPublicStats(publicUrls, request, release, clock, publicRetryDelay);

  // Resolve the pure controls against the independently downloaded archive.
  // Both its pinned hash and the release membership hash must match.
  const indices = database.projection[0].archive_sample_indices;
  check(Array.isArray(indices) && indices.length === 3 && indices.every((index, i) =>
    Number.isSafeInteger(index) && index >= 0 && index < ARCHIVE_COUNT && (!i || indices[i - 1] < index)
  ), 'archive_sample_selection');
  const reserves = database.projection[0].archive_reserve_indices;
  check(Array.isArray(reserves) && reserves.length <= 3 &&
    new Set([...indices, ...reserves]).size === indices.length + reserves.length &&
    reserves.every(index => Number.isSafeInteger(index) && index >= 0 && index < ARCHIVE_COUNT),
  'archive_sample_selection');
  const positions = [...indices, ...reserves];
  const source = await verifyArchive(request, positions);
  check(source.address_count === ARCHIVE_COUNT && source.sha256 === ARCHIVE_SHA256,
    'archive_source_mismatch');
  check(Array.isArray(source.samples) && source.samples.length === positions.length &&
    new Set(source.samples).size === positions.length &&
    source.samples.every(address => typeof address === 'string' && /^0x[0-9a-f]{40}$/.test(address) &&
      !/^0x0+$/.test(address)), 'archive_source_invalid');
  const probes = screeningProbes(source.samples, database.projection[0], release.review_count);
  const active = database.projection[0].scoring_rules;
  check(Array.isArray(active), 'public_sample_rules');
  const rules = new Map(active.map(rule => [rule.name, rule]));
  check(rules.size === active.length && rules.has('sanctioned_list') && rules.has('scam_list'),
    'public_sample_rules');
  const inspect = async probe => {
    const pair = await Promise.all(PUBLIC_RISK_URLS.map(url => readPublicSample(url, probe, request, release, rules, {
      clock, deadline, attempts: publicRetryAttempts, retryDelay: publicRetryDelay,
    })));
    check(pair[0].zero === pair[1].zero, 'public_archive_scope');
    check(isDeepStrictEqual(pair[0].outcome, pair[1].outcome), 'public_sample_disagreement');
    return pair;
  };
  // Both routes can share one backend. Leave headroom under its five-read
  // registry limit so a sixth read never queues behind a slow first batch.
  const required = probes.filter(probe => !probe.spare);
  const pairs = [];
  for (let i = 0; i < required.length; i += 2) {
    pairs.push(...await Promise.all(required.slice(i, i + 2).map(inspect)));
  }
  let controls = pairs.filter(pair => pair[0].zero).length;
  for (const spare of probes.filter(probe => probe.spare)) {
    if (controls >= 3) break;
    const pair = await inspect(spare);
    pairs.push(pair);
    if (pair[0].zero) controls++;
  }
  check(controls >= 3, 'archive_sample_selection');
  const policies = pairs.flat().map(result => result.policy);
  check(new Set(policies).size === 1, 'public_policy_mismatch');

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
      fingerprint: require('../../scripts/screening-observations.cjs').fingerprint({
        snapshot: release.version, block: release.block_number, blockHash: release.block_hash,
        root: release.root, evidenceMs: Date.parse(release.evidence_at), expiryMs: Date.parse(release.expires_at),
      }),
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
    database: { ...projection, ...unmatched },
    public: {
      routes: stats.length, consistent: true,
      archive_samples: controls * PUBLIC_RISK_URLS.length,
      review_samples: database.projection[0].review_samples.length * PUBLIC_RISK_URLS.length,
      unique_observations: policies.length,
    },
    chain,
  };
}

// Only public release identifiers leave the aggregate audit. The block hash and
// root verified by the two chain readers are bound into the shared fingerprint.
function integrityReceipt(result, env) {
  if (env.GITHUB_EVENT_NAME !== 'schedule') return null;
  const repository = 'FintechGuy71/FidesOrigin';
  const { GITHUB_RUN_ID: runId, GITHUB_SHA: sha } = env;
  check(env.GITHUB_REPOSITORY === repository && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_WORKFLOW_REF === repository + '/.github/workflows/screening-integrity-audit.yml@refs/heads/main' &&
    env.GITHUB_RUN_ATTEMPT === '1' && /^[1-9]\d*$/.test(runId) && /^[a-f0-9]{40}$/.test(sha),
    'audit_receipt_context');
  return {
    schema: 'screening-integrity-receipt.v1', runId, sha, checkedAt: result.checked_at,
    version: result.release.version, block: result.release.block_number, releaseFingerprint: result.release.fingerprint,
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
  const receipt = integrityReceipt(result, env);
  if (receipt) {
    require('node:fs').writeFileSync('screening-integrity.json', JSON.stringify(receipt) + '\n',
      { flag: 'wx', mode: 0o600 });
  }
  console.log(output);
  if (env.GITHUB_STEP_SUMMARY) {
    require('node:fs').appendFileSync(env.GITHUB_STEP_SUMMARY,
      '## Screening integrity audit\n\n' + output + '\n');
  }
}

if (require.main === module) {
  main().catch(error => {
    const detail = error instanceof AuditError && error.detail ? ' (' + error.detail + ')' : '';
    const code = error instanceof AuditError || /^[A-Z0-9]{5}$/.test(error?.code) ?
      error.code : 'unavailable';
    console.error('::error::Screening integrity audit failed: ' + code + detail);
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
  integrityReceipt,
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
