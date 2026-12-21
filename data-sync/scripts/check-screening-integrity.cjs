'use strict';

// Synthetic data only. All relations live in a transaction-local temporary
// schema on the disposable PostgreSQL service used for compatibility checks.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { digest } = require('../src/dailyRelease');
const {
  RELEASE_SQL, PROJECTION_SQL, normalizeProjection, normalizeRelease, validateProjection,
} = require('./audit-screening-integrity');

const address = n => '0x' + n.toString(16).padStart(40, '0');
const stamp = '2026-12-20T09:15:00.000Z';

function exampleRelease() {
  const source = (authority, rows) => ({
    healthy: true, authority, count: rows.length, digest: digest(rows.sort()), observed_at: stamp,
  });
  const first = address(10), second = address(11), review = address(12);
  const archive = [first, address(14), address(13)];
  const sha256 = createHash('sha256').update(archive.sort().join('\n')).digest('hex');
  return {
    schema: 'fidesorigin.daily.v1', chain: 'sepolia', chain_id: 11155111,
    evidence_at: stamp, expires_at: '2026-12-21T11:15:00Z',
    root: '0x' + '2'.repeat(64), complete: true, removed: [], pending_removals: [],
    members: {
      [first]: { score: 100, review: false, sources: ['ofac', 'hmt'] },
      [second]: { score: 90, review: true, sources: ['openSanctions'] },
    },
    review_candidates: [review],
    sources: {
      ofac: source('official', [first]), hmt: source('official', [first]),
      openSanctions: source('aggregator', [review, second]),
    },
    risk_only: [address(13), address(14)],
    community: {
      scope: 'historical_only', healthy: true, observed_at: stamp, excluded: [first],
      archive: { address_count: archive.length, updated_at: '2024-02-28T16:32:49Z', sha256 },
    },
  };
}

async function checkManifest(client) {
  const one = async sql => (await client.query(sql)).rows[0];
  const release = async m => {
    await client.query('UPDATE daily_sync_releases SET manifest = $1, version = $2', [m, digest(m)]);
    return normalizeRelease(await one(RELEASE_SQL));
  };
  const projection = async () => normalizeProjection(await one(PROJECTION_SQL));
  const active = await release(exampleRelease());
  assert.equal(active.archive_members_sha256, active.archive_sha256);
  assert.equal(active.official_count, 1);
  assert.equal(active.review_count, 1);
  assert.equal(active.opensanctions_count, 2);
  assert.equal(active.source_memberships_valid, true);
  assert.equal(active.manifest_scope_valid, true);

  for (const mutate of [
    m => { m.review_candidates = [address(12), address(12)]; },
    m => { m.review_candidates = [address(0)]; },
    m => { m.review_candidates = [null]; },
    m => { m.review_candidates = ['unverified']; },
    m => { m.review_candidates = [address(10)]; },
    m => { m.removed = [address(12)]; },
    m => { m.pending_removals = [address(12)]; },
    m => { m.members[address(11)].sources = ['unknown']; },
    m => { m.members[address(11)].review = null; },
    m => { m.chain = 'ethereum'; },
  ]) {
    const m = exampleRelease();
    mutate(m);
    assert.equal((await release(m)).manifest_scope_valid, false, String(mutate));
  }
  for (const mutate of [
    m => { m.review_candidates = [address(15)]; },
    m => { m.sources.openSanctions.count = 1; },
    m => { m.sources.hmt.authority = 'aggregator'; },
    m => { m.sources.ofac.digest = null; },
    m => { m.sources.ofac.healthy = false; },
    m => { m.sources.hmt.observed_at = null; },
    m => { m.sources.hmt.observed_at = '2026-12-20T09:15:01.000Z'; },
    m => { m.sources.openSanctions.observed_at = '2026-12-20T09:14:59.000Z'; },
  ]) {
    const m = exampleRelease();
    mutate(m);
    assert.equal((await release(m)).source_memberships_valid, false, String(mutate));
  }

  await release(exampleRelease());
  const insert = (key, score) => client.query(
    "INSERT INTO address_risks (chain, address, risk_score) VALUES ('sepolia', $1, $2)", [key, score]
  );
  await insert(address(10), 100);
  await insert(address(11), 90);
  const before = await projection();
  assert.equal(before.review_rows, 0);
  validateProjection(active, before);
  assert.equal((await one('SELECT count(*)::int AS n FROM address_risks')).n, 2);
  await insert(address(12), 32);
  const withIndependentCandidate = await projection();
  validateProjection(active, withIndependentCandidate);
  assert.equal(withIndependentCandidate.review_rows, 1);
  // A case variant must not compensate for a missing formal member.
  await client.query("UPDATE address_risks SET address = $1, risk_score = 100 WHERE address = $2",
    [address(10).toUpperCase(), address(11)]);
  await assert.rejects(async () => validateProjection(active, await projection()));
}

async function exercise(client) {
  await client.query('BEGIN');
  try {
    await client.query('SET LOCAL search_path = pg_temp, pg_catalog');
    await client.query(`CREATE TEMP TABLE address_risks (
      chain text, address text, risk_score numeric(5,2), risk_level text, status text, report_count integer,
      first_seen_at timestamptz, created_at timestamptz, tags json, risk_factors json, UNIQUE (chain, address))`);
    await client.query(`CREATE TEMP TABLE daily_sync_releases (version text, chain text,
      status text, manifest jsonb, activated_at timestamptz, block_number bigint, block_hash text)`);
    await client.query(`INSERT INTO daily_sync_releases (chain, status, activated_at, block_number, block_hash)
      VALUES ('sepolia', 'active', $1, 100, $2)`, [stamp, '0x' + '1'.repeat(64)]);
    await checkManifest(client);
  } finally {
    await client.query('ROLLBACK');
  }
}

module.exports = { exercise };
if (require.main === module) {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.host, '127.0.0.1:5432');
  assert.equal(url.pathname, '/sync_test');
  assert.equal(url.search, '');
  const { Client } = require('pg');
  const client = new Client({ connectionString: url.href });
  client.connect().then(() => exercise(client)).then(() => console.log('Verified screening integrity on PostgreSQL.'))
    .finally(() => client.end());
}
