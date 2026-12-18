'use strict';

// Offline only. A run ID, not a path from the Actions response, selects
// one fixed artifact. Never open a zip or enumerate arbitrary downloads.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { slots, summarize, probeStatus, repository, workflow, readEvidence } = require('./screening-observations.cjs');
const dayMs = 86400000;
const percent = (part, total) => Math.round(10000 * part / total) / 100;

function expectedSlots(from, through, now) {
  const first = Date.parse(from), last = Date.parse(through);
  assert.ok(/^\d{4}-\d\d-\d\d$/.test(from) && /^\d{4}-\d\d-\d\d$/.test(through));
  assert.ok(first <= last && last - first < 30 * dayMs);
  assert.ok(new Date(first).toISOString().startsWith(from) && new Date(last).toISOString().startsWith(through));
  const expected = [];
  for (let d = first; d <= last; d += dayMs) {
    const date = new Date(d).toISOString().slice(0, 10);
    for (const { cron, start, end } of slots) {
      const due = date + 'T' + start + ':00Z', deadline = date + 'T' + end + ':00Z';
      assert.ok(Date.parse(deadline) <= now, 'Window still open');
      expected.push({ due, deadline, cron, state: 'unobserved' });
    }
  }
  return expected;
}

function describe(record) {
  if (!record.protocolReady) return 'protocol-failure';
  if (record.window?.state === 'expired') return 'expired';
  if (!record.releaseReady) return 'degraded';
  if (!record.window) return 'unknown';
  if (record.window?.state !== 'current') return 'overdue';
  return record.window.secondsRemaining < 7200 ? 'expiring' : 'current';
}

function countBy(rows, key) {
  const counts = new Map();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) || 0) + 1);
  return counts;
}

function apiTime(value) {
  const ms = Date.parse(value);
  assert.ok(Number.isFinite(ms) && new Date(ms).toISOString().replace('.000Z', 'Z') === value);
  return ms;
}

function onlyFields(object, names) {
  return Object.keys(object).every(key => names.includes(key));
}

function checkSample(record, run, created, updated, slot) {
  summarize([record]);
  assert.ok(onlyFields(record, ['schema', 'id', 'at', 'protocolReady', 'releaseReady', 'window', 'readings', 'watch']));
  assert.ok(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(record.id));
  const start = Date.parse(record.at);
  // The API has second precision. A sample must have happened during this run.
  assert.ok(created <= start && start < updated + 1000);
  assert.ok(record.readings.every(r => onlyFields(r, ['path', 'operation', 'cache', 'ms', 'ageSeconds'])));
  if (record.window) assert.ok(onlyFields(record.window, ['state', 'secondsRemaining']));
  if (!record.watch) return;
  const { runId, sha, finishedAt } = record.watch;
  assert.ok(onlyFields(record.watch, ['runId', 'sha', 'cron', 'finishedAt']));
  assert.ok(slot && runId === String(run.id) && sha === run.head_sha && created >= Date.parse(slot.due));
  const finish = Date.parse(finishedAt), elapsed = finish - start;
  assert.ok(finish < updated + 1000 && elapsed >= 0 && elapsed <= 13 * 60000);
  assert.ok(record.readings.reduce((sum, r) => sum + r.ms, 0) <= elapsed + 4);
  if (record.releaseReady) {
    // Both watches start after the grace period. A prior day's evidence
    // cannot count as current, even when the API still considers it usable.
    const refresh = Date.parse(slot.due.slice(0, 10) + 'T07:17:00Z');
    const { state, secondsRemaining } = record.window;
    assert.ok(state === 'current' || state === 'late');
    const ages = record.readings.map(r => r.ageSeconds);
    assert.ok(Math.max(...ages) - Math.min(...ages) <= Math.ceil(elapsed / 1000));
    for (const { ageSeconds } of record.readings) {
      assert.ok(ageSeconds + secondsRemaining <= 26 * 3600);
      assert.ok(state === 'current' ? finish - ageSeconds * 1000 >= refresh :
        start - (ageSeconds + 1) * 1000 < refresh);
    }
  }
}

function buildWindow(from, through, directory, now = Date.now()) {
  const expected = expectedSlots(from, through, now);
  assert.ok(fs.lstatSync(path.resolve(directory)).isDirectory());
  const root = fs.realpathSync.native(directory);
  const { data: inventory, sha256: inventorySha256 } = readEvidence(path.join(root, 'runs.json'), 256 * 1024);
  const { runs, total_count: total } = inventory;
  assert.ok(Array.isArray(runs) && runs.length <= 100 && Number.isSafeInteger(total) && total >= runs.length);
  const included = [], legacy = [], exceptions = [], candidates = [];
  const runCounts = countBy(runs, run => run?.id);
  for (const run of runs) {
    const runId = Number.isSafeInteger(run?.id) && run.id > 0 ? run.id : null;
    if (runId !== null && runCounts.get(runId) !== 1) {
      if (runCounts.delete(runId)) exceptions.push({ runId, issue: 'duplicate-run' });
      continue;
    }
    let issue = 'invalid-run', details = {};
    try {
      assert.ok(runId && run.run_attempt === 1 && run.repository === repository && run.event === 'schedule' &&
        run.path === workflow && run.head_branch === 'main' && typeof run.head_sha === 'string' &&
        /^[a-f0-9]{40}$/.test(run.head_sha));
      const created = apiTime(run.created_at), updated = apiTime(run.updated_at);
      const day = run.created_at.slice(0, 10);
      assert.ok(day >= from && day <= through && created <= updated && updated <= now);
      if (run.status !== 'completed' || !['success', 'failure'].includes(run.conclusion)) {
        const conclusion = ['cancelled', 'timed_out', 'skipped', 'startup_failure'].includes(run.conclusion)
          ? run.conclusion : null;
        exceptions.push({ runId, issue: 'incomplete-run', createdAt: run.created_at, conclusion });
        continue;
      }
      details = { createdAt: run.created_at, conclusion: run.conclusion };
      issue = 'invalid-sample';
      const dir = path.join(root, 'screening-observation-' + runId + '-1');
      assert.ok(fs.lstatSync(dir).isDirectory());
      const { data: record, sha256 } = readEvidence(path.join(dir, 'screening-observation.json'), 8192);
      const slot = record.watch && expected.find(s => s.due.startsWith(day) && s.cron === record.watch.cron);
      checkSample(record, run, created, updated, slot);
      candidates.push({ run, slot, record, sha256 });
    } catch (error) {
      exceptions.push({ runId, issue: error?.code === 'ENOENT' ? 'missing-sample' : issue, ...details });
    }
  }
  const ids = countBy(candidates, row => row.record.id);
  const bookings = countBy(candidates, row => row.slot);
  for (const { run, slot, record, sha256 } of candidates) {
    if (ids.get(record.id) > 1 || (slot && bookings.get(slot) > 1)) {
      if (slot) slot.state = 'duplicate';
      exceptions.push({ runId: run.id, issue: ids.get(record.id) > 1 ? 'duplicate-probe' : 'duplicate-slot' });
      continue;
    }
    if (!slot) {
      legacy.push(record);
      exceptions.push({ runId: run.id, issue: 'legacy', sha256, signal: describe(record), conclusion: run.conclusion });
      continue;
    }
    const onTime = Date.parse(record.watch.finishedAt) < Date.parse(slot.deadline);
    const expectedExitCode = probeStatus(record, '--watch').exitCode;
    const matches = run.conclusion === (expectedExitCode ? 'failure' : 'success');
    Object.assign(slot, {
      state: !matches ? 'outcome-mismatch' : onTime ? 'observed' : 'delayed',
      runId: run.id, sha256, signal: describe(record), createdAt: run.created_at, startedAt: record.at,
      lagSeconds: Math.floor((Date.parse(record.at) - Date.parse(slot.due)) / 1000),
      finishedAt: record.watch.finishedAt, conclusion: run.conclusion, expectedExitCode,
      expiryWarning: record.releaseReady && record.window.secondsRemaining < 7200,
    });
    if (onTime && matches) included.push(record);
  }
  const observed = included.length ? summarize(included) : null;
  const complete = total === runs.length && included.length === expected.length && !exceptions.length;
  const metrics = complete ? {
    protocolReadyPercent: percent(observed.protocolReady, expected.length),
    releaseReadyPercent: percent(observed.releaseReady, expected.length),
    currentPercent: percent(included.filter(r => r.window?.state === 'current').length, expected.length),
  } : null;
  return {
    schema: 'screening-window.v1', from, through, inventorySha256, expected: expected.length,
    unlistedRuns: total - runs.length, legacy: legacy.length ? summarize(legacy) : null, exceptions,
    coveragePercent: percent(included.length, expected.length), complete, metrics, observed,
    needsReview: !complete || expected.some(s => s.signal !== 'current'), slots: expected,
  };
}

module.exports = { buildWindow };

if (require.main === module) {
  try {
    assert.equal(process.argv.length, 5);
    const report = buildWindow(...process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.needsReview ? 2 : 0;
  } catch {
    console.error('Expected FROM THROUGH DIRECTORY with 1–30 closed UTC days and a valid runs.json.');
    process.exitCode = 1;
  }
}
