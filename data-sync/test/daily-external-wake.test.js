'use strict';

// An external scheduler may wake the daily sync only through a
// repository_dispatch event of type daily-wake. Every other property of the
// run — one claim per UTC day, no re-sign after a failure, the signer, the
// finality and activation steps — stays exactly what it is for a schedule.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = 'FintechGuy71/FidesOrigin';
const workflow = readFileSync(require.resolve('../../.github/workflows/daily-sanctions-sync.yml'), 'utf8');
const backend = require('../scripts/push-to-backend-db');
const { EXTERNAL_WAKE, isWakeTrigger } = require('../src/dailyWake');
const { isDailySchedule } = require('../src/dailyAdmission');
const { slot, verifyContext } = require('../scripts/daily-attempt');
const { stageBatch } = require('../scripts/stage-chainalysis-batch');
const { checkContext, OWNER, RISK, MERKLE } = require('../src/sepoliaPermissions');
const { approved, wakes, wakeMinutes } = require('../src/dailyWakeSchedule');

const schedule = {
  GITHUB_ACTIONS: 'true',
  GITHUB_REPOSITORY: repo,
  GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: repo + '/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
  GITHUB_EVENT_NAME: 'schedule',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_RUN_ID: '50471056532',
  GITHUB_SHA: 'a'.repeat(40),
  DAILY_CRON: '17 7 * * *',
};
const external = { ...schedule, GITHUB_EVENT_NAME: 'repository_dispatch', DAILY_WAKE_ACTION: EXTERNAL_WAKE };
const config = { chainId: 11155111, riskRegistryAddress: RISK, merkleRegistryAddress: MERKLE };
const created = '2026-12-19T07:17:00Z';
const live = { ...external, WAKE_LIVE: 'true', WAKE_REHEARSAL: 'false', CREATED_AT: '2026-12-19T07:18:01Z' };
const dispatch = {
  action: EXTERNAL_WAKE,
  repository: { full_name: repo },
  client_payload: {
    cron: live.DAILY_CRON, source: 'cloudflare-worker', scheduled_at: '2026-12-19T07:18:00.000Z', rehearsal: false,
  },
};

test('the daily receiver preserves the original Worker time for all eight accepted dispatches', async t => {
  const { default: worker, WORKER_TRIGGER } = await import('../../ops/daily-wake/worker.mjs');
  const { validateWake } = await import('../../ops/daily-wake/validate-wake.mjs');
  let request;
  let now;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    request = JSON.parse(body);
    return { status: 204 };
  });
  for (const { cron, minute } of wakes) {
    const scheduledTime = Date.parse('2026-12-19T00:00:00Z') + (minute + 1) * 60000;
    now = scheduledTime + 1000;
    await worker.scheduled({ cron: WORKER_TRIGGER, scheduledTime }, {
      GITHUB_REPOSITORY: repo, GITHUB_TOKEN: 'test-token',
    });
    const event = { repository: { full_name: repo }, action: request.event_type, client_payload: request.client_payload };
    const env = { ...live, DAILY_CRON: cron, CREATED_AT: new Date(now).toISOString().replace('.000Z', 'Z') };
    assert.deepEqual(validateWake(event, env, now), {
      source: 'cloudflare-worker', scheduled_at: new Date(scheduledTime).toISOString(),
    });
  }
});

test('only the exact dispatch shape, repository, source, and typed mode can pass the receiver', async () => {
  const { validateWake } = await import('../../ops/daily-wake/validate-wake.mjs');
  const now = Date.parse(live.CREATED_AT);
  function reject(event, env = live) {
    assert.throws(() => validateWake(event, env, now), /Unexpected daily/, JSON.stringify({ event, env }));
  }
  for (const change of [
    { action: undefined }, { action: 'screening-watch' }, { action: 'Daily-Wake' },
    { repository: undefined }, { repository: { full_name: 'Example/FidesOrigin' } },
    { client_payload: undefined }, { client_payload: null }, { client_payload: [] },
  ]) reject({ ...dispatch, ...change });
  for (const key of Object.keys(dispatch.client_payload)) {
    const payload = { ...dispatch.client_payload };
    delete payload[key];
    reject({ ...dispatch, client_payload: payload });
  }
  for (const change of [
    { source: 'github-schedule' }, { source: 'Cloudflare-Worker' }, { cron: '17 8 * * *' },
    { cron: '18 7-14 * * *' }, { extra: true }, { rehearsal: null }, { rehearsal: 0 },
    { rehearsal: 'false' }, { rehearsal: 'true' }, { rehearsal: [] }, { rehearsal: true },
  ]) reject({ ...dispatch, client_payload: { ...dispatch.client_payload, ...change } });
  for (const change of [
    { GITHUB_REPOSITORY: 'Example/FidesOrigin' }, { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_REF: 'refs/heads/other' }, { DAILY_WAKE_ACTION: 'other' },
    { WAKE_LIVE: 'false' }, { WAKE_REHEARSAL: 'true' }, { WAKE_REHEARSAL: undefined },
  ]) reject(dispatch, { ...live, ...change });
  const rehearsal = { ...live, WAKE_LIVE: 'false', WAKE_REHEARSAL: 'true' };
  reject({ ...dispatch, client_payload: { ...dispatch.client_payload, rehearsal: true } }, rehearsal);

  for (const mode of [true, false]) {
    const scheduled_at = '2026-12-19T07:17:00.000Z';
    const payload = { cron: live.DAILY_CRON, source: 'manual', scheduled_at, rehearsal: mode };
    assert.deepEqual(validateWake({ ...dispatch, client_payload: payload }, mode ? rehearsal : live, now),
      { source: 'manual', scheduled_at });
    reject({ ...dispatch, client_payload: payload }, mode ? live : rehearsal);
  }
});

test('the dispatch clock binds the exact UTC minute and checks age after queueing and setup', async () => {
  const { validateWake } = await import('../../ops/daily-wake/validate-wake.mjs');
  function reject(event, env = live, now = Date.parse(live.CREATED_AT)) {
    assert.throws(() => validateWake(event, env, now), /Unexpected daily/);
  }
  for (const scheduled_at of [
    '2026-12-18T07:18:00.000Z', '2026-12-20T07:18:00.000Z', '2026-12-19T08:18:00.000Z',
    '2026-12-19T07:17:00.000Z', '2026-12-19T07:18:01.000Z', '2026-12-19T07:18:00.001Z',
    '2026-12-19T07:18:00Z', '2026-12-19T15:18:00.000+08:00', '2026-12-19T07:18:00.000Z\n',
    '2026-11-49T07:18:00.000Z', null, 1,
  ]) reject({ ...dispatch, client_payload: { ...dispatch.client_payload, scheduled_at } });
  for (const CREATED_AT of [
    '2026-12-19T07:17:59Z', '2026-12-19T07:18:02Z', '2026-12-18T07:18:01Z',
    '2026-12-19T07:18:01.000Z', '2026-12-19T07:18:00.123Z', 'invalid', undefined,
  ]) reject(dispatch, { ...live, CREATED_AT });
  reject(dispatch, live, Date.parse('2026-12-20T07:18:01Z'));
  reject(dispatch, live, NaN);
  const workerDeadline = Date.parse('2026-12-19T08:18:00Z');
  assert.doesNotThrow(() => validateWake(dispatch, live, workerDeadline - 1));
  reject(dispatch, live, workerDeadline);
  for (const rehearsal of [true, false]) {
    const env = { ...live, WAKE_REHEARSAL: String(rehearsal), WAKE_LIVE: String(!rehearsal) };
    const manual = { ...dispatch.client_payload, source: 'manual', rehearsal };
    reject({ ...dispatch, client_payload: manual }, env);
    const event = { ...dispatch, client_payload: { ...manual, scheduled_at: '2026-12-19T07:17:00.000Z' } };
    const manualDeadline = Date.parse('2026-12-19T08:17:00Z');
    assert.doesNotThrow(() => validateWake(event, env, manualDeadline - 1));
    reject(event, env, manualDeadline);
  }
});

test('a delayed native schedule keeps its own UTC day and nominal time beyond the external deadline', async () => {
  const { validateWake } = await import('../../ops/daily-wake/validate-wake.mjs');
  const event = { schedule: schedule.DAILY_CRON };
  const env = { ...schedule, CREATED_AT: '2026-12-19T14:03:12Z', WAKE_REHEARSAL: 'false', WAKE_LIVE: 'true' };
  const now = Date.parse('2026-12-19T14:04:00Z');
  assert.deepEqual(validateWake(event, env, now), {
    source: 'github-schedule', scheduled_at: '2026-12-19T07:17:00.000Z',
  });
  for (const change of [
    { CREATED_AT: '2026-12-19T07:16:59Z' }, { CREATED_AT: '2026-12-18T14:03:12Z' },
    { WAKE_REHEARSAL: 'true' }, { WAKE_LIVE: 'false' }, { DAILY_CRON: '17 8 * * *' },
  ]) assert.throws(() => validateWake(event, { ...env, ...change }, now), /Unexpected daily/);
  assert.throws(() => validateWake(dispatch, env, now), /Unexpected daily/);
  assert.throws(() => validateWake(event, env, Date.parse('2026-12-20T00:00:00Z')), /Unexpected daily/);
});

test('the clock command emits validated evidence only and fails closed on malformed input', () => {
  const script = require.resolve('../../ops/daily-wake/validate-wake.mjs');
  const clock = 'data:text/javascript,' + encodeURIComponent('Date.now = () => ' + Date.parse(live.CREATED_AT));
  const check = input => spawnSync(process.execPath, ['--import', clock, script], {
    input, env: live, encoding: 'utf8', timeout: 5000,
  });
  const result = check(JSON.stringify(dispatch));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'source=cloudflare-worker\nscheduled_at=2026-12-19T07:18:00.000Z\n');
  for (const input of ['', '{"private-marker"', JSON.stringify({ ...dispatch, action: 'private-marker' })]) {
    const refused = check(input);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, '');
    assert.match(refused.stderr, /::error::/);
    assert.doesNotMatch(refused.stderr, /private-marker/);
  }
});

test('only the workflow schedule and a daily-wake repository dispatch are wake triggers', () => {
  assert.equal(EXTERNAL_WAKE, 'daily-wake');
  assert.equal(isWakeTrigger(schedule), true);
  assert.equal(isWakeTrigger(external), true);
  for (const change of [
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_EVENT_NAME: 'repository_dispatch' },
    { GITHUB_EVENT_NAME: 'repository_dispatch', DAILY_WAKE_ACTION: 'daily-wake-preview' },
    { GITHUB_EVENT_NAME: 'repository_dispatch', DAILY_WAKE_ACTION: 'Daily-Wake' },
    { GITHUB_EVENT_NAME: 'repository_dispatch', DAILY_WAKE_ACTION: ' daily-wake' },
    { GITHUB_EVENT_NAME: 'repository_dispatch', DAILY_WAKE_ACTION: '' },
    { GITHUB_EVENT_NAME: 'repository_dispatch', DAILY_WAKE_ACTION: undefined },
  ]) assert.equal(isWakeTrigger({ ...schedule, ...change }), false, JSON.stringify(change));
});

test('an external wake is admitted as a daily schedule, with every other context check intact', () => {
  assert.equal(isDailySchedule(schedule), true);
  assert.equal(isDailySchedule(external), true);
  for (const change of [
    { GITHUB_ACTIONS: 'false' },
    { GITHUB_REPOSITORY: 'example/X' },
    { GITHUB_REF: 'refs/heads/topic' },
    { GITHUB_WORKFLOW_REF: 'other' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { DAILY_CRON: '18 7 * * *' },
    { DAILY_CRON: undefined },
    { DAILY_WAKE_ACTION: 'other' },
    { DAILY_WAKE_ACTION: undefined },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
  ]) assert.equal(isDailySchedule({ ...external, ...change }), false, JSON.stringify(change));
});

test('the UTC day, the nominal wake minute and the claim window are identical for an external wake', () => {
  const wake = { ...external, CREATED_AT: created };
  assert.deepEqual(slot(wake, created), { day: '2026-12-19', lagSeconds: 0 });
  assert.deepEqual(slot({ ...schedule, CREATED_AT: created }, created), { day: '2026-12-19', lagSeconds: 0 });
  // An external scheduler can never publish before the nominal wake minute,
  // which would shorten the next day's 26 hour evidence window.
  assert.throws(() => slot({ ...wake, CREATED_AT: '2026-12-19T07:16:59Z' }, created), /Outside the daily window/);
  for (const change of [
    { DAILY_WAKE_ACTION: 'other' },
    { DAILY_WAKE_ACTION: undefined },
    { DAILY_CRON: '18 7 * * *' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
  ]) assert.throws(() => slot({ ...wake, ...change }, created), /Unexpected daily run/, JSON.stringify(change));
});

test('every approved external wake shares the 07:17 publication target and cannot run early', () => {
  for (const wake of wakes) {
    const nominal = new Date(Date.parse('2026-12-19T00:00:00Z') + wake.minute * 60000).toISOString();
    const early = new Date(Date.parse(nominal) - 1000).toISOString();
    const env = { ...external, DAILY_CRON: wake.cron, CREATED_AT: nominal };
    assert.equal(approved.has(wake.cron), true);
    assert.equal(wakeMinutes.get(wake.cron), wake.minute);
    assert.deepEqual(slot(env, nominal), {
      day: '2026-12-19',
      lagSeconds: (wake.minute - wakeMinutes.get('17 7 * * *')) * 60,
    });
    assert.throws(() => slot({ ...env, CREATED_AT: early }, nominal), /Outside the daily window/);
  }
});

test('the Chainalysis staging step accepts an external wake and refuses every other trigger', () => {
  const live = { ...external, BATCH_ADMITTED: 'true', DRY_RUN: 'false' };
  assert.equal(stageBatch(live), 'missing');
  assert.equal(stageBatch({ ...live, GITHUB_EVENT_NAME: 'schedule' }), 'missing');
  for (const change of [
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { DAILY_WAKE_ACTION: 'other' },
    { DAILY_WAKE_ACTION: undefined },
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_REF: 'refs/heads/topic' },
    { BATCH_ADMITTED: 'false' },
    { DRY_RUN: 'true' },
  ]) assert.equal(stageBatch({ ...live, ...change }), 'invalid', JSON.stringify(change));
});

test('the Sepolia signing policy accepts an external wake context and nothing else', () => {
  assert.doesNotThrow(() => checkContext(external, config, OWNER));
  assert.doesNotThrow(() => checkContext(schedule, config, OWNER));
  for (const change of [
    { DAILY_WAKE_ACTION: 'other' },
    { DAILY_WAKE_ACTION: undefined },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { DAILY_CRON: '18 7 * * *' },
  ]) assert.throws(() => checkContext({ ...external, ...change }, config, OWNER), /Sepolia daily sync refused/);
});

test('a rehearsal verifies the live context without a database, a claim or a step output', t => {
  const reads = t.mock.method(backend, 'withBackend', async () => {
    throw Error('a rehearsal must never open the backend database');
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'daily-wake-context-'));
  const output = path.join(dir, 'github-output');
  const summary = path.join(dir, 'summary');
  const env = { ...external, CREATED_AT: created, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary };

  assert.deepEqual(verifyContext(env, new Date(created)), { day: '2026-12-19', lagSeconds: 0 });
  assert.deepEqual(verifyContext({ ...schedule, CREATED_AT: created }, new Date(created)),
    { day: '2026-12-19', lagSeconds: 0 });
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(existsSync(output), false);
  assert.equal(existsSync(summary), false);

  for (const change of [
    { DAILY_WAKE_ACTION: 'other' },
    { DAILY_WAKE_ACTION: undefined },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { DAILY_CRON: '18 7 * * *' },
    { CREATED_AT: '2026-12-19T07:16:59Z' },
    { CREATED_AT: undefined },
  ]) assert.throws(() => verifyContext({ ...env, ...change }, new Date(created)), undefined, JSON.stringify(change));
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(existsSync(output), false);
});

test('the verify-context command refuses an unknown wake without touching the database or the outputs', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'daily-wake-cli-'));
  const output = path.join(dir, 'github-output');
  const env = { ...process.env, ...external, DAILY_WAKE_ACTION: 'other', CREATED_AT: created, GITHUB_OUTPUT: output };
  delete env.BACKEND_DATABASE_URL;
  delete env.GITHUB_STEP_SUMMARY;
  const script = require.resolve('../scripts/daily-attempt');
  assert.throws(() => execFileSync(process.execPath, [script, 'verify-context'], { env, encoding: 'utf8' }),
    error => error.status === 1);
  assert.equal(existsSync(output), false);
});

test('the daily workflow accepts a daily-wake repository dispatch and gates every secret on a live claim', () => {
  assert.match(workflow, /repository_dispatch:\s+types: \[daily-wake\]/);
  assert.deepEqual([...workflow.matchAll(/- cron: '([^']+)'/g)].map(m => m[1]),
    wakes.map(wake => wake.cron));
  const jobs = workflow.split(/^  sync:$/m);
  const start = jobs[1].split('runs-on:')[0].replace(/\s+/g, ' ');
  assert.ok(start.includes("github.event_name == 'repository_dispatch' && github.event.action == 'daily-wake' && github.run_attempt == '1'"));
  assert.ok(start.includes("(github.event_name == 'schedule' && github.run_attempt == '1')"));
  assert.ok(start.includes("(github.event_name == 'workflow_dispatch' && inputs.dry_run == true)"));
  assert.ok(workflow.includes("DAILY_CRON: ${{ github.event.schedule || github.event.client_payload.cron || '' }}"));
  assert.ok(workflow.includes('DAILY_WAKE_ACTION: ${{ github.event.action }}'));

  const steps = workflow.split(/^  sync:$/m)[1].split(/^      - name: /m);
  const find = name => steps.find(s => s.startsWith(name));
  const gateStep = find('Validate wake trigger');
  const gate = gateStep.split(/\n      - /)[0];
  const clock = find('Verify live run creation time');
  const context = find('Verify the wake context without a claim');
  const claim = find('Reserve one daily attempt');
  const run = find('Run daily sync');
  assert.ok(gate && clock && context && claim && run);
  assert.equal(steps.indexOf(gateStep), 1, 'the gate must be the first step of the sync job');
  assert.ok(steps.indexOf(clock) < steps.indexOf(context));
  assert.ok(steps.indexOf(context) < steps.indexOf(claim));
  assert.doesNotMatch(gate, /secrets\.|github\.token|uses:/);
  assert.match(gate, /id: gate/);
  assert.match(gate, /repository_dispatch/);
  assert.match(gate, /'daily-wake'/);
  for (const wake of wakes) assert.ok(gate.includes("'" + wake.cron + "'"), wake.cron);
  for (const cron of ['41 7 * * *', '23 8 * * *', '18 7 * * *']) {
    assert.equal(gate.includes("'" + cron + "'"), false, cron);
  }
  assert.ok(gate.includes('PAYLOAD_REHEARSAL: ${{ toJSON(github.event.client_payload.rehearsal) }}'));
  assert.ok(gate.includes('PAYLOAD_SOURCE: ${{ github.event.client_payload.source }}'));
  assert.ok(gate.includes('PAYLOAD_SCHEDULED_AT: ${{ github.event.client_payload.scheduled_at }}'));
  assert.ok(gate.includes('EVENT_REPOSITORY: ${{ github.event.repository.full_name }}'));
  assert.doesNotMatch(gate, /''\|true\|false/);
  assert.match(gate, /wake=\$wake/);
  assert.match(gate, /live=\$live/);
  assert.match(gate, /rehearsal=\$rehearsal/);

  assert.match(clock, /^        if: steps\.gate\.outputs\.wake == 'true'$/m);
  assert.ok(clock.includes('WAKE_REHEARSAL: ${{ steps.gate.outputs.rehearsal }}'));
  assert.ok(clock.includes('WAKE_LIVE: ${{ steps.gate.outputs.live }}'));
  assert.ok(clock.includes('CREATED_AT="$created" node ops/daily-wake/validate-wake.mjs < "$GITHUB_EVENT_PATH"'));
  assert.doesNotMatch(clock, /continue-on-error|secrets\.|BACKEND_DATABASE_URL/);
  assert.match(context, /^        if: steps\.gate\.outputs\.rehearsal == 'true'$/m);
  assert.match(context, /node scripts\/daily-attempt\.js verify-context/);
  assert.doesNotMatch(context, /secrets\.|BACKEND_DATABASE_URL/);
  assert.match(claim, /^        if: steps\.gate\.outputs\.live == 'true'$/m);

  const live = "steps.gate.outputs.live == 'true' && steps.claim.outputs.admitted == 'true'";
  for (const step of [find('Restore/Save data-sync cache'), find('Run data-sync tests'), run]) {
    assert.equal(step.match(/^        if: (.+)$/m)[1], '(' + live + ') || steps.gate.outputs.live != \'true\'');
  }
  assert.ok(find('Restore/Save data-sync cache').includes(
    "steps.gate.outputs.live == 'true' && 'sanctions-cache' || 'sanctions-preview'"));
  assert.ok(run.includes("DRY_RUN: ${{ steps.gate.outputs.live != 'true' || steps.claim.outputs.admitted != 'true' }}"));
  for (const step of [find('Check live dependencies'), find('Verify Sepolia finality'),
    find('Activate the finalized daily release'), find('Record daily attempt outcome')]) {
    assert.ok(step.includes(live), step.slice(0, 80));
  }
  assert.ok(find('Stage optional Chainalysis batch').includes(live));

  const evidence = find('Record wake evidence');
  assert.ok(evidence);
  assert.match(evidence, /steps\.gate\.outputs\.wake == 'true'/);
  assert.match(evidence, /TRIGGER: \$\{\{ github\.event_name \}\}/);
  assert.match(evidence, /ACTION: \$\{\{ github\.event\.action \}\}/);
  assert.match(evidence, /REHEARSAL: \$\{\{ steps\.gate\.outputs\.rehearsal \}\}/);
  assert.ok(evidence.includes('WAKE_SOURCE: ${{ steps.clock.outputs.source }}'));
  assert.ok(evidence.includes('SCHEDULED_AT: ${{ steps.clock.outputs.scheduled_at }}'));
  assert.ok(evidence.includes('source: e.WAKE_SOURCE || null'));
  assert.ok(evidence.includes('scheduled_at: e.SCHEDULED_AT || null'));
  assert.doesNotMatch(evidence, /secrets\.|github\.token|PRIVATE_KEY|DATABASE_URL|toJSON\(/i);
});
