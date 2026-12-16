'use strict';

const assert = require('node:assert/strict');
const history = '/actions/workflows/weekly-fatf.yml/runs?event=schedule&branch=main&per_page=100';
const archive = 'Archive confirmed weekly checkpoint';
const publish = 'Sign and submit only approved incremental RiskRegistry calls';
const reconcile = 'Reconcile original hashes, finality, all profiles and index';

function confirmed(steps) {
  function outcome(name) {
    const matching = steps.filter((step) => step.name === name);
    assert(matching.length <= 1, 'Ambiguous weekly step');
    return matching[0]?.status === 'completed' ? matching[0].conclusion : undefined;
  }
  const signed = outcome(publish);
  const archived = outcome(archive) === 'success';
  if (signed === 'skipped') return archived;
  if (
    signed === 'failure' &&
    !archived &&
    outcome(reconcile) === 'skipped' &&
    outcome('Confirm no weekly signature was attempted') === 'success'
  )
    return false;
  assert(
    signed === 'success' && outcome(reconcile) === 'success' && archived,
    'Unreconciled weekly submission'
  );
  return true;
}

function priorRuns(permit, { workflow_runs: runs, total_count: total }) {
  assert(
    Array.isArray(runs) && total === runs.length && total <= 100,
    'Incomplete weekly run history'
  );
  const now = Date.parse(permit.checkedAt);
  const records = runs.filter((row) => {
    const created = Date.parse(row.created_at);
    assert(
      typeof row.created_at === 'string' && row.created_at.endsWith('Z') && created <= now,
      'Invalid weekly run date'
    );
    if (created < Date.parse('2026-12-21T00:00:00Z')) return false;
    assert(
      Number.isSafeInteger(row.id) &&
        row.id > 0 &&
        row.event === 'schedule' &&
        row.head_branch === 'main' &&
        /^[a-f0-9]{40}$/.test(row.head_sha) &&
        row.head_sha !== '0'.repeat(40),
      'Invalid weekly run'
    );
    return true;
  });
  assert(
    new Set(records.map((r) => r.id)).size === records.length &&
      new Set(records.map((r) => Date.parse(r.created_at))).size === records.length,
    'Ambiguous weekly run history'
  );
  const [current, ...older] = records.sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
  );
  const monday = Date.parse(permit.week + 'T00:00:00Z');
  assert(
    current &&
      String(current.id) === permit.runId &&
      current.head_sha === permit.sha &&
      Date.parse(current.created_at) >= monday &&
      older.every((r) => Date.parse(r.created_at) < monday),
    'Missing or ambiguous current weekly run'
  );
  return older;
}

async function previous(permit, read) {
  const now = Date.parse(permit.checkedAt);
  const cutoff = now - 90 * 86_400_000;
  const start = new Date(cutoff).toISOString().slice(0, 10);
  const page = await read(history + '&created=' + start + '..' + permit.checkedAt.slice(0, 10));
  for (const row of priorRuns(permit, page)) {
    assert(Date.parse(row.created_at) > cutoff, 'Expired weekly checkpoint');
    // A later dry rerun can turn a failed run green without settling its original hashes.
    const { jobs, total_count } = await read('/actions/runs/' + row.id + '/attempts/1/jobs');
    assert(Array.isArray(jobs) && jobs.length === total_count, 'Incomplete weekly job history');
    const previews = jobs.filter((j) => j.name === 'preview');
    const [job] = previews;
    assert(
      previews.length === 1 &&
        job.run_id === row.id &&
        job.run_attempt === 1 &&
        job.head_sha === row.head_sha &&
        job.status === 'completed' &&
        Array.isArray(job.steps),
      'Missing or ambiguous original weekly job'
    );
    if (confirmed(job.steps)) {
      return { runId: String(row.id), sha: row.head_sha };
    }
  }
  assert(
    now < Date.parse('2027-02-22T00:00:00Z'),
    'No confirmed weekly checkpoint in retained history'
  );
  return null;
}

module.exports = { previous };
