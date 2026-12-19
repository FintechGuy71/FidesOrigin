'use strict';

// An external scheduler may wake the daily sync only through a
// repository_dispatch event of type daily-wake. Every other property of the
// run — one claim per UTC day, no re-sign after a failure, the signer, the
// finality and activation steps — stays exactly what it is for a schedule.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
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
  assert.match(gate, /PAYLOAD_REHEARSAL/);
  assert.match(gate, /wake=\$wake/);
  assert.match(gate, /live=\$live/);
  assert.match(gate, /rehearsal=\$rehearsal/);

  assert.match(clock, /^        if: steps\.gate\.outputs\.wake == 'true'$/m);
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
  assert.doesNotMatch(evidence, /secrets\.|github\.token|PRIVATE_KEY|DATABASE_URL|toJSON\(/i);
});
