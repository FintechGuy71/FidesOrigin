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

function release(overrides = {}) {
  return {
    version: 'a'.repeat(64), chain: 'sepolia', status: 'active',
    activated_at: '2026-12-18T13:56:11Z', block_number: 12363114, block_hash: BLOCK_HASH,
    format_id: 'fidesorigin.daily.v1', chain_id: 11155111, complete: true,
    evidence_at: '2026-12-18T13:55:43.094Z', expires_at: '2026-12-19T15:55:30.855Z',
    root: ROOT, member_count: 144, review_count: 0, pending_count: 0, high_count: 144,
    ofac_count: 127, uksl_count: 6, opensanctions_count: 144,
    source_key_count: 3, source_has_scam_sniffer: false, active_scam_members: 0,
    archive_scope: 'historical_only', archive_count: ARCHIVE_COUNT, archive_sha256: ARCHIVE_SHA256,
    archive_member_count: ARCHIVE_COUNT, archive_healthy: true,
    archive_checked_at: '2026-12-18T13:55:40.849Z',
    ...overrides,
  };
}

function projection(overrides = {}) {
  return {
    active_scam_sniffer_rows: 0,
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

function client(releaseRow = release(), projectionRow = projection(), unmatchedRows = 0) {
  const queries = [];
  return {
    queries,
    async connect() { queries.push('CONNECT'); },
    async query(sql) {
      queries.push(sql);
      if (sql === RELEASE_SQL) return { rows: [releaseRow] };
      if (sql === PROJECTION_SQL) return { rows: [projectionRow] };
      if (sql === UNMATCHED_COUNT_SQL) return { rows: [{ unmatched_rows: unmatchedRows }] };
      return { rows: [] };
    },
    async end() { queries.push('END'); },
  };
}

function request(rows) {
  return async url => {
    const target = new URL(url);
    if (target.pathname.endsWith('/public/risk-check')) {
      target.search = '';
      return Response.json(rows.risk?.[target.toString()] ?? rows.archiveSample ?? archiveSample());
    }
    return Response.json(rows[url] ?? rows.default);
  };
}

function archiveSample(overrides = {}) {
  return {
    record_scope: 'historical_only', risk_score: 0, risk_level: 'UNKNOWN',
    screening: {
      community_scope: 'historical_only', community_listed: true,
      reason_codes: ['scam_sniffer_historical'],
    },
    ...overrides,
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
    client: client(options.release, options.projection, options.unmatchedRows),
    request: request(rows),
    readPairOperation: readers.readPair,
    read: readers.read,
    now: options.now ?? NOW,
    publicUrls: options.publicUrls,
    publicRetryAttempts: options.publicRetryAttempts ?? 2,
    publicRetryDelay: 0,
    request: options.request ?? request(rows),
    verifyArchive: options.verifyArchive ?? (async () => ({
      address_count: ARCHIVE_COUNT, sha256: ARCHIVE_SHA256,
      samples: ['0x' + '1'.repeat(40), '0x' + '2'.repeat(40)],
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
      samples: ['0x' + '1'.repeat(40), '0x' + '2'.repeat(40)],
    }),
  });
  assert.equal(result.schema, 'screening-integrity-audit.v1');
  assert.equal(result.totals.risk_addresses_total, 144);
  assert.equal(result.archive.address_count, ARCHIVE_COUNT);
  assert.equal(result.archive.source_verified, true);
  assert.equal(result.database.legacy_75_archived_rows, ARCHIVE_COUNT);
  assert.equal(result.public.routes, 2);
  assert.equal(result.public.archive_samples, 4);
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
});

test('legacy unmatched query rows fail the production audit', async () => {
  await assert.rejects(run({ unmatchedRows: 1 }), { code: 'unmatched_risk_rows' });
  assert.equal((await run({ unmatchedRows: 0 })).database.unmatched_rows, 0);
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

test('a legacy release can identify the pinned archive only through the independent source read', async () => {
  const legacy = release({
    archive_scope: null, archive_count: null, archive_sha256: null,
  });
  const result = await run({ release: legacy });
  assert.equal(result.archive.source_verified, true);
  await assert.rejects(run({
    release: release({ archive_scope: null, archive_count: null, archive_sha256: null,
      archive_member_count: ARCHIVE_COUNT - 1 }),
  }), { code: 'archive_count' });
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

test('rolling deployments are retried only while the additive scope is absent', async () => {
  const calls = new Map();
  const result = await run({
    request: async url => {
      const target = new URL(url);
      if (!target.pathname.endsWith('/public/risk-check')) return Response.json(stats());
      const count = (calls.get(target.toString()) ?? 0) + 1;
      calls.set(target.toString(), count);
      return Response.json(count === 1 ? { ...archiveSample(), record_scope: undefined } : archiveSample());
    },
  });
  assert.equal(result.public.archive_samples, 4);
  assert.equal(calls.size, 4);
  assert.deepEqual([...calls.values()], [2, 2, 2, 2]);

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
      if (calls <= 4) return new Response(null, { status: calls % 2 === 0 ? 429 : 503 });
      return Response.json(archiveSample());
    },
  });
  assert.equal(result.public.archive_samples, 4);
  assert.equal(calls, 8);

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
});
