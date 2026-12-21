'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { digest } = require('../src/dailyRelease');
const { admission, finish, slot, inspectPublication, reserveWithReceipt, verifiedPreparation } = require('../scripts/daily-attempt');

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
      assert.equal(args[3], null, 'a started run is never a published receipt');
      const manifest = { chain: 'sepolia', run_id: '12345', commit: 'b'.repeat(40) };
      return { rows: duplicate === 'published'
        ? [{ run_id: manifest.run_id, manifest, version: digest(manifest) }] : [] };
    }
    return { rows: [] };
  } };
  return { client, operations };
}

const prior = { runId: '12345', version: digest({ chain: 'sepolia', run_id: '12345', commit: 'b'.repeat(40) }) };
const fresh = {
  PRECHECK: 'success', FOUND: 'false', PRIOR_RUN_ID: '', PRIOR_VERSION: '',
  REDIS: 'success', REDIS_CONTAINER: 'a'.repeat(64), REDIS_PORT: '32768',
};
const published = {
  PRECHECK: 'success', FOUND: 'true', PRIOR_RUN_ID: prior.runId, PRIOR_VERSION: prior.version,
  REDIS: 'skipped', REDIS_CONTAINER: '', REDIS_PORT: '',
};

test('a confirmed reservation that cannot report its result is closed as failed before signing', async () => {
  for (const file of ['output', 'summary']) {
    const { client, operations } = db();
    const query = client.query;
    const update = [];
    client.query = (sql, args) => {
      if (sql.trimStart().startsWith('UPDATE')) update.push(args);
      return query(sql, args);
    };
    const inputs = { ...env, GITHUB_OUTPUT: 'output', GITHUB_STEP_SUMMARY: 'summary' };
    const writes = [];
    await assert.rejects(reserveWithReceipt(client, inputs, verifiedPreparation(fresh), (target, value) => {
      assert.equal(operations.at(-1), 'COMMIT');
      if (target === file) throw Error('receipt I/O');
      writes.push(value);
    }), /receipt I\/O/);
    assert.deepEqual(writes, file === 'summary' ? ['admitted=true\n'] : []);
    assert.deepEqual(update, [['sepolia', env.GITHUB_RUN_ID, 'failed', null]]);
    assert.deepEqual(operations.filter(k => ['LOCK','INSERT','UPDATE','COMMIT'].includes(k)),
      ['LOCK','INSERT','COMMIT','LOCK','UPDATE','COMMIT']);
  }
});

test('an uncertain commit or duplicate never authorizes a failure update', async () => {
  const lost = db();
  const query = lost.client.query;
  lost.client.query = async (sql, args) => {
    const result = await query(sql, args);
    if (sql === 'COMMIT') throw Error('acknowledgment lost');
    return result;
  };
  await assert.rejects(reserveWithReceipt(lost.client, env, null, () => assert.fail('uncertain output')),
    /acknowledgment lost/);
  assert.ok(!lost.operations.includes('UPDATE'));
  for (const input of [fresh, published]) {
    const seen = db({ duplicate: 'published' });
    await assert.rejects(reserveWithReceipt(seen.client, env, verifiedPreparation(input),
      () => { throw Error('receipt I/O'); }), /receipt I\/O/);
    assert.ok(!seen.operations.includes('UPDATE'));
  }
});

test('a failed close after a lost receipt cannot retry admission or claim success', async () => {
  const { client, operations } = db({ changed: 0 });
  await assert.rejects(reserveWithReceipt(client, env, null, () => { throw Error('receipt I/O'); }),
    /Ambiguous daily attempt/);
  assert.equal(operations.at(-1), 'ROLLBACK');
  assert.equal(operations.filter(k => k === 'INSERT').length, 1);
  assert.equal(operations.filter(k => k === 'UPDATE').length, 1);
});

test('a lost failure-commit response does not repeat the update or the receipt write', async () => {
  const { client, operations } = db();
  const query = client.query;
  let commits = 0;
  let writes = 0;
  client.query = async (sql, args) => {
    const result = await query(sql, args);
    if (sql === 'COMMIT' && ++commits === 2) throw Error('closure acknowledgment lost');
    return result;
  };
  await assert.rejects(reserveWithReceipt(client, env, null, () => {
    writes++;
    throw Error('receipt I/O');
  }), /closure acknowledgment lost/);
  assert.equal(writes, 1);
  assert.equal(commits, 2);
  assert.deepEqual(operations.filter(k => ['INSERT','UPDATE'].includes(k)), ['INSERT','UPDATE']);
});

test('the preliminary read cannot reserve a day or mistake a partial receipt for a publication', async () => {
  for (const state of [undefined, 'failed', 'started', 'published']) {
    const { client, operations } = db({ duplicate: state });
    const query = client.query;
    const statements = [];
    client.query = (sql, args) => { statements.push(sql); return query(sql, args); };
    assert.deepEqual(await inspectPublication(client, env), state === 'published' ? prior : null);
    assert.ok(statements.includes('SET TRANSACTION READ ONLY'));
    assert.ok(!operations.some(k => ['INSERT', 'LOCK', 'UPDATE'].includes(k)));
    assert.equal(operations.at(-1), 'COMMIT');
  }
  await assert.rejects(inspectPublication(db().client, manual), /Unexpected daily run/);
  await assert.rejects(inspectPublication(db({ at: '2026-12-17T08:18:00Z' }).client, worker), /external wake/);
  await assert.rejects(inspectPublication(db({ at: '2026-12-18T00:00:00Z' }).client, env), /creation date/);
  await assert.rejects(inspectPublication(db({ duplicate: 'published' }).client, { ...env, GITHUB_RUN_ID: prior.runId }));
});

test('only a matching locked reread can acknowledge a skip without a prepared Redis instance', async () => {
  const seen = db({ duplicate: 'published' });
  const check = await inspectPublication(seen.client, env);
  assert.equal((await admission(seen.client, env, check)).admitted, false);
  assert.ok(seen.operations.includes('LOCK') && !seen.operations.includes('INSERT'));
  for (const state of [undefined, 'started', 'failed', 'published']) {
    const sample = db({ duplicate: state });
    const proof = state === 'published' ? { ...prior, version: 'f'.repeat(64) } : prior;
    await assert.rejects(admission(sample.client, env, proof));
    assert.ok(!sample.operations.includes('INSERT'));
    assert.equal(sample.operations.at(-1), 'ROLLBACK');
  }
  const changedId = db({ duplicate: 'published' });
  await assert.rejects(admission(changedId.client, env, { ...prior, runId: '321' }));
  const stale = db({ duplicate: 'published', at: '2026-12-17T08:18:00Z' });
  await assert.rejects(admission(stale.client, worker, prior), /external wake/);
  assert.ok(!stale.operations.includes('INSERT'));
  const nowPublished = db({ duplicate: 'published' });
  assert.equal((await admission(nowPublished.client, env, verifiedPreparation(fresh))).admitted, false);
});

test('a prior receipt can only suppress a claim, never supply missing Redis credentials', () => {
  assert.equal(verifiedPreparation(fresh), null);
  assert.deepEqual(verifiedPreparation(published), prior);
  for (const input of [fresh, published]) {
    for (const change of [{ PRECHECK: 'failure' }, { PRECHECK: 'skipped' }, { FOUND: '' }, { REDIS: 'failure' },
      { PRIOR_RUN_ID: '1\nfound=true' }, { PRIOR_VERSION: 'broken' }, { REDIS_CONTAINER: '--all' },
      { REDIS_PORT: '6379/1' }, { REDIS_PORT: '0' }, { REDIS_PORT: '65536' }]) {
      assert.throws(() => verifiedPreparation({ ...input, ...change }));
    }
  }
  for (const key of ['REDIS_PORT', 'REDIS_CONTAINER']) assert.throws(() => verifiedPreparation({ ...fresh, [key]: '' }));
  for (const key of ['PRIOR_VERSION', 'PRIOR_RUN_ID']) assert.throws(() => verifiedPreparation({ ...published, [key]: '' }));
  assert.throws(() => verifiedPreparation({ ...fresh, REDIS: 'skipped' }));
  assert.throws(() => verifiedPreparation({ ...published, REDIS: 'success' }));
  assert.throws(() => verifiedPreparation({ ...published, PRIOR_RUN_ID: '9007199254740992' }));
});

test('both jobs consume the validated local endpoint and only live admission can omit it', () => {
  const weekly = readFileSync(require.resolve('../../.github/workflows/weekly-fatf.yml'), 'utf8');
  for (const yaml of [workflow, weekly]) {
    assert.match(yaml, /REDIS_URL: redis:\/\/127\.0\.0\.1:\$\{\{ steps\.redis\.outputs\.port \}\}/);
    assert.doesNotMatch(yaml, /redis:\/\/127\.0\.0\.1:6379/);
    assert.match(yaml, /REDIS_CONTAINER: \$\{\{ steps\.redis\.outputs\.container \}\}/);
    assert.match(yaml, /REDIS_PORT: \$\{\{ steps\.redis\.outputs\.port \}\}/);
    assert.match(yaml, /CHAIN_WRITE_REDIS_REQUIRED: .*vars\.CHAIN_WRITE_REDIS_REQUIRED/);
  }
  assert.match(weekly, /redis-runner\.cjs start[\s\S]*REDIS_PORT >= 1024 && REDIS_PORT <= 65535[\s\S]*weekly-publish\.js/);
  const steps = workflow.split(/^      - name: /m);
  const claim = steps.find(s => s.startsWith('Reserve one daily attempt'));
  const log = steps.find(s => s.startsWith('Record wake evidence'));
  for (const step of [claim, log]) {
    assert.match(step, /PRECHECK: \$\{\{ steps\.published\.outcome \}\}/);
    assert.match(step, /PRIOR_RUN_ID: \$\{\{ steps\.published\.outputs\.run_id \}\}/);
    assert.match(step, /PRIOR_VERSION: \$\{\{ steps\.published\.outputs\.version \}\}/);
    assert.match(step, /REDIS: \$\{\{ steps\.redis\.outcome \}\}/);
  }
  assert.match(claim, /FOUND: \$\{\{ steps\.published\.outputs\.found \}\}/);
  assert.doesNotMatch(log, /REDIS_PORT|REDIS_CONTAINER/);
});

test('only exact admission and Redis results pass the live guard before any signing step', () => {
  const steps = workflow.split(/^      - name: /m);
  const check = steps.find(s => s.startsWith('Verify the admission result'));
  const pos = name => steps.findIndex(s => s.startsWith(name));
  assert.ok(check && pos('Reserve one daily attempt') < steps.indexOf(check));
  assert.ok(steps.indexOf(check) < pos('Restore/Save data-sync cache'));
  assert.match(check, /if: steps\.gate\.outputs\.live == 'true'/);
  assert.doesNotMatch(check, /secrets\.|PRIVATE_KEY|BACKEND_DATABASE_URL/);
  const code = check.match(/node <<'NODE'\r?\n([\s\S]+?)\r?\n +NODE/)[1];
  for (const [admitted, found, redis, expected] of [
    ['true', 'false', 'success', 0], ['false', 'false', 'success', 0], ['false', 'true', 'skipped', 0],
    ['TrUe', 'false', 'success', 1], ['False', 'true', 'skipped', 1], ['', 'false', 'success', 1],
    ['true', 'true', 'skipped', 1], ['true', 'false', 'failure', 1], ['true', '', 'success', 1],
  ]) {
    const p = require('node:child_process').spawnSync(process.execPath, ['-e', code], {
      env: { ADMITTED: admitted, FOUND: found, REDIS: redis }, encoding: 'utf8',
    });
    assert.equal(p.status, expected);
  }
  for (const name of ['Verify Sepolia finality', 'Record daily attempt outcome']) {
    assert.ok(steps[pos(name)].includes("steps.receipt.outcome == 'success'"));
  }
});

test('a lost claim output preserves a null receipt and makes the workflow fail visibly', () => {
  const command = workflow.match(/node <<'NODE' > data-sync\/logs\/daily-wake.json\r?\n([\s\S]+?)\r?\n +NODE/)[1];
  for (const [claim, admitted, code] of [
    ['success', 'true', 0], ['success', 'false', 0], ['success', '', 1], ['success', 'TRUE', 1],
    ['skipped', '', 0], ['failure', '', 0],
  ]) {
    const p = require('node:child_process').spawnSync(process.execPath, ['-e', command], {
      env: { CLAIM: claim, ADMITTED: admitted }, encoding: 'utf8',
    });
    assert.equal(p.status, code);
    const expected = { true: true, false: false }[admitted] ?? null;
    assert.equal(JSON.parse(p.stdout).admitted, expected);
  }
});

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
  const inspect = find('Check for a completed daily publication');
  const redis = find('Prepare the isolated Redis lock service');
  assert.ok(inspect && steps.indexOf(inspect) < steps.indexOf(redis) && steps.indexOf(redis) < steps.indexOf(claim));
  assert.match(inspect, /if: steps\.gate\.outputs\.live == 'true'\s*$/m);
  assert.match(inspect, /node scripts\/daily-attempt\.js inspect/);
  assert.doesNotMatch(inspect, /PRIVATE_KEY|SIGNER|CHAIN_WRITE|SEPOLIA_RPC/);
  assert.match(redis, /if: steps\.published\.outputs\.found != 'true'\s*$/m);
  assert.doesNotMatch(redis, /BACKEND_DATABASE_URL|secrets\./);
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
    assert.deepEqual(names, ['Check for a completed daily publication', 'Reserve one daily attempt', 'Record wake evidence']);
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
