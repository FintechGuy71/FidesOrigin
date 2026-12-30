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
const { weeklyFixture } = require('./weekly-acceptance.test.cjs');
const { checkpoint, preview } = weeklyFixture();
const weekly = { ...run, id: 42, event: 'schedule', path: '.github/workflows/weekly-fatf.yml',
  created_at: day + 'T03:17:08Z', updated_at: day + 'T04:05:24Z' };

function deadlineReceipts(date = day) {
  return [['first','08:47',61], ['both','09:17',62]].map(([scope,clock,id]) => ({
    scope, runId: id, trigger: 'repository_dispatch', sha: run.head_sha,
    createdAt: date + 'T' + clock + ':01Z', capturedAt: date + 'T' + clock + ':11.000Z',
    completedAt: date + 'T' + clock + ':21Z', digest: 'sha256:' + '7'.repeat(64), releaseFingerprint: fp,
  }));
}

test('a closed day needs two on-time deadline receipts, even when both underlying samples passed', () => {
  const input = fixture();
  assert.equal(buildDay(input,next).state, 'accepted');
  const receipts = deadlineReceipts();
  for (const deadlines of [undefined, [], receipts.slice(1), [...receipts, receipts[0]],
    [{ ...receipts[0], completedAt: day + 'T09:17:00Z' }, receipts[1]],
    [receipts[0], { ...receipts[1], completedAt: day + 'T10:17:00Z' }],
    [{ ...receipts[0], capturedAt: day + 'T08:47:00.000Z' }, receipts[1]],
    [receipts[0], { ...receipts[1], releaseFingerprint: 'a'.repeat(64) }]]) {
    assert.ok(buildDay({ ...input, deadlines },next).issues.includes('deadline'));
  }
  const late = { ...receipts[0], runId: 98, trigger: 'schedule', createdAt: day + 'T14:01:00Z',
    capturedAt: day + 'T14:01:10.000Z', completedAt: day + 'T14:01:25Z' };
  assert.equal(buildDay({ ...input, deadlines: [...receipts,late] },next).state, 'accepted');
  assert.equal(buildDay({ ...input, deadlines: [late,receipts[1]] },next).state, 'review');
  const conflict = { ...late, releaseFingerprint: 'b'.repeat(64) };
  assert.equal(buildDay({ ...input, deadlines: [...receipts, conflict] },next).state, 'review');
});

test('deadline evidence binds original run, immutable artifact, completion, coverage and release', async () => {
  const { readDeadlines } = require('./screening-deadlines.cjs');
  const sample = deadlineReceipts()[0];
  const r = { ...run, id: sample.runId, path: '.github/workflows/screening-acceptance.yml',
    created_at: sample.createdAt, updated_at: sample.completedAt, display_title: 'Screening deadline 47 8 * * *' };
  const doc = { day, runId: String(r.id), sha: r.head_sha, capturedAt: sample.capturedAt,
    probe: { ...probe, slots: [probe.slots[0]] } };
  let first = doc, list = [r];
  const client = { runs: async () => list, artifact: async (_,name,files) => {
    assert.equal(name,'screening-acceptance-61-1');
    assert.ok(files.includes('first-window.json'));
    return { digest: sample.digest, data: () => first };
  } };
  const read = () => readDeadlines(client, day, true);
  assert.deepEqual(await read(),[sample]);
  for (const patch of [{ sha: 'e'.repeat(40) }, { runId: '62' }, { day: '2026-12-20' },
    { probe }, { probe: { ...doc.probe, complete: false } }, { probe: { ...doc.probe, needsReview: true } }]) {
    first = { ...doc, ...patch };
    assert.deepEqual(await read(), [{ scope: 'first', runId: r.id, invalid: true }]);
  }
  list = [{ ...r, display_title: 'Screening deadline 53 7 * * *', conclusion: 'skipped' }];
  assert.deepEqual(await read(), []);
});

function auditRow(date = day) {
  return {
    runId: 43, status: 'success', trigger: 'schedule', attempt: 1, sha: run.head_sha,
    createdAt: date + 'T07:47:04Z', checkedAt: date + 'T07:48:01.123Z',
    completedAt: date + 'T07:48:03Z', digest: 'sha256:' + 'a'.repeat(64),
    version: release.version, block: release.snapshot.block_number, releaseFingerprint: fp,
  };
}

function fixture() {
  return { day, deadlines: deadlineReceipts(), probe: structuredClone(probe), attempts: [dailyEvidence(run, wake, release, sync)],
    audits: [auditRow()], weeks: [weeklyEvidence(weekly, checkpoint, preview)] };
}

test('integrity requires a timely receipt for the actual publication when the UTC day closes', () => {
  const input = fixture();
  const decide = (audits, when = next) => buildDay({ ...input, audits }, when);
  for (const waiting of [[], [{ status: 'in-progress', runId: 43 }]]) {
    assert.equal(decide(waiting, now).state, 'observing');
    assert.deepEqual(decide(waiting).issues, ['integrity']);
  }
  assert.equal(decide([auditRow()]).state, 'accepted');
  const stale = { ...input.attempts[0], evidenceAt: day + 'T07:49:00.000Z' };
  assert.deepEqual(buildDay({ ...input, attempts: [stale] }, next).issues, ['integrity']);
  for (const row of [{ runId: 43, status: 'success' }, ...[
    { trigger: 'push' }, { attempt: 2 }, { status: 'failure' }, { digest: null }, { sha: null },
    { releaseFingerprint: '9'.repeat(64) }, { block: 5678 }, { version: '8'.repeat(64) },
    { checkedAt: day + 'T07:47:03.999Z' }, { checkedAt: day + 'T07:48:04.000Z' },
    { checkedAt: '2026-12-22T00:00:00.000Z', completedAt: '2026-12-22T00:00:01Z' },
  ].map(patch => ({ ...auditRow(), ...patch }))]) {
    assert.deepEqual(decide([row]).issues, ['integrity']);
  }
});

test('the integrity collector authenticates the first scheduled run and its exact receipt', async () => {
  const { integrity } = require('./collect-acceptance.cjs');
  const row = auditRow();
  const scheduled = { ...run, id: row.runId, event: 'schedule', created_at: row.createdAt, updated_at: row.completedAt,
    path: '.github/workflows/screening-integrity-audit.yml' };
  const doc = { schema: 'screening-integrity-receipt.v1', runId: String(row.runId), sha: row.sha,
    version: row.version, block: row.block, checkedAt: row.checkedAt, releaseFingerprint: row.releaseFingerprint };
  const read = (execution = scheduled, receipt = doc) => integrity({ artifact: async (r, name, files) => {
    assert.equal(r, execution);
    assert.equal(name, 'screening-integrity-43-1');
    assert.deepEqual(files, ['screening-integrity.json']);
    return { digest: row.digest, data: file => file === files[0] ? receipt : undefined };
  } }, execution);
  assert.deepEqual(await read(), row);
  for (const patch of [{ run_attempt: 2 }, { event: 'push' }, { event: 'repository_dispatch' },
    { status: 'in_progress' }, { conclusion: 'failure' }, { head_sha: '9'.repeat(40) }]) {
    await assert.rejects(read({ ...scheduled, ...patch }));
  }
  for (const patch of [{ schema: 'other' }, { runId: '44' }, { sha: null }, { checkedAt: null },
    { block: -1 }, { version: 'bad' }, { releaseFingerprint: 'bad' }]) {
    await assert.rejects(read(scheduled, { ...doc, ...patch }));
  }
  await assert.rejects(read(scheduled, null));
});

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

test('a live precheck only skips Redis for a verified previous publication and a successful duplicate claim', () => {
  const prior = { runId: '40', version: release.version };
  const skipped = { ...wake, precheck: 'success', redis: 'skipped', prior, admitted: false, tests: 'skipped',
    preflight: 'skipped', sync: 'skipped', finality: 'skipped', activate: 'skipped', finish: 'skipped' };
  const duplicate = dailyEvidence(run, skipped);
  assert.equal(duplicate.status, 'duplicate');
  assert.deepEqual(duplicate.prior, prior);
  for (const patch of [{ redis: 'success' }, { redis: 'failure' }, { precheck: 'skipped' }, { precheck: 'failure' },
    { prior: null }, { claim: 'skipped' }, { claim: 'failure' }, { admitted: null }, { sync: 'success' }]) {
    assert.throws(() => dailyEvidence(run, { ...skipped, ...patch }));
  }
  for (const invalid of [false, '40', {}, { runId: '40' }, { ...prior, version: 'B'.repeat(64) },
    { ...prior, version: 'a'.repeat(63) }, { ...prior, extra: 'unverified' },
    ...[40, '0', '040', '-1', '4e1', '41', '9007199254740992'].map(runId => ({ ...prior, runId }))]) {
    assert.throws(() => dailyEvidence(run, { ...skipped, prior: invalid }));
  }
  assert.throws(() => dailyEvidence(run, { ...wake, precheck: 'success', redis: 'skipped', prior }, release, sync));
  assert.throws(() => dailyEvidence(run, skipped, release, sync));
});

test('partial preparation receipts never prove activation, a lost race or a verified duplicate', () => {
  const duplicate = { ...wake, admitted: false, tests: 'skipped', preflight: 'skipped', sync: 'skipped',
    finality: 'skipped', activate: 'skipped', finish: 'skipped' };
  const ready = { precheck: 'success', redis: 'success', prior: null };
  const skipped = { precheck: 'success', redis: 'skipped', prior: { runId: '40', version: release.version } };
  for (const [scenario, receipt, preparation, reports, status] of [
    ['activation', wake, ready, [release, sync], 'activated'],
    ['lost race', duplicate, ready, [], 'duplicate'],
    ['verified duplicate', duplicate, skipped, [], 'duplicate'],
  ]) {
    const inspect = fields => dailyEvidence(run, { ...receipt, ...fields }, ...reports);
    assert.equal(inspect(preparation).status, status);
    for (const key of Object.keys(preparation)) {
      const { [key]: value, ...pair } = preparation;
      assert.throws(() => inspect(pair), scenario + ' missing ' + key);
      assert.throws(() => inspect({ [key]: value }), scenario + ' only ' + key);
    }
  }
});

test('a clear precheck still requires Redis and can lose the claim race without changing old records', () => {
  const clear = { precheck: 'success', redis: 'success', prior: null };
  const race = { ...wake, admitted: false, tests: 'skipped', preflight: 'skipped', sync: 'skipped',
    finality: 'skipped', activate: 'skipped', finish: 'skipped' };
  assert.deepEqual(dailyEvidence(run, { ...wake, ...clear }, release, sync), dailyEvidence(run, wake, release, sync));
  assert.deepEqual(dailyEvidence(run, { ...race, ...clear }), dailyEvidence(run, race));
  for (const patch of [{ redis: 'failure' }, { redis: 'skipped' }, { precheck: 'skipped' }, { prior: undefined }]) {
    assert.throws(() => dailyEvidence(run, { ...wake, ...clear, ...patch }, release, sync));
    assert.throws(() => dailyEvidence(run, { ...race, ...clear, ...patch }));
  }
});

test('a failed Redis setup before claim stays unknown and blocks a healthy day with either receipt format', async () => {
  const { collectDay } = require('./collect-acceptance.cjs');
  const backup = { ...run, id: 45, conclusion: 'failure', created_at: day + 'T08:18:01Z', updated_at: day + 'T08:18:58Z' };
  const failed = { ...wake, run_id: '45', created_at: backup.created_at, cron: '17 8 * * *',
    scheduled_at: day + 'T08:18:00.000Z', claim: 'skipped', admitted: null, tests: 'skipped', preflight: 'skipped',
    sync: 'skipped', finality: 'skipped', activate: 'skipped', finish: 'skipped' };
  for (const record of [failed, { ...failed, precheck: 'success', redis: 'failure', prior: null }]) {
    const files = { 'daily-wake.json': wake, 'daily-publication.json': release, 'sync-41.json': sync };
    const client = {
      runs: async name => name === 'daily-sanctions-sync' ? [run, backup] : [],
      artifact: async r => ({ digest: 'sha256:' + '1'.repeat(64),
        data: key => r.id === run.id ? files[key] : key === 'daily-wake.json' ? record : undefined }),
    };
    const { attempts } = await collectDay(client, day, next);
    assert.equal(attempts[0].status, 'activated');
    assert.deepEqual(attempts[1], { runId: 45, status: 'unknown' });
    const closed = buildDay({ ...fixture(), attempts }, next);
    assert.deepEqual(closed.issues, ['daily-attempt']);
    assert.equal(closed.state, 'review');
  }
});

test('a Redis-free duplicate must point to the unique natural activation of the same UTC day', () => {
  const backup = { ...run, id: 45, created_at: day + 'T08:18:01Z', updated_at: day + 'T08:18:58Z' };
  const prior = { runId: '41', version: release.version };
  const skipped = { ...wake, run_id: '45', created_at: backup.created_at, cron: '17 8 * * *',
    scheduled_at: day + 'T08:18:00.000Z', precheck: 'success', redis: 'skipped', prior, admitted: false,
    tests: 'skipped', preflight: 'skipped', sync: 'skipped', finality: 'skipped', activate: 'skipped', finish: 'skipped' };
  const duplicate = dailyEvidence(backup, skipped);
  const input = fixture();
  input.attempts.push(duplicate);
  const closed = buildDay(input, next);
  assert.equal(closed.state, 'accepted');
  assert.deepEqual(buildDay(JSON.parse(JSON.stringify(closed)), next), closed);
  for (const patch of [{ prior: { ...prior, runId: '40' } }, { prior: { ...prior, version: 'f'.repeat(64) } },
    { prior: { ...prior, runId: '45' } }, { prior: null }, { createdAt: '2026-12-20T08:18:01Z' }]) {
    const changed = { ...input, attempts: [input.attempts[0], { ...duplicate, ...patch }] };
    assert.deepEqual(buildDay(changed, next).issues, ['daily-attempt']);
  }
  input.attempts[0].createdAt = '2026-12-20T07:18:58Z';
  assert.deepEqual(buildDay(input, next).issues, ['daily-attempt']);
  input.attempts[0] = { ...fixture().attempts[0], runId: '41' };
  assert.deepEqual(buildDay(input, next).issues, ['daily-attempt']);
});

test('an authenticated manual rehearsal needs the dry-run report and never supplies a natural activation', async () => {
  const { daily } = require('./collect-acceptance.cjs');
  const manual = { ...run, id: 46, run_number: 8 };
  const evidence = { ...wake, run_id: '46', source: 'manual', scheduled_at: day + 'T07:17:00.000Z',
    rehearsal: true, context: 'success', claim: 'skipped', admitted: null, tests: 'success', sync: 'success',
    preflight: 'skipped', activate: 'skipped', finality: 'skipped', finish: 'skipped' };
  const report = { dryRun: true };
  const client = { artifact: async (r, name, names) => {
    assert.equal(r, manual);
    assert.equal(name, 'sanctions-sync-logs-8');
    assert.deepEqual(names, ['daily-wake.json', 'daily-publication.json', 'sync-46.json']);
    const files = { 'daily-wake.json': evidence, 'sync-46.json': report };
    return { data: key => files[key], digest: 'sha256:' + '9'.repeat(64) };
  } };
  const row = await daily(client, manual);
  assert.equal(row.status, 'rehearsal');
  assert.equal(row.source, 'manual');
  const rehearsal = { ...evidence, precheck: 'skipped', redis: 'success', prior: null };
  assert.deepEqual(dailyEvidence(manual, rehearsal, undefined, report), dailyEvidence(manual, evidence, undefined, report));
  for (const patch of [{ precheck: 'success' }, { redis: 'skipped' }, { prior: undefined },
    { prior: { runId: '41', version: release.version } }]) {
    assert.throws(() => dailyEvidence(manual, { ...rehearsal, ...patch }, undefined, report));
  }
  const input = fixture();
  input.attempts.push(row);
  assert.equal(buildDay(input, next).state, 'accepted');
  assert.deepEqual(buildDay({ ...input, attempts: [row] }, next).issues,
    ['daily-attempt', 'public-observation', 'integrity']);
  for (const patch of [{ source: undefined, scheduled_at: undefined }, { admitted: undefined }, { admitted: false },
    { source: 'cloudflare-worker', scheduled_at: wake.scheduled_at }, { scheduled_at: wake.scheduled_at },
    { tests: 'skipped' }, { sync: 'skipped' }, { context: 'failure' }, { claim: 'success' },
    { preflight: 'success' }, { activate: 'success' }, { finality: 'success' }, { finish: 'success' }]) {
    assert.throws(() => dailyEvidence(manual, { ...evidence, ...patch }, undefined, report));
  }
  for (const invalid of [undefined, sync, { dryRun: 'true' }])
    assert.throws(() => dailyEvidence(manual, evidence, undefined, invalid));
  assert.throws(() => dailyEvidence(manual, evidence, release, report));
});

test('the two dispatch clocks expire independently while a late native duplicate never replaces a failed claim', () => {
  const unused = { ...wake, admitted: false, tests: 'skipped', preflight: 'skipped', sync: 'skipped',
    finality: 'skipped', activate: 'skipped', finish: 'skipped' };
  const manual = { ...unused, source: 'manual', scheduled_at: day + 'T07:17:00.000Z' };
  const native = { ...unused, trigger: 'schedule', action: null, source: 'github-schedule',
    scheduled_at: manual.scheduled_at };
  function attempt(record, stamp) {
    const created_at = day + 'T' + stamp + 'Z';
    return dailyEvidence({ ...run, id: 44, event: record.trigger, created_at, updated_at: created_at },
      { ...record, run_id: '44', created_at });
  }
  for (const [record, early, first, last, expired] of [
    [manual, '07:16:59', '07:17:00', '08:16:59', '08:17:00'],
    [unused, '07:17:59', '07:18:00', '08:17:59', '08:18:00'],
  ]) {
    assert.throws(() => attempt(record, early));
    assert.equal(attempt(record, first).status, 'duplicate');
    assert.equal(attempt(record, last).status, 'duplicate');
    assert.throws(() => attempt(record, expired));
  }
  const late = attempt(native, '14:38:01');
  const input = fixture();
  input.attempts.push(late);
  assert.equal(buildDay(input, next).state, 'accepted');
  assert.throws(() => dailyEvidence({ ...run, conclusion: 'failure' }, wake, release, sync));
  input.attempts[0] = { runId: run.id, status: 'unknown' };
  assert.ok(buildDay(input, next).issues.includes('daily-attempt'));
  input.attempts[0] = dailyEvidence(run, { ...wake, source: 'manual', scheduled_at: manual.scheduled_at }, release, sync);
  assert.equal(input.attempts[0].status, 'activated');
  assert.deepEqual(buildDay(input, next).issues, ['daily-attempt']);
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
  const { preview: changed, final } = weeklyFixture(2);
  assert.equal(weeklyEvidence(weekly, checkpoint, changed, final).status, 'finalized');
  for (const patch of [{ remaining: 1 }, { indexed: 1 }, { complete: false }, { errors: ['failed'] }, { verified: [] }]) {
    assert.throws(() => weeklyEvidence(weekly, checkpoint, changed, { ...final, ...patch }));
  }
  assert.throws(() => weeklyEvidence(weekly, checkpoint, changed));
  assert.throws(() => weeklyEvidence(weekly, checkpoint, preview, final));
});

test('weekly block seconds must follow the preview and fall inside the publishing run within clock tolerance', () => {
  const checked = Date.parse(preview.checkedAt) / 1000;
  const ended = Date.parse(weekly.updated_at) / 1000;
  const prove = (timestamp, job = weekly) => {
    const data = weeklyFixture(1);
    data.final.verified[0].timestamp = timestamp;
    for (const reader of data.final.checks) reader.timestamps = [timestamp];
    return weeklyEvidence(job, data.checkpoint, data.preview, data.final);
  };
  for (const timestamp of [1, checked - 240, ended + 241, checked * 1000]) {
    assert.throws(() => prove(timestamp));
  }
  for (const timestamp of [checked - 239, checked + 12, ended + 239]) {
    assert.equal(prove(timestamp).status, 'finalized');
  }
  const later = weeklyFixture(1);
  for (const item of [later.checkpoint.verification, later.preview.verification]) {
    item.checkedAt = '2026-12-22T00:04:00.000Z';
    item.documents[0].date = 'Tue, 22 Dec 2026 00:03:12 GMT';
  }
  later.preview.checkedAt = later.preview.ofac.checkedAt = later.preview.verification.checkedAt;
  later.preview.ofac.version = '20261222000143-dcp';
  const blockTime = Date.parse(later.preview.checkedAt) / 1000 + 24;
  later.final.verified[0].timestamp = blockTime;
  for (const reader of later.final.checks) reader.timestamps = [blockTime];
  const job = { ...weekly, created_at: day + 'T23:59:53Z', updated_at: '2026-12-22T00:57:00Z' };
  assert.equal(weeklyEvidence(job, later.checkpoint, later.preview, later.final).week, day);
});

test('only a Monday FATF schedule from 03:17 UTC onward can cover that day, starting with the first week', () => {
  const evidence = (stamp, week = day, event = 'schedule') =>
    weeklyEvidence({ ...weekly, event, created_at: stamp, updated_at: weekly.updated_at }, { ...checkpoint, week }, preview);
  assert.equal(evidence(day + 'T03:17:00Z').week, day);
  assert.equal(evidence(day + 'T03:23:59Z').status, 'no-change');
  assert.throws(() => evidence(day + 'T03:16:59Z'));
  assert.throws(() => evidence(day + 'T03:17:00Z', day, 'repository_dispatch'));
  assert.throws(() => evidence(day + 'T03:17:00Z', day, 'workflow_dispatch'));
  assert.throws(() => evidence('2026-12-14T03:17:00Z', '2026-12-14'));
  assert.throws(() => evidence('2026-12-22T00:00:00Z'));
  assert.deepEqual(buildDay({ ...fixture(), weeks: [] }, next).issues, ['weekly']);
  const tuesday = '2026-12-22';
  const misplaced = { ...fixture(), day: tuesday, deadlines: deadlineReceipts(tuesday), audits: [auditRow(tuesday)] };
  misplaced.attempts[0].evidenceAt = tuesday + 'T07:21:00.000Z';
  assert.deepEqual(buildDay(misplaced, next + 86400000).issues, ['weekly']);
  misplaced.weeks[0].week = tuesday;
  assert.deepEqual(buildDay(misplaced, next + 86400000).issues, ['weekly']);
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
  assert.equal(boundary('schedule', { schedule: '17 9 * * *' }, now, now), 'both');
  assert.throws(() => boundary('schedule', { schedule: '17 9 * * *' }, at, at));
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

test('a late native deadline can diagnose its creation day but cannot seal a different UTC day', () => {
  const late = Date.parse(day + 'T23:59:59Z');
  for (const [schedule, scope] of [['47 8 * * *', 'first'], ['17 9 * * *', 'both']]) {
    assert.equal(boundary('schedule', { schedule }, late, now), scope);
    assert.throws(() => boundary('schedule', { schedule }, next, late));
    assert.throws(() => boundary('schedule', { schedule }, next + 86400000, late));
    assert.throws(() => boundary('schedule', { schedule }, now, Date.parse(day + 'T07:59:59Z')));
    assert.throws(() => boundary('schedule', { schedule }, now, now + 1));
    assert.throws(() => boundary('schedule', { schedule }, now));
  }
});

test('the native deadline uses the creation time of its own authenticated first attempt', async () => {
  const { reader } = require('./collect-acceptance.cjs');
  const context = { runId: '41', sha: run.head_sha };
  const event = { schedule: '17 9 * * *' };
  const original = { ...run, path: '.github/workflows/screening-acceptance.yml', event: 'schedule',
    created_at: day + 'T09:17:04Z', updated_at: day + 'T09:17:31Z', status: 'in_progress',
    conclusion: null, display_title: 'Screening deadline 17 9 * * *' };
  let response = original;
  const client = reader('unit-test', async url => {
    assert.match(url, /\/actions\/runs\/41\?exclude_pull_requests=true$/);
    return Response.json(response);
  });
  const check = () => client.deadline('schedule', event, context, now);
  assert.equal(await check(), 'both');
  for (const change of [
    { id: 42 }, { event: 'repository_dispatch' }, { run_attempt: 2 }, { head_sha: 'c'.repeat(40) },
    { display_title: 'Screening deadline 47 8 * * *' }, { created_at: '2026-12-20T23:59:59Z' },
  ]) {
    response = { ...original, ...change };
    await assert.rejects(check());
  }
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

test('the live close reconciles an earlier independent receipt before reporting the first 30 days', async () => {
  const { history, weekly: collectWeekly } = require('./collect-acceptance.cjs');
  const { dayAt } = require('./acceptance-ledger.cjs');
  const gates = [];
  const archive = new Map();
  for (let offset = 0; offset < 30; offset++) {
    const date = dayAt(day, offset);
    const tomorrow = dayAt(date, 1);
    const gate = { ...run, id: 100 + offset, created_at: tomorrow + 'T09:17:10Z', updated_at: tomorrow + 'T09:17:32Z',
      display_title: 'Screening deadline 17 9 * * *', path: '.github/workflows/screening-acceptance.yml' };
    const input = { ...fixture(), day: date, deadlines: deadlineReceipts(date), audits: [auditRow(date)] };
    input.attempts[0].evidenceAt = date + 'T07:21:00.000Z';
    input.weeks = new Date(date).getUTCDay() === 1 ? [{ ...input.weeks[0], week: date }] : [];
    gates.push(gate);
    archive.set(gate.id, buildDay(input, Date.parse(gate.created_at)));
  }
  const client = {
    runs: async (workflow, first, last) => {
      assert.equal(workflow, 'screening-acceptance');
      assert.equal(first, '2026-12-22');
      return gates.filter(g => g.created_at.slice(0,10) <= last);
    },
    artifact: async g => ({ digest: 'sha256:' + 'a'.repeat(64),
      data: () => ({ runId: String(g.id), sha: g.head_sha, closed: archive.get(g.id) }) }),
  };
  const initial = structuredClone(archive.get(100));
  const files = { 'weekly-preview-8': preview, 'weekly-checkpoint-42': checkpoint };
  initial.weeks = [await collectWeekly({ artifact: async (_, name) => {
    assert.ok(Object.hasOwn(files, name));
    return { digest: 'sha256:' + 'f'.repeat(64), data: () => files[name] };
  } }, { ...weekly, run_number: 8 })];
  archive.set(100, JSON.parse(JSON.stringify(initial))); // No finality artifact for an unchanged week.
  const [first] = await history(client, '2026-12-22', { runId: 200, closed: initial });
  assert.equal(first.state, 'accepted');
  assert.deepEqual(first.receipts.map(r => r.runId), [100, 200]);
  assert.equal(rolling('2027-01-18', await history(client, '2027-01-20')).consecutive, 29);
  const latest = { runId: 201, closed: archive.get(129) };
  const close = async () => rolling('2027-01-19', await history(client, '2027-01-20', latest));
  const full = await close();
  assert.equal(full.days.length, 30);
  assert.equal(full.passed, true);
  assert.deepEqual(full.days.at(-1).receipts.map(r => r.runId), [129, 201]);
  // Both original jobs can be taking inventory at the same time. Each must
  // be able to finish without waiting for or certifying the other.
  const other = { ...gates.at(-1), event: 'schedule' };
  gates.push({ ...other, id: latest.runId, event: 'repository_dispatch', status: 'in_progress', conclusion: null });
  gates[29] = { ...other, status: 'in_progress', conclusion: null };
  for (const runId of [129, 201]) {
    const simultaneous = rolling('2027-01-19', await history(client, '2027-01-20', { ...latest, runId }));
    assert.equal(simultaneous.passed, false);
    assert.equal(simultaneous.days.at(-1).state, 'pending');
    assert.deepEqual(simultaneous.days.at(-1).receipts.map(r => r.runId), [129, 201]);
    assert.equal(simultaneous.days.at(-1).receipts.find(r => r.runId !== runId).status, 'pending');
  }
  gates.pop();
  gates[29] = other;
  assert.equal((await close()).passed, true);
  // A known second close is never equivalent to an absent scheduler. Losing
  // its first attempt or artifact must not erase a possible conflict.
  archive.delete(129);
  for (const patch of [{}, { run_attempt: 2, conclusion: 'unverified' }, { conclusion: 'cancelled' }]) {
    gates[29] = { ...other, ...patch };
    const missing = await close();
    assert.equal(missing.passed, false);
    assert.equal(missing.days.at(-1).state, 'review');
    assert.deepEqual(missing.days.at(-1).issues, ['unverified-close']);
    assert.deepEqual(missing.days.at(-1).receipts[0], { runId: 129, digest: null, status: 'unverified' });
  }
  archive.set(129, latest.closed);
  gates[29] = other;
  assert.equal((await close()).passed, true);
  const original = archive.get(100);
  archive.delete(100);
  const gap = await close();
  assert.equal(gap.days[0].state, 'unobserved');
  assert.equal(gap.passed, false);
  archive.set(100, original);
  gates.push({ ...gates[0], id: 199, event: 'schedule' });
  const missingBackup = await close();
  assert.equal(missingBackup.passed, false);
  assert.equal(missingBackup.days[0].state, 'review');
  assert.deepEqual(missingBackup.days[0].issues, ['unverified-close']);
  assert.equal(missingBackup.days.at(-1).state, 'accepted');
  archive.set(199, original);
  assert.equal((await close()).passed, true);
  archive.set(129, buildDay({ ...latest.closed, audits: [] }, Date.parse('2027-01-20')));
  const conflict = await close();
  assert.equal(conflict.passed, false);
  assert.equal(conflict.consecutive, 0);
  assert.ok(conflict.days.at(-1).issues.includes('conflicting-closes'));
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

test('a delayed native watch corroborates one independent on-time sample but cannot fill another window', async () => {
  const { collectWindow } = require('./collect-acceptance.cjs');
  const runs = [], samples = new Map();
  function sample(id, slot, time, event) {
    const stamp = day + 'T' + time;
    runs.push({ ...run, id, event, path: '.github/workflows/screening-freshness.yml',
      created_at: stamp + ':01Z', updated_at: stamp + ':20Z' });
    const watch = { runId: String(id), sha: run.head_sha, cron: slot === 1 ? '53 7 * * *' : '47 8 * * *',
      finishedAt: stamp + ':10.000Z' };
    if (event === 'repository_dispatch') Object.assign(watch, { source: 'cloudflare-worker',
      scheduledAt: day + (slot === 1 ? 'T07:53:00.000Z' : 'T08:47:00.000Z') });
    samples.set(id, { schema: 'screening-probe.v1', id: require('node:crypto').randomUUID(),
      at: stamp + ':05.000Z', watch, releaseFingerprint: fp, protocolReady: true, releaseReady: true,
      window: { state: 'current', secondsRemaining: 82000 },
      readings: ['fidesorigin.com','fidesorigin-api.vercel.app'].flatMap(path =>
        ['screen','transfer'].map(operation => ({ path, operation, cache: 'MISS', ms: 25, ageSeconds: 80 }))) });
  }
  sample(51, 1, '07:53', 'repository_dispatch');
  sample(52, 1, '08:56', 'schedule');
  const client = { runs: async () => runs, artifact: async r => ({
    files: { 'screening-observation.json': Buffer.from(JSON.stringify(samples.get(r.id))) },
  }) };
  const observe = () => collectWindow(client, day, next, false);
  assert.equal((await observe()).needsReview, true);
  sample(53, 2, '08:47', 'repository_dispatch');
  const covered = await observe();
  assert.equal(covered.needsReview, false);
  assert.deepEqual(covered.slots.map(s => s.runId), [51, 53]);
  assert.deepEqual(covered.slots[0].receipts.map(r => r.state), ['observed', 'delayed']);
  samples.get(52).releaseFingerprint = 'd'.repeat(64);
  assert.equal((await observe()).slots[0].state, 'conflict');
  samples.get(52).releaseFingerprint = fp;
  sample(54, 1, '07:54', 'repository_dispatch');
  assert.equal((await observe()).slots[0].state, 'duplicate');
});

test('an unrelated rerun does not poison a month of historical closes or count as first evidence', async () => {
  const { reader } = require('./collect-acceptance.cjs');
  const old = { ...run, run_attempt: 2, path: '.github/workflows/screening-acceptance.yml' };
  const client = reader('unit-test', async () => Response.json({ total_count: 1, workflow_runs: [old] }));
  assert.deepEqual(await client.runs('screening-acceptance',day,day), []);
});

test('the acceptance job loads with the exact sparse checkout and no dependencies or live credentials', t => {
  const path = require('node:path');
  const target = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'acceptance-reader-'));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  const yaml = fs.readFileSync(path.resolve(__dirname, '../.github/workflows/screening-acceptance.yml'),'utf8');
  const files = [...yaml.matchAll(/^\s+\/([A-Za-z0-9/._-]+\.c?js)\s*$/gm)].map(m => m[1]);
  assert.ok(files.includes('scripts/collect-acceptance.cjs'));
  for (const f of files) {
    assert.ok(!f.includes('..'));
    fs.mkdirSync(path.dirname(path.join(target,f)), { recursive: true });
    fs.copyFileSync(path.join(__dirname,'..',f),path.join(target,f));
  }
  const child = require('node:child_process').spawnSync(process.execPath, ['-e',
    "require('./scripts/collect-acceptance.cjs');require('node:crypto').createHash('keccak-256')"],
    { cwd: target, env: { NODE_PATH: '', SystemRoot: process.env.SystemRoot }, encoding: 'utf8' });
  assert.equal(child.status,0,child.stderr);
});

test('a prior day alert remains visible without suppressing today’s healthy, independently confirmed deadline', async () => {
  const { readDeadlines, confirmed } = require('./screening-deadlines.cjs');
  const [one,two] = deadlineReceipts();
  const close = { ...run, id: two.runId, event: two.trigger, path: '.github/workflows/screening-acceptance.yml',
    created_at: two.createdAt, updated_at: two.completedAt, conclusion: 'failure',
    display_title: 'Screening deadline 17 9 * * *' };
  const current = buildDay(fixture(), now);
  const metadata = { runId: String(two.runId), capturedAt: two.capturedAt, sha: two.sha };
  const files = { 'current.json': { ...metadata, current },
    'ledger.json': { ...metadata, observing: day, days: [{state: 'review'}] } };
  const client = { runs: async () => [close], artifact: async () => ({
    digest: two.digest, data: name => files[name],
  }) };
  const result = async () => confirmed(day,[one,...await readDeadlines(client, day)],fp);
  assert.equal(await result(),true);
  files['ledger.json'].days = [];
  assert.equal(await result(),false);
  close.conclusion = 'success';
  assert.equal(await result(),true);
  files['incomplete.json'] = { state: 'unobserved' };
  assert.equal(await result(),false);
  delete files['incomplete.json'];
  current.state = 'review';
  assert.equal(await result(),false);
});

test('a weekly preview must have been generated during the authenticated run', () => {
  assert.throws(() => weeklyEvidence({ ...weekly, created_at: day + 'T04:10:01Z',
    updated_at: day + 'T04:50:11Z' }, checkpoint, preview));
  assert.throws(() => weeklyEvidence({ ...weekly, created_at: day + 'T03:17:00Z',
    updated_at: day + 'T03:18:09Z' }, checkpoint, preview));
});

test('an in-flight native deadline cannot replace or invalidate a proven first check', async () => {
  const { readDeadlines, confirmed } = require('./screening-deadlines.cjs');
  const [original] = deadlineReceipts();
  const base = { ...run, id: original.runId, created_at: original.createdAt, updated_at: original.completedAt,
    path: '.github/workflows/screening-acceptance.yml', display_title: 'Screening deadline 47 8 * * *' };
  const pending = { ...base, event: 'schedule', id: 87, created_at: day + 'T09:16:59Z',
    status: 'in_progress', updated_at: day + 'T09:17:32Z', conclusion: null };
  const client = { runs: async () => [base,pending], artifact: async r => ({
    digest: original.digest,
    data: () => ({ day, runId: String(r.id), sha: r.head_sha, capturedAt: original.capturedAt,
      probe: { ...probe, slots: [probe.slots[0]] } }),
  }) };
  const receipts = await readDeadlines(client,day,true);
  assert.deepEqual(receipts[1], { scope: 'first', runId: 87, trigger: 'schedule', pending: true });
  assert.equal(confirmed(day,receipts,fp,true),true);
  assert.equal(confirmed(day,receipts.slice(1),fp,true),false);
  assert.equal(confirmed(day,[...receipts, deadlineReceipts()[1]],fp),false);
  const final = await readDeadlines(client,day);
  assert.equal(final[1].invalid,true);
});

test('a rerun cannot mask the outcome of a real first attempt or poison neighboring days', async () => {
  const { reader } = require('./collect-acceptance.cjs');
  for (const workflow of ['screening-acceptance','screening-integrity-audit','daily-sanctions-sync','weekly-fatf','screening-freshness']) {
    const retry = { ...run, event: 'schedule', run_attempt: 2, path: '.github/workflows/' + workflow + '.yml',
      display_title: 'Screening deadline 47 8 * * *' };
    const first = { ...retry, run_attempt: 1, conclusion: 'failure', updated_at: day + 'T07:21:00Z' };
    let original = first;
    const client = reader('unit-test', async url => {
      if (url.includes('/workflows/')) return Response.json({total_count:1, workflow_runs:[retry]});
      assert.match(url, /\/actions\/runs\/41\/attempts\/1\?exclude_pull_requests=true$/);
      return original ? Response.json(original) : new Response('',{status:404});
    });
    const list = () => client.runs(workflow,day,day);
    assert.deepEqual(await list(),[first]);
    for (const unavailable of [undefined, { ...first, head_sha: 'f'.repeat(40) },
      { ...first, created_at: day + 'T08:18:58Z' }, { ...first, event: 'push' }]) {
      original = unavailable;
      const [unknown] = await list();
      assert.equal(unknown.run_attempt, 2);
      assert.equal(unknown.conclusion, 'unverified');
      assert.equal(unknown.status, 'completed');
    }
  }
});
