'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildDay, rolling, weeklyEvidence, dailyEvidence, boundary, trustedRun } = require('./acceptance-ledger.cjs');
const { fingerprint } = require('./screening-observations.cjs');

const day = '2026-12-21', now = Date.parse(day + 'T09:18:00Z'), next = now + 86400000;
const run = { id: 41, head_sha: 'a'.repeat(40), created_at: day + 'T07:18:58Z', run_attempt: 1,
  head_branch: 'main', repository: { full_name: 'FintechGuy71/FidesOrigin' },
  path: '.github/workflows/daily-sanctions-sync.yml', event: 'repository_dispatch',
  status: 'completed', conclusion: 'success', updated_at: day + 'T07:23:00Z' };
const wake = {
  run_id: '41', trigger: 'repository_dispatch', source: 'cloudflare-worker', scheduled_at: day + 'T07:18:00.000Z',
  created_at: run.created_at, action: 'daily-wake', cron: '17 7 * * *', rehearsal: false, wake: true,
  gate: 'success', clock: 'success', admitted: true, claim: 'success', tests: 'success',
  preflight: 'success', sync: 'success', finality: 'success', activate: 'success', finish: 'success',
};
const release = {
  chain_id: 11155111, schema: 'fidesorigin.daily.v1', run_id: '41', commit: run.head_sha,
  version: 'b'.repeat(64), root: '0x' + 'c'.repeat(64), status: 'active', complete: true, runtime_verified: true,
  snapshot: { block_number: 1234, block_hash: '0x' + 'd'.repeat(64) },
  evidence_at: day + 'T07:21:00.000Z', expires_at: '2026-12-22T09:20:59.000Z',
};
const sync = { dryRun: false, chainalysisCache: { status: 'missing', gap: true, eligible: 144 } };
const fp = fingerprint({ snapshot: release.version, block: release.snapshot.block_number, blockHash: release.snapshot.block_hash,
  root: release.root, evidenceMs: Date.parse(release.evidence_at), expiryMs: Date.parse(release.expires_at) });
const probe = { needsReview: false, complete: true, coveragePercent: 100, slots: [51,52].map(runId =>
  ({ state: 'observed', signal: 'current', releaseFingerprint: fp, runId })) };
const checkpoint = { runId: '42', sha: run.head_sha, week: day, plan: 'a'.repeat(64), verification: {} };
const weekly = { ...run, id: 42, event: 'schedule', path: '.github/workflows/weekly-fatf.yml' };
const preview = { inputs: 127, changed: 0, unresolved: 50, batches: [] };

function fixture() {
  return { day, probe: structuredClone(probe), attempts: [dailyEvidence(run, wake, release, sync)],
    audits: [{ runId: 43, status: 'success' }], weeks: [weeklyEvidence(weekly, checkpoint, preview)] };
}

test('daily proof covers admission, terminal steps, natural source, public identity and optional coverage separately', () => {
  const input = fixture();
  const result = buildDay(input, next);
  assert.equal(result.state, 'accepted');
  assert.equal(result.releaseFingerprint, fp);
  assert.equal(result.chainalysis.gap, true);
  assert.equal(result.chainalysis.eligible, 144);
  assert.equal(buildDay(input, now).state, 'observing');
  for (const patch of [{ run_id: '40' }, { created_at: 'yesterday' }, { trigger: 'workflow_dispatch' },
    { gate: 'failure' }, { claim: 'skipped' }, { finality: 'skipped' }, { finish: 'failure' }, { admitted: null },
    { scheduled_at: '2026-12-20T07:18:00.000Z' }, { source: 'other' }, { rehearsal: 'false' }]) {
    assert.throws(() => dailyEvidence(run, { ...wake, ...patch }, release, sync));
  }
  for (const patch of [{ chain_id: 1 }, { commit: 'e'.repeat(40) }, { status: 'pending' },
    { runtime_verified: false }, { snapshot: null }, { evidence_at: '2026-12-20T07:22:00Z' }]) {
    assert.throws(() => dailyEvidence(run, wake, { ...release, ...patch }, sync));
  }
  const unused = { ...wake, admitted: false, tests: 'skipped', preflight: 'skipped', sync: 'skipped',
    finality: 'skipped', activate: 'skipped', finish: 'skipped' };
  assert.equal(dailyEvidence(run, unused).status, 'duplicate');
  assert.throws(() => dailyEvidence(run, { ...unused, sync: 'success' }));
  assert.throws(() => dailyEvidence(run, wake, release, { ...sync, dryRun: true }));
});

test('manual, unclosed, failed and contradictory records cannot create an accepted day', () => {
  for (const change of [i => i.attempts.push({ ...i.attempts[0], runId: 50 }), i => i.attempts.splice(0),
    i => { i.attempts[0].source = 'manual'; }, i => { i.attempts.push({ status: 'unknown', runId: 45 }); },
    i => { i.probe.needsReview = true; }, i => { i.probe.slots[0].releaseFingerprint = 'e'.repeat(64); },
    i => { i.audits = []; }, i => { i.weeks = []; }, i => { i.weeks[0].status = 'failure'; }]) {
    const input = fixture();
    change(input);
    assert.equal(buildDay(input, next).state, 'review');
  }
  const input = fixture();
  input.weeks = []; input.audits = [];
  assert.equal(buildDay(input, now).state, 'observing');
  assert.throws(() => buildDay(input, now - 86400000));
});

test('only an authenticated first scheduled weekly checkpoint counts and changed batches require complete indexing', () => {
  assert.equal(weeklyEvidence(weekly, checkpoint, preview).status, 'no-change');
  for (const patch of [{ event: 'push' }, { run_attempt: 2 }, { conclusion: 'failure' }, { id: 43 }]) {
    assert.throws(() => weeklyEvidence({ ...weekly, ...patch }, checkpoint, preview));
  }
  assert.throws(() => weeklyEvidence(weekly, { ...checkpoint, week: '2026-12-14' }, preview));
  const changed = { ...preview, changed: 2, batches: [{}] };
  const final = { chainId: 11155111, complete: true, remaining: 0, indexed: 2, errors: [], verified: [{}] };
  assert.equal(weeklyEvidence(weekly, checkpoint, changed, final).status, 'finalized');
  for (const patch of [{ remaining: 1 }, { indexed: 1 }, { complete: false }, { errors: ['failed'] }, { verified: [] }]) {
    assert.throws(() => weeklyEvidence(weekly, checkpoint, changed, { ...final, ...patch }));
  }
  assert.throws(() => weeklyEvidence(weekly, checkpoint, changed));
  assert.throws(() => weeklyEvidence(weekly, checkpoint, preview, final));
});

test('rolling evidence never backfills missing days, counts live partial days or accepts duplicate dates', () => {
  const accepted = buildDay(fixture(), next);
  const today = buildDay(fixture(), now);
  const first = rolling(day, [today]);
  assert.equal(first.days.length, 1);
  assert.equal(first.consecutive, 0);
  assert.equal(first.passed, false);
  const rows = Array.from({ length: 31 }, (_, i) => ({ ...accepted, day: new Date(now + 86400000*i).toISOString().slice(0,10) }));
  const last = rows.at(-1).day;
  const full = rolling(last, rows);
  assert.equal(full.days.length, 30);
  assert.equal(full.consecutive, 30);
  assert.equal(full.passed, true);
  const partial = rolling(last, rows.filter((_, i) => i !== 24));
  assert.equal(partial.days[23].state, 'unobserved');
  assert.equal(partial.consecutive, 6);
  assert.equal(partial.passed, false);
  assert.throws(() => rolling(last, [...rows,rows.at(-1)]));
});

test('the deadline gate validates the original event and never accepts a replay, a fork or write authority', () => {
  const at = Date.parse(day + 'T08:47:01Z');
  const event = { action: 'screening-watch', client_payload: {
    source: 'cloudflare-worker', scheduled_at: day + 'T08:47:00.000Z', cron: '47 8 * * *',
  } };
  assert.equal(boundary('repository_dispatch', event, at), 'first');
  assert.throws(() => boundary('repository_dispatch', event, now));
  assert.throws(() => boundary('repository_dispatch', { ...event, action: 'daily-wake' }, at));
  assert.equal(boundary('schedule', { schedule: '17 9 * * *' }, now), 'both');
  assert.throws(() => boundary('schedule', { schedule: '17 9 * * *' }, at));
  for (const patch of [{ head_branch: 'pr' }, { repository: { full_name: 'fake/repo' } },
    { event: 'workflow_dispatch' }, { run_attempt: 2 }, { head_sha: '' }, { path: 'other' }]) {
    assert.throws(() => trustedRun({ ...run, ...patch }, 'daily-sanctions-sync'));
  }
  const yaml = fs.readFileSync(require.resolve('../.github/workflows/screening-acceptance.yml'), 'utf8');
  assert.doesNotMatch(yaml, /secrets\.|: write|workflow_dispatch|pull_request|DEPLOYER|DATABASE_URL/);
  assert.match(yaml, /actions: read/);
  assert.match(yaml, /retention-days: 35/);
  assert.match(yaml, /if: always\(\)/);
  for (const line of yaml.match(/uses: .*/g)) assert.match(line, /@[a-f0-9]{40}(?:\s|$)/);
});

test('the collector trusts only its own main runs, checks inventory completeness and never forwards auth to storage', async () => {
  const { reader } = require('./collect-acceptance.cjs');
  const responses = [];
  const calls = [];
  const request = async (url, opts) => { calls.push({ url, opts }); return responses.shift(); };
  const client = reader('unit-test', request);
  const page = (runs, count = runs.length) => Response.json({ total_count: count, workflow_runs: runs });
  responses.push(page([run]));
  assert.deepEqual((await client.runs('daily-sanctions-sync', day, day)).map(r => r.id), [41]);
  responses.push(page([run], 3));
  await assert.rejects(client.runs('daily-sanctions-sync', day, day));
  responses.push(page([run,run]));
  await assert.rejects(client.runs('daily-sanctions-sync', day, day));
  const metadata = { id: 712, size_in_bytes: 3, name: 'screening-observation-41-1',
    expired: false, digest: 'sha256:' + '0'.repeat(64), workflow_run: { id: 41, head_sha: run.head_sha } };
  const m = () => Response.json({ total_count: 1, artifacts: [metadata] });
  responses.push(m(), Response.redirect('https://example.invalid/artifact', 302));
  await assert.rejects(client.artifact(run, metadata.name, ['screening-observation.json']));
  assert.ok(calls.every(c => c.url.startsWith('https://api.github.com/repos/FintechGuy71/FidesOrigin/actions/')));
  responses.push(m(), Response.redirect('https://unit.blob.core.windows.net/test', 302), new Response('abc'));
  await assert.rejects(client.artifact(run, metadata.name, ['screening-observation.json']), /digest/);
  assert.equal(calls.at(-1).opts.headers?.Authorization, undefined);
  assert.ok(calls.every(c => c.opts.redirect === 'manual'));
});

test('first horizon cannot credit a second-slot run and a bad download leaves a missing-sample receipt', async () => {
  const { collectWindow } = require('./collect-acceptance.cjs');
  const first = { ...run, path: '.github/workflows/screening-freshness.yml' };
  const client = { runs: async () => [first, { ...first, id: 42, created_at: day + 'T08:47:03Z' }],
    artifact: async () => { throw Error('private error must be suppressed'); } };
  const result = await collectWindow(client, day, now, true);
  assert.equal(result.expected, 1);
  assert.equal(result.coveragePercent, 0);
  assert.equal(result.exceptions.length, 1);
  assert.equal(result.exceptions[0].issue, 'missing-sample');
  assert.doesNotMatch(JSON.stringify(result), /private error/);
});

test('rolling history uses a dated, finalized record and preserves missing and contradictory reports', async () => {
  const { history } = require('./collect-acceptance.cjs');
  const dayOne = buildDay(fixture(), next);
  const gate = { ...run, id: 77, created_at: '2026-12-22T09:17:10Z', updated_at: '2026-12-22T09:17:31Z',
    display_title: 'Screening deadline 17 9 * * *', path: '.github/workflows/screening-acceptance.yml' };
  const client = { runs: async () => [gate], artifact: async () => ({ digest: 'sha256:'+'f'.repeat(64),
    data: () => ({ runId: String(gate.id), sha: gate.head_sha, closed: dayOne }) }) };
  const rows = await history(client, '2026-12-23');
  assert.equal(rows[0].state, 'accepted');
  assert.equal(rows[0].evidenceRun, 77);
  assert.equal(rows[0].day, '2026-12-21');
  assert.equal((await history(client,'2026-12-22')).length, 0);
  dayOne.state = 'observing';
  assert.equal((await history(client,'2026-12-23')).length, 0);
  dayOne.state = 'accepted';
  dayOne.probe.needsReview = true;
  assert.equal((await history(client,'2026-12-23')).length, 0);
  dayOne.probe.needsReview = false;
  dayOne.day = '2026-12-20';
  assert.equal((await history(client,'2026-12-23')).length, 0);
});

test('in-flight backups do not invalidate the first activation until the UTC day closes', () => {
  const v = fixture();
  v.attempts.push({ runId: 52, status: 'in-progress' });
  v.weeks = [{ runId: 53, status: 'in-progress' }];
  v.audits = [{ runId: 54, status: 'in-progress' }];
  assert.equal(buildDay(v, now).state, 'observing');
  assert.deepEqual(buildDay(v, next).issues, ['daily-attempt','integrity','weekly']);
  v.attempts.shift();
  assert.ok(buildDay(v, now).issues.includes('daily-attempt'));
});

test('two independent closes that disagree stay reviewable in either inventory order', async () => {
  const { history } = require('./collect-acceptance.cjs');
  const accepted = buildDay(fixture(), next);
  const review = buildDay({ ...fixture(), audits: [] }, next);
  const gate = { ...run, id: 77, created_at: '2026-12-22T09:17:10Z', updated_at: '2026-12-22T09:17:31Z',
    display_title: 'Screening deadline 17 9 * * *', path: '.github/workflows/screening-acceptance.yml' };
  const runs = [gate, { ...gate, id: 78, event: 'schedule' }];
  const client = { runs: async () => runs, artifact: async run => ({ digest: 'sha256:' + 'e'.repeat(64),
    data: () => ({ runId: String(run.id), sha: run.head_sha, closed: run.id === 77 ? accepted : review }) }) };
  const forward = await history(client, '2026-12-23');
  runs.reverse();
  const reverse = await history(client, '2026-12-23');
  assert.equal(forward[0].state, 'review');
  assert.deepEqual(reverse, forward);
  assert.equal(forward[0].receipts.length, 2);
  assert.ok(forward[0].issues.includes('conflicting-closes'));
  assert.equal(rolling(day, forward).consecutive, 0);
});

test('an in-flight backup never fills a missing slot and only waits for final review if the primary is proven', async () => {
  const { collectWindow } = require('./collect-acceptance.cjs');
  const native = { ...run, path: '.github/workflows/screening-freshness.yml',
    event: 'schedule', created_at: day + 'T07:53:01Z', updated_at: day + 'T07:53:21Z' };
  const pending = { ...native, id: 43, status: 'in_progress', conclusion: null, event: 'repository_dispatch' };
  const record = {
    schema: 'screening-probe.v1', id: require('node:crypto').randomUUID(), at: day + 'T07:53:05.000Z',
    readings: ['fidesorigin.com', 'fidesorigin-api.vercel.app'].flatMap(path =>
      ['screen','transfer'].map(operation => ({ path, operation, cache: 'MISS', ms: 25, ageSeconds: 80 }))),
    protocolReady: true, releaseReady: true, window: { state: 'current', secondsRemaining: 82000 },
    watch: { runId: '41', sha: native.head_sha, cron: '53 7 * * *', finishedAt: day + 'T07:53:10.000Z' },
  };
  const client = { runs: async () => [native], artifact: async () => ({
    files: { 'screening-observation.json': Buffer.from(JSON.stringify(record)) },
  }) };
  assert.equal((await collectWindow(client,day,now,true)).needsReview, true);
  record.releaseFingerprint = fp;
  client.runs = async () => [native, pending];
  const covered = await collectWindow(client,day,now,true);
  assert.equal(covered.needsReview,false);
  assert.deepEqual(covered.pendingRuns,[43]);
  assert.equal((await collectWindow(client,day,next,true)).needsReview,true);
  client.runs = async () => [pending];
  assert.equal((await collectWindow(client,day,now,true)).needsReview,true);
});

test('an unrelated rerun does not poison a month of historical closes or count as first evidence', async () => {
  const { reader } = require('./collect-acceptance.cjs');
  const old = { ...run, run_attempt: 2, path: '.github/workflows/screening-acceptance.yml' };
  const client = reader('unit-test', async () => Response.json({ total_count: 1, workflow_runs: [old] }));
  assert.deepEqual(await client.runs('screening-acceptance',day,day), []);
});
