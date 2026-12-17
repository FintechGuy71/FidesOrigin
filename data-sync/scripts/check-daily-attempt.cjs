'use strict';

// Exercise the production SQL in a private schema on disposable PostgreSQL.
// The only clock override is in this test adapter. Nothing is written to public.
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { digest } = require('../src/dailyRelease');
const { admission, finish } = require('./daily-attempt');

async function exercise(left, right) {
  const schema = 'attempt_test_' + randomBytes(10).toString('hex');
  const repo = 'FintechGuy71/FidesOrigin';
  const run = (n, day = 17) => ({
    CREATED_AT: when(day),
    GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: repo + '/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
    GITHUB_EVENT_NAME: 'schedule', GITHUB_SHA: 'b'.repeat(40), GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: String(n), DAILY_CRON: '17 7 * * *',
  });
  const when = day => '2026-12-' + day + 'T14:22:23Z';
  // All statements share the fixture clock even when CI runs years later.
  const at = (db, day) => ({
    query: (sql, params) => sql === 'SELECT clock_timestamp() AS stamp'
      ? db.query('SELECT $1::timestamptz AS stamp', [when(day)])
      : db.query(sql.replaceAll('statement_timestamp()', "TIMESTAMPTZ '" + when(day) + "'"), params),
  });

  await left.query('CREATE SCHEMA ' + schema);
  try {
    for (const client of [left, right]) {
      await client.query('SET search_path TO ' + schema + ', pg_catalog');
      await client.query("SET TIME ZONE 'Asia/Shanghai'");
      await client.query("SET statement_timeout = '6s'");
    }
    await left.query(`
      CREATE TABLE daily_sync_attempts (
        chain varchar(50) NOT NULL, run_id text NOT NULL, schedule_day date,
        started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
        status text NOT NULL CHECK(status IN ('started','published','failed')), version text,
        PRIMARY KEY (chain,run_id), UNIQUE (chain,schedule_day)
      );
      CREATE TABLE daily_sync_releases (
        chain text, version text, manifest jsonb, status text, activated_at timestamptz
      );
      CREATE TABLE daily_sync_outbox (chain text, version text);`);
    const earlyManual = { ...run(10), GITHUB_EVENT_NAME: 'workflow_dispatch', DAILY_CRON: '', MANUAL_LIVE: 'true' };
    await assert.rejects(admission(at(left,17),earlyManual), /unresolved/);
    const arrivals = await Promise.allSettled([left,right].map((db, i) => admission(at(db, 17), run(11 + i))));
    if (arrivals.every(a => a.status === 'rejected')) throw arrivals[0].reason;
    assert.equal(arrivals.filter(a => a.status === 'fulfilled' && a.value.admitted).length, 1);
    const winner = run(11 + arrivals.findIndex(a => a.status === 'fulfilled'));
    const { rows } = await left.query('SELECT schedule_day::text AS day, run_id FROM daily_sync_attempts');
    assert.deepEqual(rows, [{ day: '2026-12-17', run_id: winner.GITHUB_RUN_ID }]);
    const manifest = { chain: 'sepolia', run_id: winner.GITHUB_RUN_ID, commit: winner.GITHUB_SHA };
    const version = digest(manifest);
    await at(left,17).query("INSERT INTO daily_sync_releases VALUES ('sepolia', $1, $2, 'active', statement_timestamp())",
      [version,manifest]);
    await assert.rejects(finish(at(left,17),winner,true), /Publication not verified/);
    await left.query("INSERT INTO daily_sync_outbox VALUES ('sepolia', $1)", [version]);
    assert.equal(await finish(at(right,17),winner,true), 'published');
    await assert.rejects(finish(at(left,17),winner,false), /Ambiguous/);
    assert.equal((await admission(at(left,17),run(13))).admitted, false);
    // An explicitly tracked manual release begun yesterday can finish over
    // the UTC boundary. It cannot consume today's independent reservation.
    await left.query("UPDATE daily_sync_releases SET status = 'superseded'");
    const manualManifest = { ...manifest, run_id:'37' };
    const manualVersion = digest(manualManifest);
    await left.query(`
      INSERT INTO daily_sync_releases VALUES ('sepolia',$1,$2,'active','2026-12-18 07:31Z')`,
    [manualVersion,manualManifest]);
    await assert.rejects(admission(at(left,18),run(14,18)), /unresolved/);
    await left.query(`INSERT INTO daily_sync_attempts VALUES
      ('sepolia','37',NULL,'2026-12-18 07:10Z','2026-12-18 07:32Z','published',$1)`,
    [manualVersion]);
    await left.query("INSERT INTO daily_sync_outbox VALUES ('sepolia', $1)", [manualVersion]);
    assert.equal((await admission(at(left,18),run(14,18))).admitted, true);
    assert.equal(await finish(at(right,18),run(14,18),false), 'failed');
    await assert.rejects(admission(at(right,18),run(15,18)), /unresolved/);
    const manual = { ...run(16,18), GITHUB_EVENT_NAME: 'workflow_dispatch', DAILY_CRON: '', MANUAL_LIVE: 'true' };
    await assert.rejects(admission(at(left,18),manual), /unresolved/);
    const states = await left.query('SELECT status, version FROM daily_sync_attempts WHERE schedule_day IS NOT NULL ORDER BY schedule_day');
    assert.deepEqual(states.rows, [{status:'published',version},{status:'failed',version:null}]);
  } finally {
    await left.query('DROP SCHEMA ' + schema + ' CASCADE');
  }
}

async function main() {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/sync_test');
  assert.equal(url.search, '');
  const left = new Client({connectionString:url.href});
  const right = new Client({connectionString:url.href});
  try {
    await left.connect();
    await right.connect();
    await exercise(left, right);
    console.log('Two concurrent candidates, one reservation. Verified closure, failure and duplicate handling.');
  } finally {
    await Promise.all([left.end(), right.end()]);
  }
}
if (require.main === module) main().catch(error => {
  console.error('Daily admission PostgreSQL check failed', error.code || error.name);
  process.exitCode = 1;
});
module.exports = { exercise };
