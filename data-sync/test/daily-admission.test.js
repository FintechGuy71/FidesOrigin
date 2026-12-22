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

test('a dropped SELECT gets just one bounded read on a fresh connection for the same claim', async t => {
  const connections = [];
  const queries = [];
  t.mock.method(backend, 'withBackend', async read => {
    const connection = {
      async query(config, params) {
        queries.push(typeof config === 'string' ? { text: config, values: params } : config);
        if (queries.length === 1) throw Object.assign(Error('connection reset'), { code: 'ECONNRESET' });
        return { rows: [claim] };
      },
    };
    connections.push(connection);
    // The production wrapper hides driver errors outside the read callback.
    try { return await read(connection); } catch { throw Error('database unavailable'); }
  });
  await assertDailyAdmission(env);
  assert.equal(connections.length, 2);
  assert.equal(queries.length, 2);
  assert.equal(queries[1].text, queries[0].text);
  assert.deepEqual(queries[1].values, ['sepolia', '304']);
  assert.ok(queries[1].query_timeout > 0 && queries[1].query_timeout <= 5000);
});

test('a second read must independently prove a current, unsettled same-day reservation', async t => {
  let reads, reply;
  t.mock.method(backend, 'withBackend', read => read({
    async query() {
      if (++reads === 1) throw Object.assign(Error('disconnected'), { code: '08006' });
      if (reply instanceof Error) throw reply;
      return { rows: reply };
    },
  }));
  for (reply of [
    [], [claim, claim], [{ ...claim, status: 'failed' }], [{ ...claim, run_id: '305' }],
    [{ ...claim, stamp: new Date('2026-12-19T00:00:00Z') }], [{ ...claim, stamp: null }],
    Object.assign(Error('disconnected twice'), { code: 'EPIPE' }),
  ]) {
    reads = 0;
    await assert.rejects(assertDailyAdmission(env));
    assert.equal(reads, 2);
  }
});

test('permission errors, cancellation, ambiguous outcomes and wrapper failures never retry', async t => {
  let code;
  const reads = t.mock.method(backend, 'withBackend', async read => {
    const error = Object.assign(Error('ECONNRESET'), { code });
    if (code === 'ETIMEDOUT') throw error;
    return read({ async query() { throw error; } });
  });
  for (code of ['42501', '28P01', '57014', '08007', 'ETIMEDOUT', undefined]) {
    const before = reads.mock.callCount();
    await assert.rejects(assertDailyAdmission(env));
    assert.equal(reads.mock.callCount(), before + 1);
  }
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
  const reads = t.mock.method(backend, 'withBackend', read => read({
    async query() {
      if (!rows) throw Error('database unavailable');
      return { rows };
    },
  }));
  const rejectOnce = async () => {
    const before = reads.mock.callCount();
    await assert.rejects(assertDailyAdmission(env));
    assert.equal(reads.mock.callCount(), before + 1);
  };
  for (rows of [null, [], [claim, claim], { length: 1, 0: claim }]) await rejectOnce();
  for (const change of [
    { chain: 'ethereum' }, { run_id: '305' }, { day: null }, { day: '2026-12-17' },
    { status: 'failed' }, { status: 'published' }, { finished_at: claim.stamp },
    { version: 'f'.repeat(64) }, { version: undefined }, { started_at: null },
    { started_at: new Date('2026-12-18T07:16:59Z') }, { started_at: new Date('2026-12-18T08:26:00Z') },
    { stamp: null }, { stamp: new Date(NaN) }, { stamp: new Date('2026-12-19T00:00:00Z') },
  ]) {
    rows = [{ ...claim, ...change }];
    await rejectOnce();
  }
});

// Exercise the real withBackend lifecycle. pg emits the socket error before
// the active query rejects with the very same object on the next tick.
function disconnect(t, code, fault) {
  const { Client } = require('pg');
  const events = [], clients = [], escaped = [];
  const failure = () => Object.assign(Error('synthetic driver detail'), { code });
  function emit(client, error) {
    // Capture an unhandled EventEmitter error without making it look like
    // the query rejection or terminating the test process.
    try { client.emit('error', error); } catch (err) { escaped.push(err); }
  }
  t.mock.property(process, 'env', { BACKEND_DATABASE_URL: 'postgresql://localhost/unused' });
  t.mock.method(Client.prototype, 'connect', async function () {
    clients.push(this);
    events.push('connect');
    if (fault === 'connect') emit(this, failure());
  });
  t.mock.method(Client.prototype, 'query', async function () {
    events.push('read');
    if (clients.length === 1 || (clients.length === 2 && fault === 'second read')) {
      const error = failure();
      emit(this, error);
      if (fault === 'extra event') emit(this, failure());
      if (fault !== 'event only') {
        await new Promise(resolve => process.nextTick(resolve));
        throw fault === 'different error' ? failure() : error;
      }
    }
    return { rows: [claim] };
  });
  t.mock.method(Client.prototype, 'end', async function () {
    events.push('end');
    if (fault === 'end event') emit(this, failure());
    if (fault === 'end rejection') throw failure();
  });
  return { events, clients, escaped };
}

test('the same pg socket event and SELECT error allow exactly one fresh admission read', async t => {
  for (const code of ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', '08006']) {
    await t.test(code, async t => {
      const { events, clients, escaped } = disconnect(t, code);
      await assertDailyAdmission(env);
      assert.deepEqual(escaped, []);
      assert.deepEqual(events, ['connect', 'read', 'end', 'connect', 'read', 'end']);
      assert.notEqual(clients[0], clients[1]);
    });
  }
});

test('independent pg errors and a failed second SELECT never grant admission or another read', async t => {
  for (const fault of ['connect', 'extra event', 'different error', 'event only', 'end event', 'end rejection', 'second read']) {
    await t.test(fault, async t => {
      const { events, escaped } = disconnect(t, 'ECONNRESET', fault);
      await assert.rejects(assertDailyAdmission(env), error => !error.message.includes('synthetic driver detail'));
      assert.deepEqual(escaped, []);
      const read = ['connect', 'read', 'end'];
      if (fault === 'connect') assert.deepEqual(events, ['connect', 'end']);
      else assert.deepEqual(events, fault === 'second read' ? [...read, ...read] : read);
    });
  }
});
