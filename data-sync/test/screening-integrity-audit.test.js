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

function projection(overrides = {}) {
  return {
    active_scam_sniffer_rows: 0,
    archive_sample_indices: [0, 1264, ARCHIVE_COUNT - 1],
    live_projection_rows: 144, historical_projection_rows: ARCHIVE_COUNT, exposed_unmatched_rows: 0,
    legacy_75_exposed_rows: 0,
    legacy_75_archived_rows: ARCHIVE_COUNT,
    member_rows: 144,
    review_rows: 0,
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

function request(rows) {
  return async url => {
    const target = new URL(url);
    if (target.pathname.endsWith('/public/risk-check')) {
      const address = target.searchParams.get('address');
      target.search = '';
      const reply = rows.risk?.[target.toString()] ?? rows.archiveSample;
      return Response.json(typeof reply === 'function' ? reply(address) : reply ?? archiveSample({}, address));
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
  for (const review_rows of [0, 1]) {
    const result = await run({ release: active, projection: projection({ review_rows }), stats: rows });
    assert.equal(result.database.review_rows, review_rows);
    assert.equal(result.database.review_candidates, 1);
    assert.equal(result.totals.review_required_addresses, 16);
    assert.equal(result.totals.risk_addresses_total, 145);
  }
  await assert.rejects(run({ release: active, projection: projection({ review_rows: 2 }), stats: rows }),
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
    projection: projection({ archive_sample_indices: indices }),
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

test('rolling deployments are retried only while the additive scope is absent', async () => {
  const calls = new Map();
  const result = await run({
    request: async url => {
      const target = new URL(url);
      if (!target.pathname.endsWith('/public/risk-check')) return Response.json(stats());
      assert.equal(target.searchParams.get('operation'), 'screen');
      assert.equal(target.searchParams.get('chain'), 'sepolia');
      const count = (calls.get(target.toString()) ?? 0) + 1;
      calls.set(target.toString(), count);
      const sample = archiveSample({}, target.searchParams.get('address'));
      return Response.json(count === 1 ? { ...sample, record_scope: undefined } : sample);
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

test('rate limits and transient gateway failures are retried without hiding bad data', async () => {
  let calls = 0;
  const result = await run({
    request: async url => {
      const target = new URL(url);
      if (!target.pathname.endsWith('/public/risk-check')) return Response.json(stats());
      calls += 1;
      if (calls <= 6) return new Response(null, { status: calls % 2 === 0 ? 429 : 503 });
      return Response.json(archiveSample({}, target.searchParams.get('address')));
    },
  });
  assert.equal(result.public.archive_samples, 6);
  assert.equal(calls, 12);

  await assert.rejects(run({
    request: async url => {
      const target = new URL(url);
      if (!target.pathname.endsWith('/public/risk-check')) return Response.json(stats());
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

test('the workflow is read-only, aggregate-only and has no manual or artifact path', () => {
  const workflow = readFileSync(require.resolve('../../.github/workflows/screening-integrity-audit.yml'), 'utf8');
  assert.match(workflow, /^on:\s+push:\s+branches:\s+- main\s+schedule:\s+- cron: '47 7 \* \* \*'/m);
  assert.match(workflow, /^permissions:\s+contents: read$/m);
  assert.match(workflow, /github\.event_name == 'push'/);
  assert.match(workflow, /github\.event_name == 'schedule' && github\.run_attempt == '1'/);
  assert.match(workflow, /BACKEND_DATABASE_URL: \$\{\{ secrets\.BACKEND_DATABASE_URL \}\}/);
  assert.doesNotMatch(workflow, /workflow_dispatch|upload-artifact|PRIVATE_KEY|SYNC_PRIVATE|github\.token|contents: write|actions: write/);
  assert.match(workflow, /node --test test\/screening-integrity-audit\.test\.js/);
  assert.match(workflow, /node scripts\/audit-screening-integrity\.js/);
  assert.match(workflow, /\/data-sync\/src\/riskVisibility\.js/);
  assert.match(workflow, /\/data-sync\/src\/dailyRelease\.js/);
  assert.match(workflow, /\/apps\/api\/lib\/decision\.js/);
  assert.match(workflow, /\/apps\/api\/lib\/record-scope\.js/);
});
