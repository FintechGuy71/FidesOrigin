'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const {
  ARCHIVE_COUNT,
  ARCHIVE_CONTENTS_URL,
  ARCHIVE_SHA256,
  ARCHIVE_SOURCE_URL,
  PUBLIC_RISK_URLS,
  PUBLIC_STATS_URLS,
  RELEASE_SQL,
  PROJECTION_SQL,
  audit,
  integrityReceipt,
  expectedStats,
  normalizeRelease,
} = require('../scripts/audit-screening-integrity');
const { UNMATCHED_COUNT_SQL } = require('../src/riskVisibility');

const NOW = Date.parse('2026-12-19T10:00:00Z');
const BLOCK_HASH = '0x' + '1'.repeat(64);
const ROOT = '0x' + '2'.repeat(64);
const SAMPLES = ['1', '2', '3'].map(value => '0x' + value.repeat(40));

function release(overrides = {}) {
  return {
    version: 'a'.repeat(64), chain: 'sepolia', status: 'active',
    activated_at: '2026-12-18T13:56:11Z', block_number: 12363114, block_hash: BLOCK_HASH,
    format_id: 'fidesorigin.daily.v1', chain_id: 11155111, complete: true,
    evidence_at: '2026-12-18T13:55:43.094Z', expires_at: '2026-12-19T15:55:30.855Z',
    root: ROOT, member_count: 144, review_count: 0, pending_count: 0, high_count: 144,
    ofac_count: 127, uksl_count: 6, opensanctions_count: 144, official_count: 129,
    source_key_count: 3, source_has_scam_sniffer: false, active_scam_members: 0,
    manifest_scope_valid: true, source_memberships_valid: true,
    archive_scope: 'historical_only', archive_count: ARCHIVE_COUNT, archive_sha256: ARCHIVE_SHA256,
    archive_member_count: ARCHIVE_COUNT, archive_members_sha256: ARCHIVE_SHA256, archive_healthy: true,
    archive_updated_at: '2024-02-28T16:32:49Z',
    archive_checked_at: '2026-12-18T13:55:40.849Z',
    ...overrides,
  };
}

function probe(address, changes = {}) {
  return { address, member: null, historical: true, candidate: false, excluded: false,
    scam: false, reports: 0, ...changes };
}
const EXTRA = '0x' + '1'.padStart(40, '0');

function archiveProbes(first = {}) {
  return [probe(EXTRA, first), probe(SAMPLES[1]), probe(SAMPLES[2])];
}

function projection(overrides = {}) {
  return {
    active_scam_sniffer_rows: 0,
    archive_sample_indices: [0, 1264, ARCHIVE_COUNT - 1],
    archive_reserve_indices: [],
    live_projection_rows: 144, historical_projection_rows: ARCHIVE_COUNT, exposed_unmatched_rows: 0,
    legacy_75_exposed_rows: 0,
    legacy_75_archived_rows: ARCHIVE_COUNT,
    member_rows: 144,
    opensanctions_members: 144,
    review_candidates: 0,
    review_rows: 0,
    review_duplicate_rows: 0,
    review_samples: [],
    archive_samples: SAMPLES.map(address => probe(address)),
    scoring_rules: [
      { id: 7, name: 'sanctioned_list', weight: 1, impact: 100, scoped: true },
      { id: 8, name: 'scam_list', weight: 1, impact: 75 },
      { id: 42, name: 'reported_address', weight: 1, impact: 75 },
      { id: 43, name: 'large_amount_transfer', weight: 1, impact: 30, transfer_min: 30 },
      { id: 44, name: 'new_address', weight: 0.8, impact: 20 },
    ],
    member_score_mismatches: 0,
    ...overrides,
  };
}

function stats(overrides = {}) {
  return {
    ...expectedStats(normalizeRelease(release())),
    monitored_transactions: 0,
    blocked_today: 0,
    generated_at: '2026-12-19T09:59:00Z',
    ...overrides,
  };
}

function diagnostics(overrides = {}) {
  return {
    total_rows: 0, case_conflict_groups: 0, null_score_rows: 0, null_level_rows: 0, null_status_rows: 0,
    live_rows: 0, historical_rows: 0, hidden_rows: 0, live_zero_rows: 0,
    live_zero_with_factors: 0, live_zero_with_list_factor: 0, live_zero_protected: 0,
    archive_rows: 0, archive_first_seen_rows: 0, archive_null_score_rows: 0,
    archive_null_level_rows: 0, archive_null_status_rows: 0, ...overrides,
  };
}

function unmatched(overrides = {}) {
  return {
    unmatched_rows: 0, legacy_unmatched_rows: 0, unexpected_unmatched_rows: 0,
    chain_diagnostics: { ethereum: diagnostics(), sepolia: diagnostics() },
    ...overrides,
  };
}

function client(releaseRow = release(), projectionRow = projection(), unmatchedRow = unmatched()) {
  const queries = [];
  return {
    queries,
    async connect() { queries.push('CONNECT'); },
    async query(sql) {
      queries.push(sql);
      if (sql === RELEASE_SQL) return { rows: [releaseRow] };
      if (sql === PROJECTION_SQL) return { rows: [projectionRow] };
      if (sql === UNMATCHED_COUNT_SQL) return { rows: [unmatchedRow] };
      return { rows: [] };
    },
    async end() { queries.push('END'); },
  };
}

function readOnlyResponse(body) {
  return Response.json(body, { headers: { 'X-FidesOrigin-Read-Only': 'true', 'Cache-Control': 'no-store' } });
}

function request(rows) {
  return async url => {
    const target = new URL(url);
    if (target.pathname.endsWith('/public/risk-observation')) {
      const address = target.searchParams.get('address');
      target.search = '';
      const reply = rows.risk?.[target.toString()] ?? rows.archiveSample;
      return readOnlyResponse(typeof reply === 'function' ? reply(address) : reply ?? archiveSample({}, address));
    }
    return Response.json(rows[url] ?? rows.default);
  };
}

function archiveSample(overrides = {}, address = '0x' + '1'.repeat(40), decision = {}) {
  const data = release();
  const screening = {
    schema_version: 'screening.v1', decision_id: '06723317-2174-494e-8930-0ae134d31148',
    address, chain: 'sepolia', operation: 'screen', asset: null,
    action: 'review', transaction_authorized: false, quality: 'valid', degraded: false,
    list_status: 'no_match', registry_flag: false, sources: [], covered_sources: ['ofac', 'hmt', 'openSanctions'],
    community_scope: 'historical_only', community_listed: true,
    reason_codes: ['scam_sniffer_historical'], triggered_rule_ids: [], known_address: true,
    data_version: data.version, policy_version: 'b'.repeat(64), risk_score: '0.0',
    block_number: data.block_number, block_hash: BLOCK_HASH, root: ROOT,
    evidence_at: data.evidence_at, expires_at: data.expires_at,
    registry_read_at: '2026-12-19T09:59:58.000Z', evaluated_at: '2026-12-19T09:59:59.000Z',
    read_at: '2026-12-19T09:59:59.500Z', ...decision,
  };
  // Recompute the digest after mutating a field. A well-formed decision for a
  // different request or release must still fail the independent audit.
  const canonical = JSON.stringify(screening, Object.keys(screening).sort());
  screening.decision_digest = createHash('sha256').update(canonical).digest('hex');
  return {
    address, chain: 'sepolia', tags: [], risk_factors: [], known_address: true,
    record_scope: 'historical_only', risk_score: 0, risk_level: 'UNKNOWN',
    screening, ...overrides,
  };
}

function chain(root = ROOT, blockHash = BLOCK_HASH) {
  const read = async (_url, method) => {
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_getBlockByNumber') return { number: '0xbca56a', hash: blockHash };
    if (method === 'eth_call') return root;
    throw Error('unexpected method');
  };
  const readPair = async operation => Promise.all([
    operation('https://reader-one.example'), operation('https://reader-two.example'),
  ]);
  return { read, readPair };
}

async function run(options = {}) {
  const rows = options.stats ?? {
    default: stats(),
    [PUBLIC_STATS_URLS[0]]: stats(),
    [PUBLIC_STATS_URLS[1]]: stats(),
  };
  const readers = chain(options.root, options.blockHash);
  return audit({
    client: client(options.release, options.projection, options.unmatched),
    readPairOperation: readers.readPair,
    read: readers.read,
    now: options.now ?? NOW,
    publicUrls: options.publicUrls,
    publicRetryAttempts: options.publicRetryAttempts ?? 2,
    publicRetryDelay: 0,
    request: options.request ?? request(rows),
    verifyArchive: options.verifyArchive ?? (async () => ({
      address_count: ARCHIVE_COUNT, sha256: ARCHIVE_SHA256,
      samples: SAMPLES,
    })),
  });
}

test('the audit proves database, public routes and chain state with aggregate output only', async () => {
  const db = client();
  const readers = chain();
  const result = await audit({
    client: db,
    request: request({
      default: stats(),
      [PUBLIC_STATS_URLS[0]]: stats(),
      [PUBLIC_STATS_URLS[1]]: stats(),
    }),
    readPairOperation: readers.readPair,
    read: readers.read,
    now: NOW,
    publicRetryAttempts: 2,
    publicRetryDelay: 0,
    verifyArchive: async () => ({
      address_count: ARCHIVE_COUNT, sha256: ARCHIVE_SHA256,
      samples: SAMPLES,
    }),
  });
  assert.equal(result.schema, 'screening-integrity-audit.v1');
  assert.equal(result.totals.risk_addresses_total, 144);
  assert.equal(result.archive.address_count, ARCHIVE_COUNT);
  assert.equal(result.archive.source_verified, true);
  assert.equal(result.database.legacy_75_archived_rows, ARCHIVE_COUNT);
  assert.equal(result.public.routes, 2);
  assert.equal(result.public.archive_samples, 6);
  assert.ok(!Object.hasOwn(result.database, 'archive_sample_indices'));
  assert.deepEqual(result.chain, { readers: 2, root_matches: true });
  assert.deepEqual(db.queries.slice(0, 3), ['CONNECT', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', RELEASE_SQL]);
  assert.ok(db.queries.every(sql => !/\b(?:DELETE|UPDATE|DROP|INSERT|TRUNCATE|COMMIT)\b/i.test(sql)));
  assert.equal(db.queries.at(-2), 'ROLLBACK');
  assert.equal(db.queries.at(-1), 'END');
  const output = JSON.stringify(result);
  assert.doesNotMatch(output, /0x[0-9a-f]{40}/i);
  assert.doesNotMatch(output, /postgres|reader-one|reader-two/i);
});

test('active Scam Sniffer evidence and exposed legacy scores fail', async () => {
  await assert.rejects(run({ release: release({ active_scam_members: 1 }) }),
    { code: 'active_scam_sniffer_member' });
  await assert.rejects(run({ projection: projection({ active_scam_sniffer_rows: 1 }) }),
    { code: 'active_scam_sniffer_row' });
  await assert.rejects(run({ projection: projection({ legacy_75_exposed_rows: 1 }) }),
    { code: 'legacy_75_exposed_row' });
  await assert.rejects(run({ projection: projection({ exposed_unmatched_rows: 1 }) }),
    { code: 'exposed_unmatched_row' });
});

test('pre-cutover rows remain visible in the audit but new unsubstantiated rows fail', async () => {
  const legacy = unmatched({ unmatched_rows: 7, legacy_unmatched_rows: 7 });
  const result = await run({ unmatched: legacy });
  assert.equal(result.database.unmatched_rows, 7);
  assert.equal(result.database.legacy_unmatched_rows, 7);
  assert.equal(result.database.unexpected_unmatched_rows, 0);
  await assert.rejects(run({ unmatched: { ...legacy, unmatched_rows: 8, unexpected_unmatched_rows: 1 } }),
    { code: 'unmatched_risk_rows' });
  await assert.rejects(run({ unmatched: { ...legacy, unmatched_rows: 8 } }), { code: 'unmatched_row_counts' });
  await assert.rejects(run({ unmatched: { ...legacy, unexpected_unmatched_rows: null } }),
    { code: 'invalid_aggregate' });
  assert.equal((await run()).database.unmatched_rows, 0);
});

test('archive overlap and null fields are diagnostic aggregates only, never row data', async () => {
  const ethereum = diagnostics({ total_rows: 4, case_conflict_groups: 1, archive_rows: 2, archive_first_seen_rows: 1,
    live_rows: 1, historical_rows: 2, hidden_rows: 1, live_zero_rows: 1, live_zero_with_factors: 1 });
  const sepolia = diagnostics({ total_rows: 2, null_level_rows: 1, archive_rows: 1, archive_null_level_rows: 1 });
  const result = await run({ unmatched: unmatched({ chain_diagnostics: {
    ethereum: { ...ethereum, private_key: 'never-print-this' }, sepolia, other: { address: 'never-print-this' },
  } }) });
  assert.deepEqual(result.database.chain_diagnostics, { ethereum, sepolia });
  assert.doesNotMatch(JSON.stringify(result), /never-print-this/);
});

test('archive scope, count, hash and observation must match the pinned source', async () => {
  for (const [overrides, code] of [
    [{ archive_scope: 'live' }, 'archive_scope'],
    [{ archive_count: 2529 }, 'archive_count'],
    [{ archive_member_count: 2529 }, 'archive_count'],
    [{ archive_sha256: 'b'.repeat(64) }, 'archive_hash'],
    [{ archive_checked_at: null }, 'archive_observation'],
  ]) {
    await assert.rejects(run({ release: release(overrides) }), { code });
  }
});

test('the release SQL reads the complete archive from its actual manifest paths', () => {
  const releaseSource = readFileSync(require.resolve('../src/dailyRelease'), 'utf8');
  assert.match(releaseSource, /risk_only: risk, community,/);
  assert.match(RELEASE_SQL, /manifest->'risk_only'/);
  assert.match(RELEASE_SQL, /manifest->'community'->'excluded'/);
  assert.doesNotMatch(RELEASE_SQL, /manifest->'community'->'risk_only'/);
  assert.match(RELEASE_SQL, /count\(\*\) FROM jsonb_object_keys\(manifest->'members'\)/);
  assert.match(RELEASE_SQL, /count\(\*\) FROM jsonb_object_keys\(manifest->'sources'\)/);
  assert.doesNotMatch(RELEASE_SQL, /jsonb_object_length/);
});

test('missing evidence, archive substitutions and fabricated zeroes cannot pass an audit', async () => {
  for (const value of [null, false, '', ' ', 0.1, -1, '1e0', [], undefined]) {
    await assert.rejects(run({ release: release({ pending_count: value }) }), { code: 'invalid_aggregate' });
    await assert.rejects(run({ projection: projection({ review_rows: value }) }), { code: 'invalid_aggregate' });
  }
  for (const overrides of [
    { archive_scope: null, archive_count: null, archive_sha256: null },
    { archive_scope: null }, { archive_sha256: null }, { archive_updated_at: null },
    { archive_members_sha256: '1'.repeat(64) }, { archive_updated_at: '2025-02-28T16:32:49Z' },
    { archive_checked_at: '2024-02-29T10:00:00Z' }, { evidence_at: '2026-12-18T13:55:43.094' },
    { version: '' }, { version: '0'.repeat(64) }, { version: 'garbage' },
  ]) await assert.rejects(run({ release: release(overrides) }), undefined, Object.keys(overrides)[0]);
  assert.equal((await run({ release: release({ pending_count: '0' }) })).totals.risk_addresses_total, 144);
});

test('each public route must independently return both the full release identity and the counts', async () => {
  const identity = ['data_version', 'block_number', 'root'];
  const split = ['official_list_addresses', 'review_required_addresses'];
  const all = [...identity, ...split];
  for (const missing of [identity, split, all, ...all.map(key => [key])]) {
    const omitted = stats();
    for (const key of missing) delete omitted[key];
    const code = missing.some(key => identity.includes(key)) ? 'public_release_mismatch' : 'public_split_mismatch';
    for (const routes of [[0], [1], [0, 1]]) {
      const rows = { default: stats() };
      for (const index of routes) rows[PUBLIC_STATS_URLS[index]] = omitted;
      await assert.rejects(run({ stats: rows }), { code },
        'missing ' + missing.join(', ') + ' on routes ' + routes.join(', '));
    }
  }
});

test('published identity and both counts must match the active release', async () => {
  assert.equal((await run()).public.routes, 2);
  for (const overrides of [
    { data_version: 'c'.repeat(64) }, { root: BLOCK_HASH },
    { block_number: null }, { block_number: String(release().block_number) },
  ]) await assert.rejects(run({ stats: { default: stats(overrides) } }), { code: 'public_release_mismatch' });
  for (const overrides of [
    { official_list_addresses: 130, review_required_addresses: 14 },
    { official_list_addresses: 129, review_required_addresses: null },
  ]) await assert.rejects(run({ stats: { default: stats(overrides) } }), { code: 'public_split_mismatch' });
});

test('database projection and public statistics must agree with the active release', async () => {
  await assert.rejects(run({ projection: projection({ member_rows: 143 }) }),
    { code: 'member_projection_count' });
  await assert.rejects(run({ projection: projection({ review_rows: 1 }) }),
    { code: 'review_projection_count' });
  await assert.rejects(run({ projection: projection({ member_score_mismatches: 1 }) }),
    { code: 'member_projection_score' });
  await assert.rejects(run({ stats: { default: stats({ risk_addresses_total: 145 }) } }),
    { code: 'public_total_mismatch' });
  await assert.rejects(run({ stats: { default: stats({ sources: { ofac: 1, uksl: 6, opensanctions: 144, scam_sniffer: 0 } }) } }),
    { code: 'public_source_mismatch' });
  await assert.rejects(run({ stats: { default: stats({ archive: { ...stats().archive, status: 'live' } }) } }),
    { code: 'public_archive_mismatch' });
  assert.equal((await run({ stats: { default: stats({
    archive: {
      ...stats().archive,
      updated_at: '2024-02-28T16:32:49.000Z',
      checked_at: '2026-12-18T13:55:40.849+00:00',
    },
  }) } })).public.routes, 2);
  await assert.rejects(run({
    stats: {
      default: stats(),
      [PUBLIC_STATS_URLS[0]]: stats(),
      [PUBLIC_STATS_URLS[1]]: stats({ blocked_today: 1 }),
    },
  }), { code: 'public_routes_disagree' });
});

test('review candidates are verified in the manifest without manufacturing risk rows', async () => {
  const active = release({ review_count: 1, opensanctions_count: 145 });
  const rows = { default: stats({
    risk_addresses_total: 145, sanctions_addresses: 145,
    official_list_addresses: 129, review_required_addresses: 16,
    sources: { ...stats().sources, opensanctions: 145 },
  }) };
  const candidate = '0x' + 'd'.repeat(40);
  rows.archiveSample = address => address === candidate ? archiveSample({ record_scope: 'live' }, address, {
    community_listed: false, known_address: false, list_status: 'unknown', reason_codes: ['source_review_required'],
  }) : archiveSample({}, address);
  const projected = review_rows => projection({
    review_rows, review_candidates: 1, review_samples: [probe(candidate, { candidate: true, historical: false })],
  });
  for (const review_rows of [0, 1]) {
    const result = await run({ release: active, projection: projected(review_rows), stats: rows });
    assert.equal(result.database.review_rows, review_rows);
    assert.equal(result.database.review_candidates, 1);
    assert.equal(result.totals.review_required_addresses, 16);
    assert.equal(result.totals.risk_addresses_total, 145);
  }
  await assert.rejects(run({ release: active, projection: projected(2), stats: rows }),
    { code: 'review_projection_count' });
  for (const [field, code] of [
    ['manifest_scope_valid', 'invalid_manifest_scope'], ['source_memberships_valid', 'source_membership_mismatch'],
  ]) {
    for (const invalid of [false, null]) {
      await assert.rejects(run({ release: { ...active, [field]: invalid }, stats: rows }), { code });
    }
  }
});

test('both public routes must exist and retained archive samples must be publicly zero-score', async () => {
  await assert.rejects(run({
    publicUrls: [PUBLIC_STATS_URLS[0]],
    request: async () => { throw Error('public routes must be checked before fetching'); },
  }), { code: 'public_route_count' });
  for (const [overrides, code] of [
    [{ record_scope: 'live' }, 'public_archive_scope'],
    [{ risk_score: 75 }, 'public_archive_score'],
    [{ risk_level: 'MEDIUM' }, 'public_archive_score'],
    [{ screening: { community_scope: 'historical_only', community_listed: false,
      reason_codes: ['scam_sniffer_historical'] } }, 'public_archive_membership'],
  ]) {
    await assert.rejects(run({ stats: {
      default: stats(),
      [PUBLIC_STATS_URLS[0]]: stats(),
      [PUBLIC_STATS_URLS[1]]: stats(),
      risk: { [PUBLIC_RISK_URLS[1]]: archiveSample(overrides) },
    } }), { code });
  }
});

test('the audit binds a recomputed decision to each requested address, operation and active release', async () => {
  const wrongAddress = '0x' + 'a'.repeat(40);
  const mismatch = { code: 'public_archive_decision' };
  for (const decision of [
    { address: wrongAddress }, { chain: 'ethereum' }, { operation: 'transfer' }, { asset: 'native' },
    { transaction_authorized: true }, { action: 'allow' }, { quality: 'stale' }, { degraded: true },
    { list_status: 'unknown' }, { registry_flag: null }, { risk_score: '75.0' }, { known_address: false },
    { covered_sources: ['ofac', 'ofac', 'hmt', 'openSanctions'] }, { sources: ['ofac'] },
    { reason_codes: ['scam_sniffer_historical', 'rpc_unavailable'] }, { triggered_rule_ids: [1] },
    { data_version: 'b'.repeat(64) }, { policy_version: null }, { root: BLOCK_HASH },
    { block_number: 1 }, { block_hash: ROOT }, { evidence_at: '2026-12-18T13:55:42Z' },
    { decision_id: null }, { decision_id: 'invalid' }, { registry_read_at: null }, { asset: undefined },
    { read_at: '2026-12-19T10:00:00' }, { registry_read_at: '2026-12-19T10:00:00Z' },
    { evaluated_at: '2026-12-19T09:59:59.999Z' }, { read_at: '2026-12-19T10:06:00Z' },
    { expires_at: '2026-12-19T15:55:40Z' }, { read_at: '2026-12-19T15:59:00Z' },
    { evaluated_at: '2026-12-18T11:59:59Z' }, { registry_read_at: '2026-12-18T11:59:59Z' },
  ]) {
    const archiveSampleFor = address => archiveSample({}, address, decision);
    await assert.rejects(run({ stats: { default: stats(), archiveSample: archiveSampleFor } }),
      mismatch, Object.keys(decision)[0]);
  }
  for (const override of [
    { chain: 'ethereum' }, { address: wrongAddress }, { error_code: 'timeout' }, { error_code: false },
    { tags: ['fraud'] }, { risk_factors: [{ name: 'scam_list' }] },
  ]) {
    await assert.rejects(run({ stats: {
      default: stats(), archiveSample: address => archiveSample(override, address),
    } }), mismatch);
  }
  await assert.rejects(run({ stats: {
    default: stats(), archiveSample: address => {
      const sample = archiveSample({}, address);
      sample.screening.decision_digest = '0'.repeat(64);
      return sample;
    },
  } }), mismatch);
  await assert.rejects(run({ stats: {
    default: stats(), risk: {
      [PUBLIC_RISK_URLS[1]]: address => archiveSample({}, address, { policy_version: 'c'.repeat(64) }),
    },
  } }), { code: 'public_policy_mismatch' });
});

test('only drifting operational counts from distinct instants get one fresh comparison', async () => {
  const later = { generated_at: '2026-12-19T09:59:03Z', monitored_transactions: 1, blocked_today: 1 };
  async function compare(first, next, error, calls) {
    const reads = [0, 0];
    const result = run({ request: async url => {
      const route = PUBLIC_STATS_URLS.indexOf(url);
      if (route === -1) return request({})(url);
      const round = reads[route]++;
      return Response.json(stats(route === 0 ? {} : round ? next : first));
    } });
    if (error) await assert.rejects(result, { code: error });
    else assert.equal((await result).public.routes, 2);
    assert.deepEqual(reads, [calls, calls]);
  }
  await compare(later, {}, null, 2);
  await compare(later, later, 'public_routes_disagree', 2);
  await compare(later, { root: BLOCK_HASH }, 'public_release_mismatch', 2);
  for (const changes of [
    { generated_at: '2026-12-19T09:59:00.000+00:00' }, { monitored_transactions: null },
    { blocked_today: -1 }, { other: 'unexpected' },
  ]) await compare({ ...later, ...changes }, {}, 'public_routes_disagree', 1);
  await compare({ ...later, data_version: undefined }, {}, 'public_release_mismatch', 1);
  await compare({ ...later, official_list_addresses: 130 }, {}, 'public_split_mismatch', 1);
});

test('only the two distinct official statistics routes can constitute a public proof', async () => {
  for (const urls of [
    [PUBLIC_STATS_URLS[0], PUBLIC_STATS_URLS[0]], [PUBLIC_STATS_URLS[1], PUBLIC_STATS_URLS[1]],
    [PUBLIC_STATS_URLS[0], PUBLIC_STATS_URLS[0] + '?q=1'],
    [PUBLIC_STATS_URLS[0], 'https://other.example/v1/public/stats'],
  ]) {
    await assert.rejects(run({ publicUrls: urls }), { code: 'public_routes_invalid' });
  }
  assert.equal((await run({ publicUrls: [...PUBLIC_STATS_URLS].reverse() })).public.routes, 2);
});

test('both routes use three distinct, eligible positions from the same verified archive', async () => {
  const { fingerprintArchive } = require('../scripts/audit-screening-integrity');
  const all = Array.from({ length: ARCHIVE_COUNT }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
  const indices = [1, 1265, ARCHIVE_COUNT - 2];
  const selected = indices.map(index => all[index]);
  const seen = [];
  const result = await run({
    projection: projection({ archive_sample_indices: indices, archive_samples: selected.map(address => probe(address)) }),
    verifyArchive: async (_, positions) => {
      assert.deepEqual(positions, indices);
      const proof = fingerprintArchive([...all].reverse(), positions);
      assert.deepEqual(proof.samples, selected);
      assert.equal(proof.sha256, createHash('sha256').update(all.join('\n')).digest('hex'));
      return { ...proof, sha256: ARCHIVE_SHA256 };
    },
    stats: { default: stats(), archiveSample: address => {
      seen.push(address);
      return archiveSample({}, address);
    } },
  });
  assert.equal(result.public.archive_samples, 6);
  assert.deepEqual(seen.sort(), [...selected, ...selected].sort());
  for (const invalid of [null, [], [0, 1], [1, 1, 2], [-1, 0, 1], [1, 2, ARCHIVE_COUNT], ['1', 2, 3]]) {
    await assert.rejects(run({ projection: projection({ archive_sample_indices: invalid }) }),
      { code: 'archive_sample_selection' });
  }
  for (const samples of [[SAMPLES[0]], [SAMPLES[0], SAMPLES[0], SAMPLES[1]]]) {
    await assert.rejects(run({ verifyArchive: async () => ({
      address_count: ARCHIVE_COUNT, sha256: ARCHIVE_SHA256, samples,
    }) }), { code: 'archive_source_invalid' });
  }
});

test('a missing candidate list or projection count is not a verified empty set', async () => {
  await assert.rejects(run({ release: release({ review_count: null }) }), { code: 'invalid_aggregate' });
  await assert.rejects(run({ projection: projection({ review_candidates: null }) }), { code: 'invalid_aggregate' });
  await assert.rejects(run({ release: release({ version: 'invalid' }) }), { code: 'release_identity' });
});

function sampleRequest(transform) {
  return async url => {
    const target = new URL(url);
    const address = target.searchParams.get('address');
    if (!address) return Response.json(stats());
    assert.equal(target.searchParams.get('operation'), 'screen');
    assert.equal(target.searchParams.get('chain'), 'sepolia');
    return readOnlyResponse(transform(address, target));
  };
}

test('both routes must request read-only screening and confirm the server honored it', async () => {
  assert.deepEqual(PUBLIC_RISK_URLS, [
    'https://api.fidesorigin.com/v1/public/risk-observation',
    'https://fidesorigin.com/api/v1/public/risk-observation',
  ]);
  const flags = [];
  await run({ request: sampleRequest((address, target) => {
    flags.push(target.searchParams.getAll('read_only'));
    return archiveSample({}, address);
  }) });
  assert.deepEqual(flags, Array.from({ length: 6 }, () => ['true']));
  for (const headers of [{}, { 'X-FidesOrigin-Read-Only': 'false' }, { 'X-FidesOrigin-Read-Only': 'true, false' }]) {
    await assert.rejects(run({ request: async url => {
      const address = new URL(url).searchParams.get('address');
      return address ? Response.json(archiveSample({}, address), { headers }) : Response.json(stats());
    } }), { code: 'public_read_only_unconfirmed' });
  }
});

test('observations use at most two concurrent addresses with both routes per address', async () => {
  const active = new Set();
  const seen = new Set();
  let peak = 0;
  let addresses = 0;
  const result = await run({ request: async url => {
    const target = new URL(url);
    const address = target.searchParams.get('address');
    if (!address) return Response.json(stats());
    active.add(url);
    seen.add(url);
    peak = Math.max(peak, active.size);
    addresses = Math.max(addresses, new Set([...active].map(item => new URL(item).searchParams.get('address'))).size);
    await new Promise(resolve => setImmediate(resolve));
    active.delete(url);
    return readOnlyResponse(archiveSample({}, address));
  } });
  assert.equal(peak, 4);
  assert.equal(addresses, 2);
  assert.equal(seen.size, 6);
  assert.equal(result.public.archive_samples, 6);
});

test('each successful observation needs a standalone no-store directive', async () => {
  const read = cacheControl => run({ request: async url => {
    const target = new URL(url);
    const address = target.searchParams.get('address');
    if (!address) return Response.json(stats());
    const reply = readOnlyResponse(archiveSample({}, address));
    if (target.host === 'fidesorigin.com') {
      if (cacheControl === null) reply.headers.delete('Cache-Control');
      else reply.headers.set('Cache-Control', cacheControl);
    }
    return reply;
  } });
  await read('private, NO-STORE, max-age=0');
  for (const value of [null, 'no-cache', 'x-no-store', 'no-store=1', 'no-store-later', 'private="x, no-store, y"']) {
    await assert.rejects(read(value), { code: 'public_observation_cacheable' });
  }
});

test('missing observation routes fail without falling back to a legacy lookup', async () => {
  const paths = [];
  await assert.rejects(run({ request: async url => {
    const target = new URL(url);
    if (!target.searchParams.has('address')) return Response.json(stats());
    paths.push(target.pathname);
    return new Response(null, { status: 404 });
  } }), { code: 'public_archive_unavailable' });
  assert.equal(paths.length, 4); // stop before the next batch
  assert.ok(paths.every(path => path.endsWith('/public/risk-observation')));
});

test('an archive response must bind its decision to the requested Sepolia screening address', async () => {
  const wrong = '0x' + '9'.repeat(40);
  for (const changes of [
    { address: wrong }, { chain: 'ethereum' }, { operation: 'transfer' },
    { asset: 'native' }, { transaction_authorized: true },
  ]) {
    await assert.rejects(run({ request: sampleRequest(address => archiveSample({}, address, changes)) }),
      { code: 'public_archive_decision' });
  }
  await assert.rejects(run({ request: sampleRequest(address => {
    const sample = archiveSample({}, address);
    sample.screening.decision_digest = '1'.repeat(64);
    return sample;
  }) }), { code: 'public_archive_decision' });
  await assert.rejects(run({ request: sampleRequest(address => ({ ...archiveSample({}, address), address: wrong })) }),
    { code: 'public_archive_decision' });
});

test('a valid decision checksum cannot hide a stale, inconsistent or degraded archive sample', async () => {
  for (const changes of [
    { data_version: '2'.repeat(64) }, { block_number: 12363115 }, { block_hash: ROOT }, { root: BLOCK_HASH },
    { evidence_at: '2026-12-18T13:55:43.095Z' }, { expires_at: '2026-12-19T15:55:30.854Z' },
    { quality: 'conflict' }, { degraded: true }, { list_status: 'unknown' }, { registry_flag: null },
    { covered_sources: ['hmt', 'ofac'] }, { policy_version: null },
  ]) {
    await assert.rejects(run({ request: sampleRequest(address => archiveSample({}, address, changes)) }),
      { code: 'public_archive_decision' }, JSON.stringify(changes));
  }
  await assert.rejects(run({ request: sampleRequest((address, target) =>
    archiveSample({}, address, target.host === 'api.fidesorigin.com' ? { policy_version: 'c'.repeat(64) } : {})) }),
  { code: 'public_policy_mismatch' });
});

function runScoredProbe(signals, decision, factors, level) {
  const archive = archiveProbes(signals);
  return run({
    projection: projection({ archive_samples: archive }),
    request: sampleRequest(address => address === archive[0].address ? {
      ...archiveSample({}, address, decision),
      risk_factors: factors, risk_score: Number(decision.risk_score), risk_level: level, record_scope: 'live',
    } : archiveSample({}, address)),
  });
}

test('an archive exclusion must be independently accounted for by an active blocked member', async () => {
  const member = { sources: ['ofac', 'openSanctions'], score: 100, review: false };
  const signals = { historical: false, excluded: true, member };
  const decision = { registry_flag: true, sources: member.sources, community_listed: false,
    list_status: 'match', reason_codes: [], action: 'block', risk_score: '100.0', triggered_rule_ids: [7] };
  const factors = [{ name: 'sanctioned_list', weight: 1, score: 100 }];
  const result = await runScoredProbe(signals, decision, factors, 'CRITICAL');
  await runScoredProbe({ ...signals, member: { ...member, score: 90 } }, decision, factors, 'CRITICAL');
  assert.doesNotMatch(JSON.stringify(result), /0x[0-9a-f]{40}/i);
  for (const bad of [{ registry_flag: false }, { sources: ['hmt'] }, { action: 'review' },
    { list_status: 'unknown' }, { reason_codes: ['source_review_required'] }]) {
    await assert.rejects(runScoredProbe(signals, { ...decision, ...bad }, factors, 'CRITICAL'));
  }
  await assert.rejects(runScoredProbe(signals, { ...decision, risk_score: '90.0' },
    [{ ...factors[0], score: 90 }], 'HIGH'));
  await assert.rejects(runScoredProbe({ ...signals, excluded: false }, decision, factors, 'CRITICAL'));
  await assert.rejects(runScoredProbe({ ...signals, member: null }, decision, factors, 'CRITICAL'));
  await assert.rejects(runScoredProbe(signals, { ...decision, triggered_rule_ids: [],
    reason_codes: ['registry_risk_signal'] }, [{ ...factors[0], name: 'registry_risk_signal' }], 'CRITICAL'));
  await runScoredProbe({ ...signals, member: { ...member, review: true, sources: ['openSanctions'] } },
    { ...decision, list_status: 'unknown', sources: ['openSanctions'], triggered_rule_ids: [],
      reason_codes: ['registry_risk_signal', 'source_review_required'] },
    [{ ...factors[0], name: 'registry_risk_signal' }], 'CRITICAL');
});

test('a historical hit can coexist with independent live evidence, never justify the score itself', async () => {
  for (const [signals, name, id] of [[{ scam: true }, 'scam_list', 8], [{ reports: 1 }, 'reported_address', 42]]) {
    const decision = { risk_score: '75.0', triggered_rule_ids: [id] };
    const factors = [{ name, weight: 1, score: 75 }];
    await runScoredProbe(signals, decision, factors, 'MEDIUM');
    await assert.rejects(runScoredProbe({}, decision, factors, 'MEDIUM'), { code: 'public_sample_factors' });
    await assert.rejects(runScoredProbe(signals, decision, factors, 'UNKNOWN'));
  }
});

test('public observations must include each independently triggered positive list and report factor', async () => {
  await assert.rejects(run({ projection: projection({ archive_samples: archiveProbes({ scam: true }) }) }),
    { code: 'public_sample_factors' });
  await assert.rejects(run({ projection: projection({ archive_samples: archiveProbes({ reports: 1 }) }) }),
    { code: 'public_sample_factors' });
  // Legitimate factors cannot hide a missing independent hit, even at the score cap.
  const signals = { historical: false, excluded: true, scam: true,
    member: { score: 90, sources: ['ofac'], review: false } };
  const decision = { registry_flag: true, sources: ['ofac'], community_listed: false,
    list_status: 'match', reason_codes: [], action: 'block', risk_score: '100.0', triggered_rule_ids: [7] };
  const factors = [{ name: 'sanctioned_list', weight: 1, score: 100 }];
  await assert.rejects(runScoredProbe(signals, decision, factors, 'CRITICAL'), { code: 'public_sample_factors' });
  await runScoredProbe(signals, { ...decision, triggered_rule_ids: [7, 8] },
    [...factors, { name: 'scam_list', weight: 1, score: 75 }], 'CRITICAL');
});

test('a report rule uses confirmed count, its configured minimum and a cap before weighting', async () => {
  const check = (reports, points, enabled = true) => {
    const archive = archiveProbes({ reports });
    const rules = projection().scoring_rules.filter(rule => rule.id !== 42);
    if (enabled) rules.push({ id: 42, name: 'reported_address', weight: 0.5, impact: 40, min_reports: 2 });
    return run({
      projection: projection({ archive_samples: archive, scoring_rules: rules }),
      request: sampleRequest(address => address === archive[0].address && points ? {
        ...archiveSample({}, address, { risk_score: String(points), triggered_rule_ids: [42] }),
        risk_factors: [{ name: 'reported_address', weight: 0.5, score: points }],
        risk_level: points >= 50 ? 'MEDIUM' : 'LOW', risk_score: points, record_scope: 'live',
      } : archiveSample({}, address)),
    });
  };
  await check(1, 0);
  await check(2, 40);
  await check(3, 50);
  await check(3, 0, false);
  for (const [reports, points] of [[1, 20], [2, 0], [2, 50], [3, 40], [3, 60]]) {
    await assert.rejects(check(reports, points), { code: 'public_sample_factors' });
  }
});

test('a verified dynamic hit can replace a zero-score control only with another two-route control', async () => {
  const reserve = [EXTRA, '0x' + '4'.repeat(40)];
  const dynamic = (address, factor = {}, id = 43) => ({
    ...archiveSample({}, address, { risk_score: '30.0', triggered_rule_ids: [id] }),
    record_scope: 'live', risk_score: 30, risk_level: 'LOW',
    risk_factors: [{ name: 'large_amount_transfer', weight: 1, score: 30, ...factor }],
  });
  const seen = [];
  function exercise(change, indices = [1, 2], retained = archiveProbes()) {
    seen.length = 0;
    return run({
      projection: projection({ archive_reserve_indices: indices, archive_samples: retained }),
      verifyArchive: async (_, positions) => ({
        address_count: ARCHIVE_COUNT, sha256: ARCHIVE_SHA256,
        samples: positions.map(index => index === 1 || index === 2 ? reserve[index - 1] :
          SAMPLES[projection().archive_sample_indices.indexOf(index)]),
      }),
      request: sampleRequest((address, target) => {
        seen.push(address);
        return change(address, target) ?? archiveSample({}, address);
      }),
    });
  }
  const hit = address => address === SAMPLES[0] ? dynamic(address) : null;
  const result = await exercise(hit);
  assert.equal(result.public.archive_samples, 6);
  assert.equal(result.public.unique_observations, 8);
  assert.equal(seen.includes(reserve[1]), false); // the retained sample was already checked
  assert.doesNotMatch(JSON.stringify(result), /0x[0-9a-f]{40}|reserve_indices|sample_indices|large_amount_transfer/i);
  await exercise(() => null, [1, 2], projection().archive_samples);
  assert.equal(seen.length, 6);
  await exercise(hit, [1, 2], projection().archive_samples);
  assert.equal(seen.filter(address => address === EXTRA).length, 2);
  assert.equal(seen.length, 8);
  await exercise(address => address === EXTRA ? dynamic(address) : hit(address));
  assert.equal(seen.filter(address => address === reserve[1]).length, 2);
  await assert.rejects(exercise(hit, [], projection().archive_samples), { code: 'archive_sample_selection' });
  await assert.rejects(exercise(address => dynamic(address)), { code: 'archive_sample_selection' });
  await assert.rejects(exercise((address, target) =>
    target.host === 'api.fidesorigin.com' ? hit(address) : null), { code: 'public_archive_scope' });
  for (const invalid of [
    address => dynamic(address, { weight: 0.5 }), address => dynamic(address, {}, 7),
    address => dynamic(address, { name: 'new_address', weight: 0.8 }, 44), // 30 exceeds 20 × 0.8
    address => ({
      ...archiveSample({}, address, { risk_score: '75.0', triggered_rule_ids: [8] }),
      record_scope: 'live', risk_score: 75, risk_level: 'MEDIUM',
      risk_factors: [{ name: 'scam_list', weight: 1, score: 75 }],
    }),
    address => ({ ...dynamic(address), risk_score: 75, risk_level: 'MEDIUM' }),
    address => ({ ...dynamic(address), tags: ['SCAM_SNIFFER'] }),
  ]) {
    await assert.rejects(exercise(address => address === SAMPLES[0] ? invalid(address) : null));
    assert.equal(seen.includes(reserve[1]), false);
  }
  await assert.rejects(exercise(address => address === EXTRA ?
    archiveSample({}, address, { policy_version: 'c'.repeat(64) }) : hit(address),
  [1, 2], projection().archive_samples), { code: 'public_policy_mismatch' });
  for (const invalid of [[0], [1, 1], [-1], [1, 2, 3, 4], [ARCHIVE_COUNT], ['1']]) {
    await assert.rejects(exercise(hit, invalid), { code: 'archive_sample_selection' });
  }
});

test('a dynamic factor may apply without a stored risk row and must use the active rule identity', async () => {
  const decision = { risk_score: '12.5', triggered_rule_ids: [44] };
  const factor = { name: 'new_address', weight: 0.8, score: 12.5 };
  const check = (changes = {}, ids = [44]) => runScoredProbe({},
    { ...decision, triggered_rule_ids: ids }, [{ ...factor, ...changes }], 'LOW');
  const result = await check();
  assert.doesNotMatch(JSON.stringify(result), /new_address|sanctioned_list|scam_list/);
  await assert.rejects(check({}, [42]), { code: 'public_sample_factors' });
  await assert.rejects(check({ weight: 1 }), { code: 'public_sample_factors' });
  await assert.rejects(check({ name: 'unknown_rule' }), { code: 'public_sample_factors' });
});

test('review candidates count towards the public totals and require explicit review on both gateways', async () => {
  const active = release({ review_count: 1, opensanctions_count: 145 });
  const candidate = '0x' + 'd'.repeat(40);
  const seen = [];
  const auditReview = (changes = {}, overrides = {}) => run({
    release: active,
    projection: projection({
      review_candidates: 1, review_samples: [probe(candidate, { candidate: true, historical: false })], ...overrides,
    }),
    request: async url => {
      const target = new URL(url);
      const address = target.searchParams.get('address');
      if (!address) return Response.json(stats(expectedStats(normalizeRelease(active))));
      if (address !== candidate) return readOnlyResponse(archiveSample({}, address));
      seen.push([target.host, target.searchParams.getAll('read_only')]);
      const sample = archiveSample({}, address, {
        community_listed: false, known_address: false, list_status: 'unknown', reason_codes: ['source_review_required'],
        ...changes,
      });
      return readOnlyResponse({ ...sample, record_scope: 'live' });
    },
  });
  const result = await auditReview();
  assert.equal(result.totals.risk_addresses_total, 145);
  assert.equal(result.database.review_rows, 0);
  assert.equal(result.public.review_samples, 2);
  assert.deepEqual(seen.sort(), [['api.fidesorigin.com', ['true']], ['fidesorigin.com', ['true']]]);
  assert.doesNotMatch(JSON.stringify(result), /0x[0-9a-f]{40}/i);
  for (const changes of [
    { list_status: 'no_match' }, { reason_codes: ['risk_signals'] }, { action: 'block' },
  ]) {
    await assert.rejects(auditReview(changes), { code: 'public_review_status' });
  }
  await assert.rejects(auditReview({ data_version: 'f'.repeat(64) }), { code: 'public_sample_evidence' });
  for (const signals of [{ scam: true }, { reports: 1 }]) {
    await assert.rejects(auditReview({}, {
      review_samples: [probe(candidate, { candidate: true, historical: false, ...signals })],
    }), { code: 'public_sample_factors' });
  }
  await assert.rejects(auditReview({}, { review_samples: [] }), { code: 'review_sample_count' });
  await assert.rejects(auditReview({}, { review_candidates: 0 }), { code: 'review_manifest_scope' });
  await assert.rejects(auditReview({}, { opensanctions_members: 143 }), { code: 'review_source_count' });
});

function checkReviewPair(decisionFor, extraRules = [], rules = projection().scoring_rules) {
  const candidate = '0x' + 'd'.repeat(40);
  const active = release({ review_count: 1, opensanctions_count: 145 });
  return run({
    release: active,
    projection: projection({
      review_candidates: 1, review_samples: [probe(candidate, { candidate: true, historical: false })],
      scoring_rules: [...rules, ...extraRules],
    }),
    request: async url => {
      const target = new URL(url);
      const address = target.searchParams.get('address');
      if (!address) return Response.json(stats(expectedStats(normalizeRelease(active))));
      if (address !== candidate) return readOnlyResponse(archiveSample({}, address));
      const { factors, ids, score, level, changes } = decisionFor(target.host);
      const high = score >= 80;
      const sample = archiveSample({}, address, {
        community_listed: false, known_address: false, list_status: 'unknown', action: high ? 'block' : 'review',
        risk_score: String(score), triggered_rule_ids: ids, ...changes,
        reason_codes: ['source_review_required', ...(high ? ['high_risk_score'] : [])],
      });
      return readOnlyResponse({ ...sample, known_address: false, record_scope: 'live',
        risk_score: score, risk_level: level, risk_factors: factors });
    },
  });
}

test('both routes must agree on the review decision and factors for each candidate', async () => {
  const clear = { score: 0, level: 'UNKNOWN', factors: [], ids: [] };
  const transfer = { name: 'large_amount_transfer', weight: 1, score: 90 };
  const high = { score: 90, level: 'HIGH', factors: [transfer], ids: [43] };
  const compare = (api, web) => checkReviewPair(host => host === 'api.fidesorigin.com' ? api : web);
  await assert.rejects(compare(high, clear), { code: 'public_sample_disagreement' });
  const capped = { score: 100, level: 'CRITICAL', ids: [43, 44], factors: [
    transfer, { name: 'new_address', weight: 0.8, score: 12 },
  ] };
  await assert.rejects(compare(capped, { ...capped, factors: [transfer, { ...capped.factors[1], score: 13 }] }),
    { code: 'public_sample_disagreement' });
  // Timestamps, decision IDs, descriptions and the order of equal evidence can differ.
  await compare(capped, { ...capped, ids: [44, 43], changes: {
    decision_id: '06723317-2174-494e-8930-0ae134d31149', read_at: '2026-12-19T09:59:59.800Z',
  }, factors: [capped.factors[1], { ...transfer, description: 'localized' }] });
});

test('matching public transfer scores must reach the minimum for the configured threshold in wei', async () => {
  const evaluate = (score, minimum) => checkReviewPair(() => ({
    score, level: 'LOW', ids: [43], factors: [{ name: 'large_amount_transfer', weight: 0.15, score }],
  }), [], projection().scoring_rules.map(rule =>
    rule.id === 43 ? { ...rule, weight: 0.15, transfer_min: minimum } : rule));
  await assert.rejects(evaluate(1, 4.5), { code: 'public_sample_factors' });
  await assert.rejects(evaluate(4.5, null), { code: 'public_sample_factors' });
  await evaluate(4.5, 4.5);
  await evaluate(3, 3);
  await assert.rejects(evaluate(2.99, 3), { code: 'public_sample_factors' });
});

test('dynamic rule bounds apply to review candidates and mixed archive hits without banning extensions', async () => {
  const frequency = { id: 45, name: 'high_frequency_transactions', weight: 0.75, impact: 40 };
  const custom = { id: 46, name: 'custom_check', weight: 0.5, impact: 15 };
  const age = projection().scoring_rules.find(rule => rule.name === 'new_address');
  const evaluate = (rule, score) => checkReviewPair(() => ({
    score, level: score >= 50 ? 'MEDIUM' : 'LOW', ids: [rule.id],
    factors: [{ name: rule.name, weight: rule.weight, score }],
  }), [frequency, custom]);
  await assert.rejects(evaluate(age, 75), { code: 'public_sample_factors' });
  await assert.rejects(evaluate(frequency, 25), { code: 'public_sample_factors' });
  await assert.rejects(runScoredProbe({}, { risk_score: '75', triggered_rule_ids: [age.id] },
    [{ name: age.name, weight: age.weight, score: 75 }], 'MEDIUM'), { code: 'public_sample_factors' });
  await evaluate(age, 16);
  await evaluate(frequency, 31);
  await evaluate(custom, 7.5);
});

test('an archived candidate requires both signals and is checked once on each route', async () => {
  const candidate = EXTRA;
  const active = release({ review_count: 1, opensanctions_count: 145 });
  let calls = 0;
  const overlap = risk => ({ candidate: true, reports: risk ? 1 : 0 });
  const check = (reasons, risk, ids = [42, 43]) => run({
    release: active,
    projection: projection({
      review_candidates: 1, review_samples: [probe(candidate, overlap(risk))], archive_samples: archiveProbes(overlap(risk)),
    }),
    request: async url => {
      const address = new URL(url).searchParams.get('address');
      if (!address) return Response.json(stats(expectedStats(normalizeRelease(active))));
      if (address !== candidate) return readOnlyResponse(archiveSample({}, address));
      calls++;
      const sample = archiveSample({}, candidate, {
        list_status: 'unknown', reason_codes: reasons,
        ...(risk && { action: 'block', risk_score: '100.0', triggered_rule_ids: ids }),
      });
      return readOnlyResponse(risk ? {
        ...sample, risk_score: 100, risk_level: 'CRITICAL', record_scope: 'live', risk_factors: risk,
      } : sample);
    },
  });
  await check(['source_review_required', 'scam_sniffer_historical']);
  assert.equal(calls, 2);
  await assert.rejects(check(['source_review_required']), { code: 'public_archive_membership' });
  await assert.rejects(check(['scam_sniffer_historical']), { code: 'public_review_status' });
  const reasons = ['source_review_required', 'scam_sniffer_historical', 'high_risk_score'];
  const factors = [{ name: 'reported_address', score: 75, weight: 1 },
    { name: 'large_amount_transfer', score: 30, weight: 1 }];
  await check(reasons, factors);
  await assert.rejects(check(reasons, []), { code: 'public_sample_factors' });
  await assert.rejects(check(reasons, factors.slice(0, 1)), { code: 'public_sample_factors' });
  for (const ids of [[42], [42, 42], ['42', 43], [42, 43, 44], [42, 44]]) {
    await assert.rejects(check(reasons, factors, ids), { code: 'public_sample_factors' });
  }
  for (const name of ['sanctioned_list', 'registry_risk_signal', 'database_risk_signal', 'scam_list']) {
    await assert.rejects(check(reasons, [{ name, score: 100, weight: 1 }], [42]),
      { code: 'public_sample_factors' });
  }
  await assert.rejects(check(reasons, [factors[0], factors[0]]), { code: 'public_sample_factors' });
  await assert.rejects(check(reasons, [{ ...factors[0], weight: 0.5 }, factors[1]]),
    { code: 'public_sample_factors' });
});

test('rolling deployments are retried only while the additive scope is absent', async () => {
  const calls = new Map();
  const result = await run({
    request: async url => {
      const target = new URL(url);
      if (!target.pathname.endsWith('/public/risk-observation')) return Response.json(stats());
      assert.equal(target.searchParams.get('operation'), 'screen');
      assert.equal(target.searchParams.get('chain'), 'sepolia');
      const count = (calls.get(target.toString()) ?? 0) + 1;
      calls.set(target.toString(), count);
      const sample = archiveSample({}, target.searchParams.get('address'));
      return readOnlyResponse(count === 1 ? { ...sample, record_scope: undefined } : sample);
    },
  });
  assert.equal(result.public.archive_samples, 6);
  assert.equal(calls.size, 6);
  assert.deepEqual([...calls.values()], [2, 2, 2, 2, 2, 2]);

  await assert.rejects(run({
    stats: {
      default: stats(),
      [PUBLIC_STATS_URLS[0]]: stats(),
      [PUBLIC_STATS_URLS[1]]: stats(),
      archiveSample: { ...archiveSample(), record_scope: undefined },
    },
  }), { code: 'public_archive_scope' });
});

for (const endpoint of ['stats', 'risk-observation']) {
  test(`a cold ${endpoint} gateway can finish its own retry before the audit cancels it`, async t => {
    // Simulate the 35s upstream attempt, 1s backoff, 15s retry and 1s of transit.
    t.mock.method(AbortSignal, 'timeout', ms => ms <= 52_000
      ? AbortSignal.abort(new DOMException('Gateway still retrying', 'TimeoutError'))
      : new AbortController().signal);
    const respond = request({ default: stats() });
    let calls = 0;
    const result = await run({
      request: async (url, { signal }) => {
        if (new URL(url).pathname.endsWith('/public/' + endpoint)) {
          calls++;
          signal.throwIfAborted();
        }
        return respond(url);
      },
    });
    assert.equal(result.public.archive_samples, 6);
    assert.equal(calls, endpoint === 'stats' ? 2 : 6);
  });
}

test('a slow outage exhausts the shared budget before the 15-minute workflow limit', async t => {
  const budget = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => ms > 60_000 && ms < 15 * 60_000
    ? budget.signal : new AbortController().signal);
  let observations = 0;
  await assert.rejects(run({
    request: async (url, { signal }) => {
      if (PUBLIC_STATS_URLS.includes(url)) return Response.json(stats());
      if (++observations === 4) budget.abort();
      signal.throwIfAborted();
      return new Response(null, { status: 503 });
    },
  }), { code: 'public_archive_unavailable' });
  assert.equal(observations, 4); // Two addresses, both routes, no retry past the deadline.
});

test('rate limits and transient gateway failures are retried without hiding bad data', async () => {
  let calls = 0;
  const attempted = new Set();
  const result = await run({
    request: async url => {
      const target = new URL(url);
      if (!target.pathname.endsWith('/public/risk-observation')) return Response.json(stats());
      calls += 1;
      if (!attempted.has(url)) {
        attempted.add(url);
        return new Response(null, { status: calls % 2 === 0 ? 429 : 503 });
      }
      return readOnlyResponse(archiveSample({}, target.searchParams.get('address')));
    },
  });
  assert.equal(result.public.archive_samples, 6);
  assert.equal(calls, 12);

  await assert.rejects(run({
    request: async url => {
      const target = new URL(url);
      if (!target.pathname.endsWith('/public/risk-observation')) return Response.json(stats());
      return new Response(null, { status: 429 });
    },
  }), { code: 'public_archive_unavailable' });
});

test('chain block, root and evidence window are independently verified', async () => {
  await assert.rejects(run({ root: '0x' + '3'.repeat(64) }), { code: 'chain_root' });
  await assert.rejects(run({ blockHash: '0x' + '4'.repeat(64) }), { code: 'chain_block' });
  await assert.rejects(run({ now: Date.parse('2026-12-19T16:00:00Z') }),
    { code: 'release_outside_window' });
});

test('the pinned upstream archive is checked without exposing its members', async () => {
  const { fingerprintArchive, verifySourceArchive } = require('../scripts/audit-screening-integrity');
  const members = ['0x' + '1'.repeat(40), '0x' + '2'.repeat(40)];
  const expected = createHash('sha256').update([...members].sort().join('\n')).digest('hex');
  assert.deepEqual(fingerprintArchive([...members].reverse()), {
    address_count: 2, sha256: expected, samples: members,
  });
  for (const invalid of [[], ['0x' + '0'.repeat(40)], [members[0], members[0]], ['invalid']]) {
    assert.throws(() => fingerprintArchive(invalid), { code: 'archive_source_invalid' });
  }
  await assert.rejects(verifySourceArchive(async () => Response.json(members)),
    { code: 'archive_source_mismatch' });
  await assert.rejects(verifySourceArchive(async url => {
    if (url === ARCHIVE_SOURCE_URL) throw Error('timeout');
    return Response.json(members);
  }), { code: 'archive_source_mismatch' });
  await assert.rejects(verifySourceArchive(async () => { throw Error('offline'); }),
    { code: 'archive_source_unavailable' });
  await assert.rejects(run({ verifyArchive: async () => ({
    address_count: ARCHIVE_COUNT, sha256: 'b'.repeat(64), samples: members,
  }) }), { code: 'archive_source_mismatch' });
  assert.match(ARCHIVE_SOURCE_URL, /^https:\/\/raw\.githubusercontent\.com\/scamsniffer\//);
  assert.match(ARCHIVE_CONTENTS_URL, /^https:\/\/api\.github\.com\/repos\/scamsniffer\//);
});

test('the one-time production deletion command and workflow are retired', () => {
  for (const file of [
    '../../.github/workflows/remove-unmatched-risk-rows.yml',
    '../scripts/remove-unmatched-risk-rows.js',
    'remove-unmatched-risk-rows.test.js',
  ]) assert.equal(existsSync(resolve(__dirname, file)), false, file);
});

test('only a scheduled first audit emits a minimal receipt bound to both verified chain commitments', async () => {
  const result = await run();
  const repo = 'FintechGuy71/FidesOrigin';
  const env = {
    GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '43',
    GITHUB_SHA: 'b'.repeat(40), GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: repo + '/.github/workflows/screening-integrity-audit.yml@refs/heads/main',
  };
  const source = release();
  const fp = createHash('sha256').update(JSON.stringify([
    source.version, source.block_number, BLOCK_HASH, ROOT,
    Date.parse(source.evidence_at), Date.parse(source.expires_at),
  ])).digest('hex');
  assert.deepEqual(integrityReceipt(result, env), {
    schema: 'screening-integrity-receipt.v1', runId: '43', sha: env.GITHUB_SHA,
    checkedAt: new Date(NOW).toISOString(), version: source.version,
    block: source.block_number, releaseFingerprint: fp,
  });
  assert.equal(integrityReceipt(result, { ...env, GITHUB_EVENT_NAME: 'push' }), null);
  for (const patch of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_REPOSITORY: 'other/repo' },
    { GITHUB_REF: 'refs/heads/other' }, { GITHUB_WORKFLOW_REF: 'other' },
    { GITHUB_RUN_ID: 'bad' }, { GITHUB_SHA: 'bad' }]) {
    assert.throws(() => integrityReceipt(result, { ...env, ...patch }));
  }
});

test('the workflow keeps read-only permissions and uploads only the successful scheduled receipt', () => {
  const workflow = readFileSync(require.resolve('../../.github/workflows/screening-integrity-audit.yml'), 'utf8');
  assert.match(workflow, /^on:\s+push:\s+branches:\s+- main\s+schedule:\s+- cron: '47 7 \* \* \*'/m);
  assert.match(workflow, /^permissions:\s+contents: read$/m);
  assert.match(workflow, /github\.event_name == 'push'/);
  assert.match(workflow, /github\.event_name == 'schedule' && github\.run_attempt == '1'/);
  assert.match(workflow, /BACKEND_DATABASE_URL: \$\{\{ secrets\.BACKEND_DATABASE_URL \}\}/);
  assert.doesNotMatch(workflow, /workflow_dispatch|PRIVATE_KEY|SYNC_PRIVATE|github\.token|contents: write|actions: write/);
  assert.equal(workflow.match(/uses: actions\/upload-artifact@/g)?.length, 1);
  assert.match(workflow, /if: success\(\) && github\.event_name == 'schedule' && github\.run_attempt == '1'\s+uses: actions\/upload-artifact@[a-f0-9]{40}/);
  assert.match(workflow, /name: screening-integrity-\$\{\{ github\.run_id \}\}-1\s+path: data-sync\/screening-integrity\.json\s+retention-days: 35\s+if-no-files-found: error/);
  assert.match(workflow, /\/scripts\/screening-observations\.cjs/);
  assert.match(workflow, /\/scripts\/verify-screening-release\.cjs/);
  assert.match(workflow, /node --test test\/screening-integrity-audit\.test\.js/);
  assert.match(workflow, /node scripts\/audit-screening-integrity\.js/);
  assert.match(workflow, /\/data-sync\/src\/riskVisibility\.js/);
  assert.match(workflow, /\/data-sync\/src\/dailyRelease\.js/);
  assert.match(workflow, /\/apps\/api\/lib\/decision\.js/);
  assert.match(workflow, /\/apps\/api\/lib\/record-scope\.js/);
});

test('a failed historical observation identifies a safe check category without echoing the address', async () => {
  for (const [patch, detail] of [
    [{ degraded: true }, 'quality'], [{ block_number: 1 }, 'release'],
    [{ read_at: '2026-12-19T10:30:00Z' }, 'window'],
  ]) {
    await assert.rejects(run({ request: sampleRequest(address => archiveSample({}, address, patch)) }),
      { code: 'public_archive_decision', detail });
  }
});
