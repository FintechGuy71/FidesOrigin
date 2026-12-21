'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { digest } = require('../src/dailyRelease');
const { admission, finish, slot } = require('../scripts/daily-attempt');

const workflow = readFileSync(require.resolve('../../.github/workflows/daily-sanctions-sync.yml'), 'utf8');
const repo = 'FintechGuy71/FidesOrigin';
const env = {
  GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: repo + '/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
  GITHUB_EVENT_NAME: 'schedule', GITHUB_SHA: 'a'.repeat(40),
  GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '50074693863', DAILY_CRON: '17 7 * * *',
};
const clock = '2026-12-17T14:22:23Z';
env.CREATED_AT = '2026-12-17T07:17:00Z';
const scheduled = { ...env };
const manual = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', DAILY_CRON: '', MANUAL_LIVE: 'true' };
const worker = {
  ...env, GITHUB_EVENT_NAME: 'repository_dispatch', DAILY_WAKE_ACTION: 'daily-wake',
  WAKE_SOURCE: 'cloudflare-worker', SCHEDULED_AT: '2026-12-17T07:18:00.000Z',
  CREATED_AT: '2026-12-17T07:18:58Z',
};

test('late schedule reports lag against 07:17 UTC, never borrows the next day', () => {
  assert.deepEqual(slot(scheduled, clock), { day: '2026-12-17', lagSeconds: 25523 });
  assert.deepEqual(slot(scheduled, '2026-12-17T07:17:00Z'), { day: '2026-12-17', lagSeconds: 0 });
  for (const t of ['2026-12-17T07:16:59Z','2026-12-18T02:00:00Z','2026-12-18T07:18:00Z','invalid']) {
    assert.throws(() => slot(scheduled, t));
  }
  for (const CREATED_AT of ['', '2026-12-17T07:16:59Z', '2026-12-17T16:00:00Z']) {
    assert.throws(() => slot({ ...env, CREATED_AT }, clock));
  }
});

test('manual dispatches cannot claim or close a release even with the former live flag', async () => {
  for (const MANUAL_LIVE of ['true', 'false', undefined]) {
    const caller = { ...manual, MANUAL_LIVE };
    const { client, operations } = db();
    assert.throws(() => slot(caller, clock), /Unexpected daily run/);
    await assert.rejects(admission(client, caller), /Unexpected daily run/);
    await assert.rejects(finish(client, caller, false), /Unexpected daily run/);
    await assert.rejects(finish(client, caller, true), /Unexpected daily run/);
    assert.deepEqual(operations, []);
  }
});

test('later wakes cannot claim early and share the 07:17 UTC publication target', () => {
  for (const [DAILY_CRON, due, early, lagSeconds] of [
    ['17 8 * * *', '08:17:00', '08:16:59', 3600],
    ['17 9 * * *', '09:17:00', '09:16:59', 7200],
    ['17 10 * * *', '10:17:00', '10:16:59', 10800],
    ['17 11 * * *', '11:17:00', '11:16:59', 14400],
    ['17 12 * * *', '12:17:00', '12:16:59', 18000],
    ['17 13 * * *', '13:17:00', '13:16:59', 21600],
    ['17 14 * * *', '14:17:00', '14:16:59', 25200],
  ]) {
    const at = time => '2026-12-17T' + time + 'Z';
    const wake = { ...scheduled, DAILY_CRON, CREATED_AT: at(due) };
    assert.deepEqual(slot(wake, at(due)), { day: '2026-12-17', lagSeconds });
    assert.throws(() => slot(wake, at(early)));
    assert.throws(() => slot({ ...wake, CREATED_AT: at(early) }, clock));
    assert.throws(() => slot(wake, '2026-12-18T14:17:00Z'));
  }
});

test('preview, fork, different workflow, wrong cron and retries cannot reserve a live attempt', () => {
  for (const overrides of [
    { GITHUB_REF: 'refs/heads/other' }, { GITHUB_REPOSITORY: 'example/X' },
    { GITHUB_WORKFLOW_REF: '' }, { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_RUN_ID: '10x' }, { GITHUB_SHA: 'ref' },
    { DAILY_CRON: '18 7 * * *' }, { GITHUB_EVENT_NAME: 'workflow_dispatch', MANUAL_LIVE: 'false' },
  ]) assert.throws(() => slot({ ...scheduled, ...overrides }, clock));
  assert.throws(() => slot({ ...manual, MANUAL_LIVE: '' }, clock));
});

function db({ at = clock, duplicate, active, changed = 1, prior = false, writable = true } = {}) {
  const operations = [];
  const client = { async query(sql, args) {
    const key = sql.trim().split(/\s+/)[0];
    operations.push(key);
    if (sql.includes('pg_advisory_xact_lock(')) {
      assert.deepEqual(args, ['sepolia']);
      assert.match(sql, /fidesorigin\.daily\.release/);
      operations.push('LOCK');
    }
    if (sql.includes('has_table_privilege')) {
      for (const grant of ["'daily_sync_attempts', 'SELECT'", "'daily_sync_attempts', 'INSERT'",
        "'daily_sync_attempts', 'UPDATE'", "'daily_sync_outbox', 'SELECT'", "'daily_sync_releases', 'SELECT'"]) {
        assert.ok(sql.includes(grant));
      }
      return { rows: [{ writable }] };
    }
    if (sql.includes('clock_timestamp()')) return { rows: [{ stamp: new Date(at) }] };
    if (key === 'INSERT') {
      assert.deepEqual(args, ['sepolia', '2026-12-17', '2026-12-17T00:00:00Z', env.GITHUB_RUN_ID, new Date(at)]);
      assert.match(sql, /'started', \$5::timestamptz/);
      assert.match(sql, /ON CONFLICT DO NOTHING/);
      assert.equal(operations.includes('LOCK'), true);
      return { rowCount: duplicate || prior ? 0 : 1 };
    }
    if (key === 'UPDATE') {
      assert.match(sql, /status = 'started'/);
      assert.equal(operations.includes('LOCK'), true);
      return { rowCount: changed };
    }
    if (sql.includes('FROM daily_sync_attempts')) {
      assert.ok(sql.includes('JOIN daily_sync_outbox'));
      if (args[3] === env.GITHUB_RUN_ID) return { rows: active ? [active] : [] };
      const manifest = { chain: 'sepolia', run_id: '12345', commit: 'b'.repeat(40) };
      return { rows: duplicate === 'published'
        ? [{ run_id: manifest.run_id, manifest, version: digest(manifest) }] : [] };
    }
    return { rows: [] };
  } };
  return { client, operations };
}

test('the Worker wake expires at the database clock even when the run was created on time', async () => {
  const last = db({ at: '2026-12-17T08:17:59.999Z' });
  assert.equal((await admission(last.client, worker)).admitted, true);
  for (const at of ['2026-12-17T08:18:00Z', '2026-12-17T08:18:01Z']) {
    const expired = db({ at });
    await assert.rejects(admission(expired.client, worker), /external wake/i);
    assert.ok(!expired.operations.includes('INSERT'));
    assert.equal(expired.operations.at(-1), 'ROLLBACK');
  }
});

test('external admission binds the original UTC minute and creation time to the approved source', async () => {
  for (const change of [
    { WAKE_SOURCE: undefined }, { WAKE_SOURCE: 'github-schedule' }, { WAKE_SOURCE: 'manual' },
    { SCHEDULED_AT: undefined }, { SCHEDULED_AT: '2026-12-17T07:17:00.000Z' },
    { SCHEDULED_AT: '2026-12-17T07:18:01.000Z' }, { SCHEDULED_AT: '2026-12-17T08:18:00.000Z' },
    { SCHEDULED_AT: '2026-12-18T07:18:00.000Z' }, { CREATED_AT: '2026-12-17T07:17:59Z' },
  ]) {
    const invalid = db({ at: '2026-12-17T07:20:00Z' });
    await assert.rejects(admission(invalid.client, { ...worker, ...change }), /external wake/i);
    assert.ok(!invalid.operations.includes('INSERT'));
  }
});

test('a manual live dispatch expires an hour after its nominal minute without the Worker offset', async () => {
  const live = { ...worker, WAKE_SOURCE: 'manual', SCHEDULED_AT: '2026-12-17T07:17:00.000Z' };
  const last = db({ at: '2026-12-17T08:16:59.999Z' });
  assert.equal((await admission(last.client, live)).admitted, true);
  const expired = db({ at: '2026-12-17T08:17:00Z' });
  await assert.rejects(admission(expired.client, live), /external wake/i);
  assert.ok(!expired.operations.includes('INSERT'));
});

test('later Worker slots can claim at their own start and finish after the admission window', async () => {
  const wake = {
    ...worker, DAILY_CRON: '17 14 * * *', SCHEDULED_AT: '2026-12-17T14:18:00.000Z',
    CREATED_AT: '2026-12-17T14:18:00Z',
  };
  assert.equal((await admission(db({ at: wake.CREATED_AT }).client, wake)).admitted, true);
  const manifest = { run_id: wake.GITHUB_RUN_ID, commit: wake.GITHUB_SHA, chain: 'sepolia' };
  const active = { manifest, version: digest(manifest) };
  const close = db({ at: '2026-12-17T15:19:00Z', active });
  assert.equal(await finish(close.client, wake, true), 'published');
});

test('one claimant, no silent retry after a failed, incomplete or unrecognized publication', async () => {
  const a = db();
  assert.equal((await admission(a.client, env)).admitted, true);
  assert.equal(a.operations.at(-1), 'COMMIT');
  assert.equal((await admission(db({ duplicate: 'published' }).client, env)).admitted, false);
  for (const options of [{duplicate:'started'}, {duplicate:'failed'}, {prior:true}]) {
    const b = db(options);
    await assert.rejects(admission(b.client, env));
    assert.equal(b.operations.at(-1), 'ROLLBACK');
  }
});

test('reserve a full workflow timeout before UTC midnight without blocking a verified skip', async () => {
  const timeout = Number(workflow.match(/^    timeout-minutes: (\d+)/m)[1]);
  assert.equal(timeout, 86);
  const boundary = Date.parse('2026-12-18T00:00:00Z') - timeout * 60000;
  const late = { at: new Date(boundary).toISOString() };
  const prior = { at: new Date(boundary - 1).toISOString() };
  assert.equal((await admission(db(prior).client, env)).admitted, true);
  const unclaimed = db(late);
  await assert.rejects(admission(unclaimed.client, env), /UTC midnight/);
  assert.ok(!unclaimed.operations.includes('INSERT'));
  assert.equal((await admission(db({ ...late, duplicate: 'published' }).client, env)).admitted, false);
  const unresolved = db({ ...late, duplicate: 'started' });
  await assert.rejects(admission(unresolved.client, env), /UTC midnight/);
  assert.ok(!unresolved.operations.includes('INSERT'));
  assert.equal(unresolved.operations.at(-1), 'ROLLBACK');
  assert.equal(slot(env, late.at).day, '2026-12-17');
});

test('missing completion privileges prevent the first reservation before signing', async () => {
  const a = db({ writable: false });
  await assert.rejects(admission(a.client, env), /privileges/);
  assert.ok(!a.operations.includes('INSERT'));
  assert.equal(a.operations.at(-1), 'ROLLBACK');
});

test('success requires active manifest, correct run, revision and content hash, plus matching outbox', async () => {
  const manifest = { run_id: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA, chain: 'sepolia' };
  const version = digest(manifest);
  assert.equal(await finish(db({ active: { manifest, version } }).client, env, true), 'published');
  await assert.rejects(finish(db({ active: { manifest, version }, changed: 0 }).client, env, true), /Ambiguous/);
  for (const active of [null, {manifest, version:'f'.repeat(64)},
    ...[{...manifest,run_id:'123'},{...manifest,commit:'b'.repeat(40)}].map(m => ({ manifest:m, version:digest(m) }))]) {
    await assert.rejects(finish(db({ active }).client, env, true));
  }
  assert.equal(await finish(db().client, env, false), 'failed');
  await assert.rejects(finish(db({changed:0}).client, env, false));
});

test('the admission and close steps cannot access the signing key, previews bypass both', () => {
  const steps = workflow.split(/^      - name: /m);
  const find = name => steps.find(s => s.startsWith(name));
  const claim = find('Reserve one daily attempt');
  const close = find('Record daily attempt outcome');
  const run = find('Run daily sync');
  assert.ok(claim && close && steps.indexOf(claim) < steps.indexOf(run) && steps.indexOf(run) < steps.indexOf(close));
  for (const s of [claim, close]) assert.doesNotMatch(s, /PRIVATE_KEY|SIGNER|CHAIN_WRITE|SEPOLIA_RPC/);
  assert.match(claim, /if: steps\.gate\.outputs\.live == 'true'\s*$/m);
  for (const binding of [
    'WAKE_SOURCE: ${{ steps.clock.outputs.source }}',
    'SCHEDULED_AT: ${{ steps.clock.outputs.scheduled_at }}',
  ]) {
    const names = steps.filter(step => step.includes(binding)).map(step => step.split(/\r?\n/, 1)[0]);
    assert.deepEqual(names, ['Reserve one daily attempt', 'Record wake evidence']);
  }
  assert.doesNotMatch(workflow, /MANUAL_LIVE|dry_run\s*==\s*'false'/);
  assert.match(run, /if:.*steps\.claim\.outputs\.admitted == 'true'.*steps\.gate\.outputs\.live != 'true'/);
  assert.match(close, /always\(\).*steps\.claim\.outputs\.admitted == 'true'/);
  assert.match(close, /steps\.activate\.outcome == 'success'/);
  assert.match(run, /CHAINALYSIS_CACHE_SHA256: .*vars\.CHAINALYSIS_CACHE_SHA256/);
  assert.ok(workflow.includes('queue: max'));
  const wakes = Array.from(workflow.matchAll(/- cron: '([^']+)'/g), match => match[1]);
  assert.deepEqual(wakes, [
    '17 7 * * *', '17 8 * * *', '17 9 * * *', '17 10 * * *',
    '17 11 * * *', '17 12 * * *', '17 13 * * *', '17 14 * * *',
  ]);
  for (const DAILY_CRON of wakes) {
    assert.equal(slot({ ...env, DAILY_CRON, CREATED_AT: clock }, clock).day, '2026-12-17');
  }
});
