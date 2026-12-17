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

test('late schedule reports lag against 07:17 UTC, never borrows the next day', () => {
  assert.deepEqual(slot(scheduled, clock), { day: '2026-12-17', lagSeconds: 25523 });
  assert.deepEqual(slot(scheduled, '2026-12-17T07:17:00Z'), { day: '2026-12-17', lagSeconds: 0 });
  for (const t of ['2026-12-17T07:16:59Z','2026-12-18T02:00:00Z','2026-12-18T07:18:00Z','invalid']) {
    assert.throws(() => slot(scheduled, t));
  }
  for (const CREATED_AT of ['', '2026-12-17T07:16:59Z', '2026-12-17T16:00:00Z']) {
    assert.throws(() => slot({ ...env, CREATED_AT }, clock));
  }
  assert.deepEqual(slot(manual, clock), { day: null, lagSeconds: null });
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

function db({ duplicate, active, changed = 1, prior = false, writable = true } = {}) {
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
    if (sql.includes('clock_timestamp()')) return { rows: [{ stamp: new Date(clock) }] };
    if (key === 'INSERT') {
      assert.deepEqual(args, ['sepolia', env.GITHUB_RUN_ID, '2026-12-17', '2026-12-17', new Date(clock)]);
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
    if (sql.includes('FROM daily_sync_attempts')) return { rows: duplicate === 'published' ? [{ status: duplicate }] : [] };
    if (sql.includes('JOIN daily_sync_outbox')) return { rows: active ? [active] : [] };
    return { rows: [] };
  } };
  return { client, operations };
}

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
  assert.match(claim, /github.event.inputs.dry_run == 'false'/);
  assert.match(run, /if:.*steps\.claim\.outputs\.admitted == 'true'.*inputs\.dry_run == true/);
  assert.match(close, /always\(\).*steps\.claim\.outputs\.admitted == 'true'/);
  assert.match(close, /steps\.activate\.outcome == 'success'/);
  assert.match(run, /CHAINALYSIS_CACHE_SHA256: .*vars\.CHAINALYSIS_CACHE_SHA256/);
  assert.ok(workflow.includes('queue: max'));
  for (const [, cron] of workflow.matchAll(/- cron: '([^']+)'/g)) assert.ok(slot({ ...env, DAILY_CRON: cron }, clock).day);
});
