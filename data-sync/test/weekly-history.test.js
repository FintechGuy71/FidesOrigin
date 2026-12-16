'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { previous } = require('../src/weeklyHistory');

const permit = {
  runId: '3',
  sha: 'c'.repeat(40),
  week: '2027-02-22',
  checkedAt: '2027-02-22T04:00:00.000Z',
};
function run(id, letter, day) {
  return {
    id,
    head_sha: letter.repeat(40),
    created_at: day + 'T03:30:00Z',
    event: 'schedule',
    head_branch: 'main',
  };
}
const current = run(3, 'c', '2027-02-22');
const last = run(2, 'b', '2027-02-15');
const first = run(1, 'a', '2027-02-08');

function job(row, publish = 'success', reconcile = 'success', archive = 'success') {
  return {
    name: 'preview',
    run_id: row.id,
    head_sha: row.head_sha,
    run_attempt: 1,
    status: 'completed',
    steps: [
      { name: 'Sign and submit only approved incremental RiskRegistry calls', conclusion: publish },
      {
        name: 'Reconcile original hashes, finality, all profiles and index',
        conclusion: reconcile,
      },
      { name: 'Archive confirmed weekly checkpoint', conclusion: archive },
    ].map((step) => ({ ...step, status: 'completed' })),
  };
}

function history(rows, jobs = {}, total = rows.length) {
  return async (path) => {
    if (
      path.startsWith(
        '/actions/workflows/weekly-fatf.yml/runs?event=schedule&branch=main&per_page=100'
      )
    ) {
      return { total_count: total, workflow_runs: rows };
    }
    const match = /^\/actions\/runs\/(\d+)\/attempts\/1\/jobs$/.exec(path);
    assert(match && jobs[match[1]], 'unexpected request');
    const list = jobs[match[1]];
    return { total_count: list.length, jobs: list };
  };
}

test('uses creation time and the original attempt even after a rerun', async () => {
  const rows = [first, current, { ...last, run_attempt: 2, conclusion: 'failure' }];
  const result = await previous(permit, history(rows, { 2: [job(last)] }));
  assert.deepEqual(result, { runId: '2', sha: 'b'.repeat(40) });
});

test('an attempted write without complete reconciliation blocks fallback to older success', async () => {
  for (const attempt of [
    job(last, 'failure'),
    job(last, 'cancelled'),
    job(last, 'success', 'failure'),
    job(last, 'success', 'skipped'),
    job(last, 'success', 'success', 'failure'),
    job(last, 'success', 'success', 'skipped'),
    job(last, null),
  ]) {
    const read = history([current, last, first], { 2: [attempt], 1: [job(first)] });
    await assert.rejects(previous(permit, read), /unreconciled/i);
  }
});

test('only an explicitly skipped write may pass through to an earlier checkpoint', async () => {
  const read = history([current, last, first], {
    2: [job(last, 'skipped', 'skipped', 'failure')],
    1: [job(first, 'skipped', 'skipped')],
  });
  assert.deepEqual(await previous(permit, read), { runId: '1', sha: 'a'.repeat(40) });
});

test('the first attempt requires a unique completed preview job and unambiguous publish outcome', async () => {
  const good = job(last);
  for (const jobs of [
    [],
    [good, good],
    [{ ...good, run_attempt: 2 }],
    [{ ...good, run_id: 1 }],
    [{ ...good, name: 'fake preview' }],
    [{ ...good, head_sha: first.head_sha }],
    [{ ...good, status: 'in_progress' }],
    [{ ...good, steps: good.steps.slice(1) }],
    [{ ...good, steps: [...good.steps, good.steps[0]] }],
  ]) {
    await assert.rejects(previous(permit, history([current, last], { 2: jobs })));
  }
  const read = history([current, last], { 2: [good] });
  await assert.rejects(
    previous(permit, async (path) =>
      path.endsWith('/jobs') ? { total_count: 2, jobs: [good] } : read(path)
    )
  );
});

test('bootstrap ignores pre-launch history and closes on February 22 even after skipped runs', async () => {
  const prior = run(9, 'd', '2026-12-14');
  const initial = { ...permit, week: '2026-12-21', checkedAt: '2026-12-21T04:00:00Z' };
  assert.equal(await previous(initial, history([prior, run(3, 'c', initial.week)])), null);
  await assert.rejects(previous(permit, history([current])), /checkpoint/i);
  await assert.rejects(
    previous(permit, history([current, last], { 2: [job(last, 'skipped', 'skipped', 'failure')] })),
    /checkpoint/i
  );
});

test('incomplete history or a missing, substituted or duplicate current run never permits bootstrap', async () => {
  const initial = { ...permit, week: '2027-02-15', checkedAt: '2027-02-15T04:00:00Z' };
  const here = run(3, 'c', initial.week);
  for (const read of [
    history([]),
    history([here], {}, 101),
    history([here, here]),
    history([{ ...here, head_sha: first.head_sha }]),
    history([{ ...here, head_branch: 'other' }]),
    history([{ ...here, event: 'push' }]),
    history([{ ...here, created_at: 'bad' }]),
    history([here, { ...first, id: 'bad' }]),
    history([here, first, first], { 1: [job(first)] }),
  ])
    await assert.rejects(previous(initial, read));
});

test('do not use an expired checkpoint outside the 90 day retention period', async () => {
  const later = { ...permit, week: '2027-05-24', checkedAt: '2027-05-24T04:00:00.000Z' };
  const here = run(3, 'c', later.week);
  await assert.rejects(previous(later, history([here, first], { 1: [job(first)] })));
});

test('ambiguous creation order cannot hide an unsettled run behind a successful run', async () => {
  const simultaneous = { ...first, created_at: last.created_at };
  const read = history([current, last, simultaneous], {
    2: [job(last)],
    1: [job(first, 'failure')],
  });
  await assert.rejects(previous(permit, read), /ambiguous/i);
});

test('a pre-signing failure is safe only with explicit evidence and no reconciliation attempt', async () => {
  const row = job(last, 'failure', 'skipped', 'skipped');
  const read = history([current, last, first], { 2: [row], 1: [job(first)] });
  await assert.rejects(previous(permit, read), /unreconciled/i);
  row.steps.push({
    name: 'Confirm no weekly signature was attempted',
    status: 'completed',
    conclusion: 'success',
  });
  assert.equal((await previous(permit, read)).runId, '1');
  row.steps[1].conclusion = 'failure';
  await assert.rejects(previous(permit, read), /unreconciled/i);
});
