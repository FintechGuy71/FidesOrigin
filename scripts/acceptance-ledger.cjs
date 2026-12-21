'use strict';

// Pure decisions. The collector can only read Actions evidence and write a
// sanitized report. A running day is never a completed acceptance day.
const assert = require('node:assert/strict');
const { slots, repository, dispatchSlot, fingerprint } = require('./screening-observations.cjs');
const startDay = '2026-12-21';
const dayMs = 86400000;
const dateAt = ms => new Date(ms).toISOString().slice(0,10);
const dayAt = (day, offset) => dateAt(Date.parse(day) + offset * dayMs);
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0+$/.test(value);
const validId = value => Number.isSafeInteger(value) && value > 0;
const closing = { cron: '17 9 * * *', start: '09:17', end: '10:17' };

function boundary(trigger, event, now) {
  if (trigger === 'repository_dispatch') {
    const first = event.action === 'screening-watch';
    dispatchSlot(event, first ? 'screening-watch' : 'screening-window-close', first ? slots[1] : closing, now);
    return first ? 'first' : 'both';
  }
  const slot = [slots[1], closing].find(s => s.cron === event.schedule);
  assert.ok(trigger === 'schedule' && slot && now >= Date.parse(dateAt(now) + 'T' + slot.start + ':00Z'));
  return slot === closing ? 'both' : 'first';
}

function trustedRun(run, workflow) {
  const dispatch = ['screening-freshness','screening-acceptance','daily-sanctions-sync'].includes(workflow);
  assert.ok(validId(run.id) && run.run_attempt === 1 && run.head_branch === 'main' &&
    run.repository?.full_name === repository && run.path === '.github/workflows/' + workflow + '.yml' &&
    /^[0-9a-f]{40}$/.test(run.head_sha) &&
    (run.event === 'schedule' || dispatch && run.event === 'repository_dispatch') &&
    Number.isFinite(Date.parse(run.created_at)) && Date.parse(run.updated_at) >= Date.parse(run.created_at));
}

function requireSuccess(run, workflow) {
  trustedRun(run, workflow);
  assert.ok(run.status === 'completed' && run.conclusion === 'success');
}

function dailyEvidence(run, wake, release, sync) {
  requireSuccess(run, 'daily-sanctions-sync');
  const day = run.created_at.slice(0,10);
  const hour = /^17 ([789]|1[0-4]) \* \* \*$/.exec(wake.cron)?.[1];
  const external = run.event === 'repository_dispatch';
  const manual = wake.source === 'manual';
  const minute = external && !manual ? '18' : '17';
  const scheduled = day + 'T' + hour?.padStart(2,'0') + ':' + minute + ':00.000Z';
  const delay = Date.parse(run.created_at) - Date.parse(scheduled);
  assert.ok(hour && wake.scheduled_at === scheduled && delay >= 0 && (!external || delay < 3600000));
  assert.ok(wake.run_id === String(run.id) && wake.trigger === run.event &&
    (external ? wake.action === 'daily-wake' && (manual || wake.source === 'cloudflare-worker')
      : wake.action === null && wake.source === 'github-schedule') &&
    wake.gate === 'success' && wake.clock === 'success' && wake.wake === true &&
    wake.created_at === run.created_at && typeof wake.rehearsal === 'boolean');
  const row = { runId: run.id, source: wake.source, scheduledAt: scheduled, createdAt: run.created_at };
  if (wake.rehearsal) {
    assert.ok(manual && wake.context === 'success' && wake.claim === 'skipped' && wake.admitted == null &&
      ['activate','sync','finish','finality'].every(k => wake[k] === 'skipped') && !release);
    return { ...row, status: 'rehearsal' };
  }
  assert.ok(wake.claim === 'success' && typeof wake.admitted === 'boolean');
  const expected = wake.admitted ? 'success' : 'skipped';
  assert.ok(['tests','preflight','sync','finality','activate','finish'].every(k => wake[k] === expected));
  if (!wake.admitted) {
    assert.ok(!release && !sync);
    return { ...row, status: 'duplicate' };
  }
  assert.ok(sync?.dryRun === false && release?.schema === 'fidesorigin.daily.v1' &&
    release.chain_id === 11155111 && release.run_id === String(run.id) && release.commit === run.head_sha &&
    release.complete === true && release.status === 'active' && release.runtime_verified === true &&
    hex(release.version) && hash(release.root) && validId(release.snapshot?.block_number) && hash(release.snapshot.block_hash));
  const evidenceMs = Date.parse(release.evidence_at), expiryMs = Date.parse(release.expires_at);
  assert.ok(evidenceMs >= Date.parse(day + 'T07:17:00Z') && evidenceMs <= Date.parse(run.updated_at) + 1000 &&
    expiryMs > evidenceMs && expiryMs <= evidenceMs + 26 * 3600000);
  const releaseFingerprint = fingerprint({ snapshot: release.version, block: release.snapshot.block_number,
    blockHash: release.snapshot.block_hash, root: release.root, evidenceMs, expiryMs });
  const extra = sync.chainalysisCache;
  return { ...row, status: 'activated', sha: run.head_sha, releaseFingerprint, evidenceAt: release.evidence_at,
    version: release.version, block: release.snapshot.block_number,
    chainalysis: { gap: !(extra?.gap === false && extra.coverageComplete === true && extra.digestVerified === true),
      eligible: Number.isSafeInteger(extra?.eligible) && extra.eligible >= 0 ? extra.eligible : null } };
}

function weeklyEvidence(run, checkpoint, preview, final) {
  requireSuccess(run, 'weekly-fatf');
  const week = checkpoint.week;
  assert.ok(checkpoint.runId === String(run.id) && checkpoint.sha === run.head_sha &&
    hex(checkpoint.plan) && checkpoint.verification && new Date(week).getUTCDay() === 1 &&
    Date.parse(run.created_at) >= Date.parse(week + 'T03:17:00Z') &&
    Date.parse(run.created_at) < Date.parse(week) + 7 * dayMs);
  const { inputs, changed, unresolved, batches } = preview;
  assert.ok(validId(inputs) && Number.isSafeInteger(changed) && changed >= 0 && changed <= inputs &&
    Number.isSafeInteger(unresolved) && unresolved >= 0 && unresolved <= inputs && Array.isArray(batches));
  if (changed) {
    assert.ok(batches.length > 0 && final?.chainId === 11155111 && final.complete === true &&
      final.errors?.length === 0 && final.verified?.length === batches.length && final.remaining === 0 &&
      final.indexed === changed);
  } else assert.ok(!batches.length && !final);
  return { runId: run.id, week, sha: run.head_sha, plan: checkpoint.plan, inputs, changed, unresolved,
    batches: batches.length, status: changed ? 'finalized' : 'no-change' };
}

function buildDay({ day, probe, attempts, audits, weeks }, now) {
  assert.ok(dayAt(day, 0) === day && day >= startDay && day <= dateAt(now));
  const closed = day < dateAt(now);
  const issues = [];
  const pending = a => !closed && a.status === 'in-progress';
  const activated = attempts.filter(a => a.status === 'activated');
  const primary = activated[0];
  if (new Set(attempts.map(a => a.runId)).size !== attempts.length || activated.length !== 1 ||
      !['cloudflare-worker','github-schedule'].includes(primary?.source) ||
      attempts.some(a => !pending(a) && !['activated', 'duplicate', 'rehearsal'].includes(a.status))) issues.push('daily-attempt');
  if (!probe.complete || probe.needsReview || probe.slots.length !== 2 || !hex(primary?.releaseFingerprint) ||
      probe.slots.some(s => s.releaseFingerprint !== primary?.releaseFingerprint ||
        s.state !== 'observed' || s.signal !== 'current')) issues.push('public-observation');
  if (audits.length > 1 || audits.some(a => !pending(a) && a.status !== 'success') || (closed && !audits.length)) issues.push('integrity');
  const monday = new Date(day).getUTCDay() === 1;
  if (weeks.length > 1 || weeks.some(w => !pending(w) && (w.week !== day || !['no-change', 'finalized'].includes(w.status))) ||
      (closed && monday && !weeks.length)) issues.push('weekly');
  return { schema: 'acceptance-day.v1', day, state: issues.length ? 'review' : closed ? 'accepted' : 'observing',
    issues, releaseFingerprint: primary?.releaseFingerprint ?? null, chainalysis: primary?.chainalysis ?? null,
    attempts, audits, weeks, weeklyDue: monday, probe };
}

function rolling(through, records) {
  assert.ok(dayAt(through,0) === through);
  const map = new Map();
  for (const r of records) {
    assert.ok(r.schema === 'acceptance-day.v1' && dayAt(r.day,0) === r.day && !map.has(r.day) && r.day <= through &&
      ['accepted','review','observing'].includes(r.state));
    map.set(r.day, r);
  }
  const days = [];
  let consecutive = 0;
  for (let offset = -29; offset <= 0; offset++) {
    const day = dayAt(through,offset);
    if (day < startDay) continue;
    const row = map.get(day);
    days.push({ day, state: row?.state || 'unobserved', issues: row?.issues || ['missing-evidence'],
      evidenceRun: row?.evidenceRun ?? null, evidenceDigest: row?.evidenceDigest ?? null,
      receipts: row?.receipts ?? [], coveragePercent: row?.probe.coveragePercent ?? null, releaseFingerprint: row?.releaseFingerprint ?? null,
      chainalysis: row?.chainalysis ?? null, dailyRun: row?.attempts.find(a => a.status === 'activated')?.runId ?? null,
      auditRun: row?.audits[0]?.runId ?? null, weeklyRun: row?.weeks[0]?.runId ?? null });
    consecutive = row?.state === 'accepted' ? consecutive + 1 : 0;
  }
  return { schema: 'acceptance-window.v1', through, days, consecutive, passed: consecutive === 30 };
}

module.exports = { startDay, dayAt, dateAt, trustedRun, boundary, dailyEvidence, weeklyEvidence, buildDay, rolling };
