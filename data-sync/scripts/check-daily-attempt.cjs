'use strict';

// Exercise the production SQL in a private schema on disposable PostgreSQL.
// The only clock override is in this test adapter. Nothing is written to public.
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { digest } = require('../src/dailyRelease');
const { admission, finish, inspectPublication, reserveWithReceipt, verifiedPreparation } = require('./daily-attempt');
const { assertDailyAdmission } = require('../src/dailyAdmission');
const backend = require('./push-to-backend-db');

async function exercise(left, right) {
  const schema = 'attempt_test_' + randomBytes(10).toString('hex');
  const repo = 'FintechGuy71/FidesOrigin';
  const run = (n, day = 17) => ({
    CREATED_AT: when(day), GITHUB_ACTIONS: 'true', DRY_RUN: 'false',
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
      : db.query(sql.replaceAll('statement_timestamp()', "TIMESTAMPTZ '" + when(day) + "'")
        .replaceAll('clock_timestamp()', "TIMESTAMPTZ '" + when(day) + "'"), params),
  });

  // Use a second connection to read back the committed claim, as the
  // key-bearing step does. No database URL or key is passed to that step.
  async function verifyClaim(env, day) {
    const original = backend.withBackend;
    try {
      backend.withBackend = read => read(at(right, day));
      await assertDailyAdmission(env);
    } finally {
      backend.withBackend = original;
    }
  }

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
        chain text, version text, manifest jsonb, status text, activated_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (chain, version)
      );
      CREATE TABLE daily_sync_outbox (chain text, version text);`);
    const earlyManual = { ...run(10), GITHUB_EVENT_NAME: 'workflow_dispatch', DAILY_CRON: '', MANUAL_LIVE: 'true' };
    await assert.rejects(admission(at(left,17),earlyManual), /Unexpected daily run/);
    const candidates = [run(11), { ...run(12), DAILY_CRON: '17 8 * * *' }];
    assert.deepEqual(await Promise.all([left, right].map((db, i) =>
      inspectPublication(at(db, 17), candidates[i]))), [null, null]);
    assert.equal((await left.query('SELECT * FROM daily_sync_attempts')).rowCount, 0);
    const arrivals = await Promise.allSettled([left,right].map((db, i) => admission(at(db, 17), candidates[i])));
    if (arrivals.every(a => a.status === 'rejected')) throw arrivals[0].reason;
    assert.equal(arrivals.filter(a => a.status === 'fulfilled' && a.value.admitted).length, 1);
    const winner = candidates[arrivals.findIndex(a => a.status === 'fulfilled')];
    const lastWake = { ...run(13), DAILY_CRON: '17 14 * * *' };
    assert.equal(await inspectPublication(at(left, 17), lastWake), null);
    await verifyClaim(winner, 17);
    await assert.rejects(verifyClaim(lastWake, 17), /No current daily signing admission/);
    await assert.rejects(verifyClaim(winner, 18), /creation date/);
    await assert.rejects(admission(at(left,17),lastWake), /unresolved/);
    const { rows } = await left.query('SELECT schedule_day::text AS day, run_id FROM daily_sync_attempts');
    assert.deepEqual(rows, [{ day: '2026-12-17', run_id: winner.GITHUB_RUN_ID }]);
    const manifest = { chain: 'sepolia', run_id: winner.GITHUB_RUN_ID, commit: winner.GITHUB_SHA };
    const version = digest(manifest);
    await at(left,17).query("INSERT INTO daily_sync_releases VALUES ('sepolia', $1, $2, 'active', statement_timestamp(), statement_timestamp())",
      [version,manifest]);
    await assert.rejects(finish(at(left,17),winner,true), /Publication not verified/);
    await left.query("INSERT INTO daily_sync_outbox VALUES ('sepolia', $1)", [version]);
    // An activation alone does not resolve a conflicting attempt or a
    // late acknowledgement. Neither failure may mutate the original claim.
    await assert.rejects(finish(at(right,18),winner,true), /Publication not verified/);
    const rollover = {
      query: (sql, params) => at(right, /^\s*UPDATE/.test(sql) ? 18 : 17).query(sql, params),
    };
    await assert.rejects(finish(rollover,winner,true), /Ambiguous/);
    await left.query(`INSERT INTO daily_sync_attempts VALUES
      ('sepolia','30',NULL,'2026-12-17 00:01Z','2026-12-17 00:02Z','failed',NULL)`);
    await assert.rejects(finish(at(right,17),winner,true), /Publication not verified/);
    await left.query("DELETE FROM daily_sync_attempts WHERE run_id = '30'");
    await verifyClaim(winner, 17);
    assert.equal(await finish(at(right,17),winner,true), 'published');
    // Check with a second connection after the read-only inspection commits.
    const prior = await inspectPublication(at(left, 17), lastWake);
    assert.deepEqual(prior, { runId: winner.GITHUB_RUN_ID, version });
    assert.equal((await admission(at(right, 17), lastWake, prior)).admitted, false);
    const failWrite = () => { throw Error('receipt I/O'); };
    await assert.rejects(reserveWithReceipt(at(right, 17), lastWake, prior, failWrite), /receipt I\/O/);
    assert.deepEqual(await inspectPublication(at(left, 17), lastWake), prior);
    // Evidence may change between the inspection and the locked recheck.
    // Neither connection may create or alter a claim when that happens.
    async function rejectChangedPublication() {
      const attempts = () => left.query('SELECT * FROM daily_sync_attempts ORDER BY chain, run_id');
      const before = await attempts();
      assert.equal(await inspectPublication(at(left, 17), lastWake), null);
      await assert.rejects(admission(at(right, 17), lastWake, prior), /Prior publication changed/);
      assert.deepEqual((await attempts()).rows, before.rows);
    }
    await left.query('DELETE FROM daily_sync_outbox WHERE version = $1', [version]);
    await rejectChangedPublication();
    await left.query("INSERT INTO daily_sync_outbox VALUES ('sepolia', $1)", [version]);
    await assert.rejects(admission(at(right, 18), run(14, 18), prior), /Prior publication changed/);
    assert.equal((await left.query('SELECT * FROM daily_sync_attempts')).rowCount, 1);
    await assert.rejects(finish(at(left,17),winner,false), /Ambiguous/);
    await assert.rejects(verifyClaim(winner, 17), /No current daily signing admission/);
    assert.equal((await admission(at(left,17),lastWake)).admitted, false);
    // A complete receipt must not hide another attempt, even if it came
    // from a legacy manual run that did not set schedule_day.
    for (const status of ['failed', 'started']) {
      await left.query(`INSERT INTO daily_sync_attempts VALUES
        ('sepolia','31',NULL,'2026-12-17 00:01Z',$1,$2,NULL)`,
      [status === 'started' ? null : '2026-12-17 00:02Z', status]);
      await rejectChangedPublication();
      await assert.rejects(admission(at(left,17),lastWake), /unresolved/);
      await left.query("DELETE FROM daily_sync_attempts WHERE run_id = '31'");
    }
    const extra = { ...manifest, run_id: '32' };
    for (const status of ['prepared', 'superseded']) {
      await left.query(`INSERT INTO daily_sync_releases VALUES
        ('sepolia',$1,$2,$3,$4,'2026-12-17 00:01Z')`,
      [digest(extra), extra, status, status === 'prepared' ? null : '2026-12-17 00:02Z']);
      await assert.rejects(admission(at(left,17),lastWake), /unresolved/);
      await left.query('DELETE FROM daily_sync_releases WHERE version = $1', [digest(extra)]);
    }
    await left.query("UPDATE daily_sync_releases SET status = 'superseded'");
    await assert.rejects(admission(at(left,17),lastWake), /unresolved/);
    await left.query("UPDATE daily_sync_releases SET status = 'active'");
    assert.equal((await admission(at(left,17),lastWake)).admitted, false);
    await left.query("UPDATE daily_sync_releases SET manifest = $1", [{ ...manifest, commit: 'a'.repeat(40) }]);
    await rejectChangedPublication();
    await assert.rejects(admission(at(left,17),lastWake), /unresolved/);
    await left.query("UPDATE daily_sync_releases SET manifest = $1", [manifest]);
    assert.deepEqual(await inspectPublication(at(left, 17), lastWake), prior);
    // Earlier publishers could perform a manual live run before 07:17.
    // If today's version was already activated, no wake may publish again.
    await left.query("UPDATE daily_sync_releases SET status = 'superseded'");
    const manualManifest = { ...manifest, run_id:'37' };
    const manualVersion = digest(manualManifest);
    await left.query(`
      INSERT INTO daily_sync_releases VALUES ('sepolia',$1,$2,'active','2026-12-18 07:31Z','2026-12-18 07:11Z')`,
    [manualVersion,manualManifest]);
    await assert.rejects(admission(at(left,18),run(14,18)), /unresolved/);
    await left.query(`INSERT INTO daily_sync_attempts VALUES
      ('sepolia','37',NULL,'2026-12-18 07:10Z','2026-12-18 07:32Z','published',$1)`,
    [manualVersion]);
    await left.query("INSERT INTO daily_sync_outbox VALUES ('sepolia', $1)", [manualVersion]);
    assert.equal((await admission(at(left,18),run(14,18))).admitted, false);
    // A legacy rollout across midnight blocks an extra send but cannot
    // stand in for a successful run contained within this UTC day.
    await left.query("UPDATE daily_sync_attempts SET started_at = '2026-12-17 23:59Z' WHERE run_id = '37'");
    await assert.rejects(admission(at(left,18),run(14,18)), /unresolved/);
    await left.query("UPDATE daily_sync_attempts SET started_at = '2026-12-18 07:10Z' WHERE run_id = '37'");
    await left.query("UPDATE daily_sync_releases SET created_at = '2026-12-17 23:59Z' WHERE version = $1", [manualVersion]);
    await assert.rejects(admission(at(left,18),run(14,18)), /unresolved/);
    await left.query("UPDATE daily_sync_releases SET created_at = '2026-12-18 07:11Z' WHERE version = $1", [manualVersion]);
    assert.equal((await admission(at(left,18),run(14,18))).admitted, false);
    const fallback = { ...run(15,19), DAILY_CRON: '17 14 * * *' };
    assert.equal((await admission(at(left,19),fallback)).admitted, true);
    assert.equal(await finish(at(right,19),fallback,false), 'failed');
    await assert.rejects(admission(at(right,19),{ ...run(17,19), DAILY_CRON: '17 13 * * *' }), /unresolved/);
    const manual = { ...run(16,18), GITHUB_EVENT_NAME: 'workflow_dispatch', DAILY_CRON: '', MANUAL_LIVE: 'true' };
    await assert.rejects(admission(at(left,18),manual), /Unexpected daily run/);
    const states = await left.query('SELECT status, version FROM daily_sync_attempts WHERE schedule_day IS NOT NULL ORDER BY schedule_day');
    assert.deepEqual(states.rows, [{status:'published',version},{status:'failed',version:null}]);
    // A pre-011 plan may already have signed a transaction. A rollback may
    // leave that plan without an activation, attempt record or outbox.
    const orphan = { ...manifest, run_id:'38' };
    await left.query(`INSERT INTO daily_sync_releases
      VALUES ('sepolia',$1,$2,'prepared',NULL,'2026-12-20 00:01Z')`, [digest(orphan), orphan]);
    await assert.rejects(admission(at(left,20),run(20,20)), /unresolved/);
    await left.query(`INSERT INTO daily_sync_attempts VALUES
      ('sepolia','39',NULL,'2026-12-21 00:01Z','2026-12-21 00:02Z','failed',NULL)`);
    await assert.rejects(admission(at(left,21),run(21,21)), /unresolved/);
    const finalWake = { ...run(22,22), DAILY_CRON: '17 14 * * *' };
    assert.equal((await admission(at(right,22),finalWake)).admitted, true);
    await assert.rejects(admission(at(left,22),run(23,22)), /unresolved/);
    await verifyClaim(finalWake, 22);
    assert.equal(await finish(at(left,22), finalWake, false), 'failed');
    await assert.rejects(verifyClaim(finalWake, 22), /No current daily signing admission/);
    const prepared = verifiedPreparation({
      PRECHECK: 'success', FOUND: 'false', PRIOR_RUN_ID: '', PRIOR_VERSION: '',
      REDIS: 'success', REDIS_CONTAINER: 'c'.repeat(64), REDIS_PORT: '49152',
    });
    for (const day of [23, 24]) {
      const next = { ...run(day + 100, day), GITHUB_OUTPUT: 'output', GITHUB_STEP_SUMMARY: 'summary' };
      const writes = [];
      await assert.rejects(reserveWithReceipt(at(left, day), next, prepared, (target, value) => {
        if (target === (day === 23 ? 'output' : 'summary')) failWrite();
        writes.push(value);
      }), /receipt I\/O/);
      assert.deepEqual(writes, day === 23 ? [] : ['admitted=true\n']);
      const closed = await right.query(`
        SELECT run_id, status, version, finished_at IS NOT NULL AS closed
        FROM daily_sync_attempts WHERE schedule_day = $1`, ['2026-12-' + day]);
      assert.deepEqual(closed.rows, [{ run_id: next.GITHUB_RUN_ID, status: 'failed', version: null, closed: true }]);
      await assert.rejects(verifyClaim(next, day), /No current daily signing admission/);
      await assert.rejects(admission(at(right, day), run(day + 200, day)), /unresolved/);
    }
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
