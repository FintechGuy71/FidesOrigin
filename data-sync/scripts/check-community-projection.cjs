'use strict';

// Integration check on the existing disposable PostgreSQL CI service. The
// projection and its transaction journal can see only temporary relations.
const assert = require('node:assert/strict');
const { activate } = require('../src/dailyStore');
const { digest } = require('../src/dailyRelease');

async function exercise(client) {
  const a = n => '0x' + String(n).repeat(40);
  const hash = '0x' + '1'.repeat(64);
  const stamp = new Date().toISOString();
  const prior = { risk_only: [a(1), a(2), a(3), a(4)] };
  const risk = [a(4), a(5), a(6), a(7)];
  const manifest = {
    schema: 'fidesorigin.daily.v1', chain: 'sepolia', chain_id: 11155111,
    evidence_at: stamp, expires_at: new Date(Date.now() + 3600000).toISOString(),
    members: {}, pending_removals: [], removed: [], review_candidates: [], repair: [], recovered: [],
    previous_version: digest(prior), storage: 'postgres', risk_only: risk,
    community: { healthy: true, count: risk.length, digest: digest(risk), observed_at: stamp },
  };
  const release = { version: digest(manifest), manifest, storage: 'postgres' };
  const proof = { snapshot: { block_number: 4, block_hash: hash } };
  const source = ['SCAM_SNIFFER', 'scam'];
  for (const type of ['json', 'jsonb']) {
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL search_path = pg_temp');
      await client.query(`CREATE TEMP TABLE address_risks (chain text, address text,
        risk_score numeric(5,2), risk_level varchar(20), tags ${type}, status varchar(50),
        report_count integer, last_updated_at timestamptz, risk_factors json, PRIMARY KEY(chain, address))`);
      await client.query(`CREATE TEMP TABLE daily_sync_releases (version text, chain text,
        status text, manifest jsonb, journal jsonb, activated_at timestamptz, block_number bigint, block_hash text)`);
      await client.query('CREATE TEMP TABLE daily_sync_outbox (chain text, version text)');
      await client.query(`INSERT INTO daily_sync_releases (version, chain, status, manifest, journal)
        VALUES ($1, 'sepolia', 'active', $2, '[]'), ($3, 'sepolia', 'prepared', $4, '[]')`,
      [digest(prior), JSON.stringify(prior), release.version, JSON.stringify(manifest)]);
      for (const i of [1, 2, 3, 4, 5]) {
        await client.query(`INSERT INTO address_risks VALUES ($1,$2,$3,'MEDIUM',$4,'CONFIRMED',$5,now(),$6)`,
          [i === 5 ? 'other' : 'sepolia', a(i === 5 ? 1 : i), i === 2 ? 78 : 75,
            JSON.stringify(i === 2 ? source.concat('fraud') : source), i === 3 ? 2 : 0,
            JSON.stringify([{ name: i === 2 ? 'reported_address' : 'scam_list' }])]);
      }
      // JSON null is different from SQL NULL. A foreign object is
      // independent evidence and must never break or reset a publication.
      await client.query("UPDATE address_risks SET risk_factors = 'null', risk_level = 'HIGH' WHERE address = $1", [a(4)]);
      await client.query("UPDATE address_risks SET risk_factors = '{}' WHERE address = $1", [a(2)]);
      const apply = () => activate(client, release, [], proof, { upserted: 0, delisted: 0 });
      const rows = async () => (await client.query(`SELECT tags, risk_score::int AS score, report_count AS reports,
        risk_level AS level, risk_factors AS factors FROM address_risks ORDER BY chain DESC, address`)).rows;
      const before = await rows();
      await client.query('SAVEPOINT activating');
      await apply();
      await client.query('ROLLBACK TO SAVEPOINT activating');
      assert.deepEqual(await rows(), before);
      await apply();
      const after = await rows();
      assert.deepEqual(after[0], { tags: [], score: 0, reports: 0, level: 'UNKNOWN', factors: [] });
      assert.deepEqual(after[1], { ...before[1], tags: ['fraud'] });
      assert.deepEqual(after[2], { ...before[2], tags: [], reports: 2 });
      assert.deepEqual(after[3], after[0], 'still in archive, no longer a scored record');
      assert.deepEqual(after[4], before[4], 'other network unaffected');
      const outbox = await client.query('SELECT version FROM daily_sync_outbox');
      assert.deepEqual(outbox.rows, [{version: release.version}]);
    } finally {
      await client.query('ROLLBACK');
    }
  }
}

module.exports = { exercise };
if (require.main === module) {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.host, '127.0.0.1:5432');
  assert.equal(url.pathname, '/sync_test');
  const { Client } = require('pg');
  const client = new Client({ connectionString: url.href });
  client.connect().then(() => exercise(client)).then(() => console.log('Verified community retirement and rollback.'))
    .finally(() => client.end());
}
