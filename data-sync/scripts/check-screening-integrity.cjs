'use strict';

// Synthetic data only. All relations live in a transaction-local temporary
// schema on the disposable PostgreSQL service used for compatibility checks.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { digest } = require('../src/dailyRelease');
const { UNMATCHED_COUNT_SQL, VISIBILITY_CTE } = require('../src/riskVisibility');
const visibility = require('../test/fixtures/risk-visibility.json');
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

  // The full archive's endpoints and middle now have independent signals.
  // A current candidate is still in risk_only. Formal members are excluded.
  await client.query('SAVEPOINT overlapping_archive');
  const overlap = exampleRelease();
  const accounts = Array.from({ length: 11 }, (_, i) => address(i + 10));
  overlap.community.excluded = accounts.slice(0, 2);
  overlap.risk_only = accounts.slice(2);
  overlap.community.archive.address_count = accounts.length;
  overlap.community.archive.sha256 = createHash('sha256').update(accounts.join('\n')).digest('hex');
  const composite = await release(overlap);
  assert.equal(composite.archive_members_sha256, overlap.community.archive.sha256);
  assert.equal(composite.manifest_scope_valid, true);
  assert.equal(composite.source_memberships_valid, true);
  await client.query(`INSERT INTO address_risks (chain,address,risk_score,risk_level,status,tags,report_count)
    VALUES ('sepolia',$1,75,'MEDIUM','CONFIRMED','["scam"]',0),
           ('sepolia',$2,0,'UNKNOWN','CONFIRMED','[]',0),
           ('sepolia',$3,75,'MEDIUM','CONFIRMED','["SCAM_SNIFFER"]',1),
           ('sepolia',$4,80,'HIGH','CONFIRMED','["fraud"]',0)`,
  [address(13), address(14), address(18), address(20)]);
  await client.query("INSERT INTO address_reports VALUES ($1,'sepolia')", [address(15)]);
  await client.query(`INSERT INTO risk_events VALUES ($1,'{}'), ($2,'{"chain":"ethereum"}')`,
    [address(16), address(17)]);
  const mixed = await one(PROJECTION_SQL);
  assert.deepEqual(mixed.archive_sample_indices, [4, 7, 9]);
  await client.query('ROLLBACK TO SAVEPOINT overlapping_archive');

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
  await client.query("UPDATE address_risks SET tags = 'null', risk_factors = 'null' WHERE address = $1", [address(11)]);
  const before = await projection();
  assert.equal(before.review_rows, 0);
  validateProjection(active, before);
  assert.equal((await one('SELECT count(*)::int AS n FROM address_risks')).n, 2);
  await insert(address(12), 32);
  const withIndependentCandidate = await projection();
  validateProjection(active, withIndependentCandidate);
  assert.equal(withIndependentCandidate.review_rows, 1);
  await client.query('SAVEPOINT unexpected_marker');
  await insert(address(25), 60);
  await client.query(`UPDATE address_risks SET tags = '["SCAM_SNIFFER","scam"]',
    risk_level = 'MEDIUM', status = 'CONFIRMED' WHERE address = $1`, [address(25)]);
  const unexpected = await projection();
  assert.throws(() => validateProjection(active, unexpected), { code: 'active_scam_sniffer_row' });
  await client.query('ROLLBACK TO SAVEPOINT unexpected_marker');
  // A case variant must not compensate for a missing formal member.
  await client.query("UPDATE address_risks SET address = $1, risk_score = 100 WHERE address = $2",
    [address(10).toUpperCase(), address(11)]);
  await assert.rejects(async () => validateProjection(active, await projection()));
}

async function checkVisibility(client) {
  const read = async () => (await client.query(UNMATCHED_COUNT_SQL)).rows[0];
  await client.query('CREATE TEMP TABLE address_reports (address text, chain text, status text)');
  await client.query(`CREATE TEMP TABLE risk_rules (
    id bigint, name text, risk_weight numeric(5,2), risk_score_impact numeric(5,2),
    condition json, is_active boolean
  )`);
  await client.query('CREATE TEMP TABLE risk_events (address text, details json)');
  for (const [index, row] of visibility.entries()) {
    const key = address(index + 1);
    const { chain = 'sepolia', score = 0, level = 'UNKNOWN', status = 'PENDING', membership } = row;
    const has = kind => membership === kind ? [key] : [];
    const manifest = {
      members: membership === 'member' ? { [key]: { score } } : {},
      review_candidates: has('review'), pending_removals: has('pending'),
      risk_only: has('archive'), community: { excluded: has('excluded') },
    };
    await client.query('SAVEPOINT visibility_case');
    await client.query('UPDATE daily_sync_releases SET manifest = $1', [manifest]);
    await client.query(`INSERT INTO address_risks
      (chain,address,risk_score,risk_level,status,report_count,first_seen_at,created_at,tags,risk_factors)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [chain, key, score, level, status, row.report_count ?? 0, row.first_seen ? stamp : null,
      '2026-12-18T14:00:00Z', JSON.stringify(row.tags ?? []), JSON.stringify(row.factors ?? [])]);
    if (row.has_report) await client.query('INSERT INTO address_reports VALUES ($1, $2)',
      [key.toUpperCase(), row.report_chain ?? chain]);
    if (row.has_event) await client.query('INSERT INTO risk_events VALUES ($1, $2)',
      [key.toUpperCase(), { chain: row.event_chain }]);
    const result = await read();
    assert.equal(result.unmatched_rows, Number(row.expected.unmatched), row.id);
    const projection = normalizeProjection((await client.query(PROJECTION_SQL)).rows[0]);
    validateProjection({
      member_count: Number(chain === 'sepolia' && membership === 'member'),
      review_count: Number(membership === 'review'),
      opensanctions_count: Number(membership === 'review'),
    }, projection);
    assert.equal(projection.live_projection_rows, Number(row.expected.scope === 'live'), row.id);
    assert.equal(projection.historical_projection_rows, Number(row.expected.scope === 'historical_only'), row.id);
    assert.equal(projection.exposed_unmatched_rows, 0, row.id);
    const visible = (await client.query(
      VISIBILITY_CTE + ' SELECT record_scope, projected_score::float AS score FROM projected'
    )).rows[0];
    assert.equal(visible.record_scope, row.expected.scope, row.id);
    if (visible.record_scope) assert.equal(visible.score, row.expected.score ?? score, row.id);
    const importedScore = score === 75 && row.expected.score === 0;
    assert.equal(projection.legacy_75_archived_rows, Number(importedScore && chain === 'sepolia'), row.id);
    const legacy = row.expected.unmatched && chain === 'ethereum' && level === 'LOW';
    assert.equal(result.legacy_unmatched_rows, Number(legacy), row.id);
    assert.equal(result.unexpected_unmatched_rows, Number(row.expected.unmatched && !legacy), row.id);
    const summary = result.chain_diagnostics[chain];
    const archived = ['archive', 'excluded'].includes(membership);
    assert.equal(summary.total_rows, 1, row.id);
    assert.equal(summary.live_rows, projection.live_projection_rows, row.id);
    assert.equal(summary.historical_rows, projection.historical_projection_rows, row.id);
    assert.equal(summary.hidden_rows, Number(row.expected.scope === null), row.id);
    const zero = row.expected.scope === 'live' && (row.expected.score ?? score) === 0;
    assert.equal(summary.live_zero_rows, Number(zero), row.id);
    assert.equal(summary.live_zero_with_factors, Number(zero && !!row.factors?.length), row.id);
    assert.equal(summary.archive_rows, Number(archived), row.id);
    assert.equal(summary.archive_first_seen_rows, Number(archived && !!row.first_seen), row.id);
    assert.equal(summary.null_score_rows, Number(score === null), row.id);
    assert.equal(summary.null_level_rows, Number(level === null), row.id);
    assert.equal(summary.null_status_rows, Number(status === null), row.id);
    if (archived) {
      await client.query('UPDATE address_risks SET risk_score = NULL, risk_level = NULL, status = NULL');
      const diagnostic = (await read()).chain_diagnostics[chain];
      assert.equal(diagnostic.archive_null_score_rows, 1);
      assert.equal(diagnostic.archive_null_level_rows, 1);
      assert.equal(diagnostic.archive_null_status_rows, 1);
    }
    if (legacy) {
      for (const created of ['2026-12-19T11:32:00Z', stamp, null]) {
        await client.query("UPDATE address_risks SET created_at=$1, tags='null', risk_factors=NULL", [created]);
        assert.equal((await read()).unexpected_unmatched_rows, 1, 'a missing or new timestamp is not legacy');
      }
    }
    await client.query('ROLLBACK TO SAVEPOINT visibility_case');
    await client.query('RELEASE SAVEPOINT visibility_case');
  }
  await client.query('SAVEPOINT conflicts');
  const account = '0x' + 'a'.repeat(40);
  await client.query(`INSERT INTO address_risks (chain, address) VALUES
    ('ethereum',$1),('ethereum',$2),('sepolia',$1)`, [account, account.toUpperCase()]);
  const conflicts = (await read()).chain_diagnostics;
  assert.equal(conflicts.ethereum.case_conflict_groups, 1);
  assert.equal(conflicts.sepolia.case_conflict_groups, 0);
  await client.query('ROLLBACK TO SAVEPOINT conflicts');
}

async function exercise(client) {
  await client.query('BEGIN');
  try {
    await client.query('SET LOCAL search_path = pg_temp, pg_catalog');
    await client.query(`CREATE TEMP TABLE address_risks (
      id bigint GENERATED ALWAYS AS IDENTITY, chain text, address text,
      risk_score numeric(5,2), risk_level text, status text, report_count integer,
      first_seen_at timestamptz, created_at timestamptz, tags json, risk_factors json, UNIQUE (chain, address))`);
    await client.query(`CREATE TEMP TABLE daily_sync_releases (version text, chain text,
      status text, manifest jsonb, activated_at timestamptz, block_number bigint, block_hash text)`);
    await client.query(`INSERT INTO daily_sync_releases (chain, status, activated_at, block_number, block_hash)
      VALUES ('sepolia', 'active', $1, 100, $2)`, [stamp, '0x' + '1'.repeat(64)]);
    await checkVisibility(client);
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
