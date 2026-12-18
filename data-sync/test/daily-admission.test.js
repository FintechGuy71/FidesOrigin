'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const backend = require('../scripts/push-to-backend-db');
const { assertDailyAdmission } = require('../src/dailyAdmission');

const env = {
  GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin',
  GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ATTEMPT: '1',
  GITHUB_WORKFLOW_REF: 'FintechGuy71/FidesOrigin/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
  GITHUB_RUN_ID: '304', GITHUB_SHA: 'b'.repeat(40), DAILY_CRON: '17 7 * * *',
  CREATED_AT: '2026-12-18T07:17:00Z', DRY_RUN: 'false',
};
const claim = {
  chain: 'sepolia', run_id: '304', day: '2026-12-18', status: 'started',
  started_at: new Date('2026-12-18T08:24:00Z'), finished_at: null, version: null,
  stamp: new Date('2026-12-18T08:25:00Z'),
};

test('live admission is one read of the current run and database clock, without a new reservation', async t => {
  const queries = [];
  t.mock.method(backend, 'withBackend', read => read({
    async query(sql, params) {
      queries.push({ sql, params });
      return { rows: [claim] };
    },
  }));
  await assertDailyAdmission(env);
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].params, ['sepolia', '304']);
  assert.match(queries[0].sql, /^\s*SELECT\b.*clock_timestamp\(\).*FROM daily_sync_attempts\b/is);
  assert.doesNotMatch(queries[0].sql, /\b(INSERT|UPDATE|DELETE|MERGE|CALL)\b/i);
});

test('previews, dispatch, wrong workflows, malformed metadata and reruns never open a database', async t => {
  const backendRead = t.mock.method(backend, 'withBackend', async () => { throw Error('no access'); });
  for (const change of [
    { GITHUB_ACTIONS: 'false' }, { DRY_RUN: 'true' }, { DRY_RUN: undefined },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' }, { MANUAL_LIVE: 'true' }, { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_REF: 'refs/heads/topic' }, { GITHUB_WORKFLOW_REF: 'wrong' },
    { GITHUB_SHA: 'invalid' }, { GITHUB_RUN_ID: '00' }, { GITHUB_REPOSITORY: 'fork/project' },
    { DAILY_CRON: '18 7 * * *' }, { CREATED_AT: undefined }, { CREATED_AT: '2026-12-18T07:16:59Z' },
    { CREATED_AT: '2026-12-18T07:30:00' }, { CREATED_AT: '2026-11-31T08:30:00Z' },
  ]) await assert.rejects(assertDailyAdmission({ ...env, ...change }));
  assert.equal(backendRead.mock.callCount(), 0);
});

test('missing, ambiguous, expired, mismatched or settled claims and database errors fail closed', async t => {
  let rows;
  t.mock.method(backend, 'withBackend', read => read({
    async query() {
      if (!rows) throw Error('database unavailable');
      return { rows };
    },
  }));
  for (rows of [null, [], [claim, claim]]) await assert.rejects(assertDailyAdmission(env));
  for (const change of [
    { chain: 'ethereum' }, { run_id: '305' }, { day: null }, { day: '2026-12-17' },
    { status: 'failed' }, { status: 'published' }, { finished_at: claim.stamp },
    { version: 'f'.repeat(64) }, { version: undefined }, { started_at: null },
    { started_at: new Date('2026-12-18T07:16:59Z') }, { started_at: new Date('2026-12-18T08:26:00Z') },
    { stamp: null }, { stamp: new Date('2026-12-19T00:00:00Z') },
  ]) {
    rows = [{ ...claim, ...change }];
    await assert.rejects(assertDailyAdmission(env), JSON.stringify(change));
  }
});
