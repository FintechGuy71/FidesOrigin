'use strict';

const assert = require('node:assert/strict');
const { slots } = require('./screening-observations.cjs');

// Late native checks may still diagnose a failure. They cannot stand in
// for a timely check from either source.
const phases = {
  first: slots[1],
  both: { cron: '17 9 * * *', start: '09:17', end: '10:17' },
};
const at = (day, clock) => Date.parse(day + 'T' + clock + ':00Z');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function onTime(day, scope, when) {
  return phases[scope] && at(day, phases[scope].start) <= when && when < at(day, phases[scope].end);
}

function confirmed(day, receipts, release, firstOnly = false) {
  if (!Array.isArray(receipts)) return false;
  const seen = new Set(), timely = new Set(), runs = new Set();
  for (const row of receipts) {
    const { scope, runId, trigger, createdAt, capturedAt, completedAt } = row;
    const key = scope + ':' + trigger;
    const start = Date.parse(createdAt), capture = Date.parse(capturedAt), end = Date.parse(completedAt);
    if (!Object.hasOwn(phases,scope) || row.invalid || !Number.isSafeInteger(runId) || runId < 1 ||
        !['schedule','repository_dispatch'].includes(trigger) || runs.has(runId) || seen.has(key) ||
        (row.pending && !(firstOnly && scope === 'first'))) return false;
    seen.add(key);
    runs.add(runId);
    if (row.pending) continue;
    if (!/^[a-f0-9]{40}$/.test(row.sha) || !/^sha256:[a-f0-9]{64}$/.test(row.digest) ||
        !hex(row.releaseFingerprint) || (release && release !== row.releaseFingerprint) ||
        !(at(day,phases[scope].start) <= start && start <= capture && capture < end + 1000 &&
          end < Date.parse(day) + 86400000)) return false;
    if (onTime(day,scope,end) && onTime(day,scope,capture)) timely.add(scope);
  }
  return timely.has('first') && (firstOnly || timely.has('both'));
}

function releaseOf(data, scope, day) {
  const first = scope === 'first';
  const record = first ? data : data.current;
  const probe = record.probe;
  assert.ok(record.day === day && probe?.complete === true && probe.needsReview === false &&
    probe.coveragePercent === 100 && probe.slots.length === (first ? 1 : 2));
  const fp = probe.slots[0].releaseFingerprint;
  assert.ok(hex(fp) && probe.slots.every(s => s.signal === 'current' && s.state === 'observed' &&
    s.releaseFingerprint === fp));
  if (!first) assert.ok(record.state === 'observing' && record.releaseFingerprint === fp);
  return fp;
}

async function readDeadlines(client, day, firstOnly = false) {
  const list = await client.runs('screening-acceptance', day, day);
  const rows = [];
  for (const run of list) {
    // The first 07:53 dispatch matches the common event name but its
    // acceptance job is intentionally skipped. Only the two deadlines count.
    const scope = Object.keys(phases).find(k => run.display_title === 'Screening deadline ' + phases[k].cron);
    if (!scope || (firstOnly && scope !== 'first')) continue;
    if (firstOnly && ['in_progress','queued','waiting','pending','requested'].includes(run.status)) {
      rows.push({ scope, runId: run.id, trigger: run.event, pending: true });
      continue;
    }
    try {
      const first = scope === 'first';
      const file = first ? 'first-window.json' : 'current.json';
      assert.equal(run.status, 'completed');
      const log = await client.artifact(run,'screening-acceptance-' + run.id + '-1',
        first ? [file] : [file,'ledger.json','incomplete.json']);
      const data = log.data(file);
      assert.ok(data?.runId === String(run.id) && data.sha === run.head_sha);
      if (!first) {
        // A prior day's failure must remain visible without making every
        // subsequent, independently healthy day fail in turn.
        const ledger = log.data('ledger.json');
        assert.ok(ledger?.observing === day && ledger.runId === data.runId && ledger.sha === data.sha &&
          !log.data('incomplete.json') && Array.isArray(ledger.days));
        assert.ok(run.conclusion === 'success' ||
          (run.conclusion === 'failure' && ledger.days.at(-1)?.state === 'review'));
      } else assert.equal(run.conclusion, 'success');
      rows.push({ scope, runId: run.id, trigger: run.event, sha: run.head_sha,
        createdAt: run.created_at, capturedAt: data.capturedAt, completedAt: run.updated_at,
        digest: log.digest, releaseFingerprint: releaseOf(data,scope,day) });
    } catch {
      rows.push({ scope, runId: run.id, invalid: true });
    }
  }
  return rows;
}

module.exports = { phases, onTime, confirmed, readDeadlines };
