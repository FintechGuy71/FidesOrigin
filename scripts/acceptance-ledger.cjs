'use strict';

// Pure decisions. The collector can only read Actions evidence and write a
// sanitized report. A running day is never a completed acceptance day.
const assert = require('node:assert/strict');
const { slots, repository, dispatchSlot, fingerprint } = require('./screening-observations.cjs');
const { phases, confirmed } = require('./screening-deadlines.cjs');
const { validateWeeklyReport } = require('./weekly-acceptance.cjs');
const startDay = '2026-12-21';
const dayMs = 86400000;
const dateAt = ms => new Date(ms).toISOString().slice(0,10);
const dayAt = (day, offset) => dateAt(Date.parse(day) + offset * dayMs);
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0+$/.test(value);
const validId = value => Number.isSafeInteger(value) && value > 0;
const closing = phases.both;

function boundary(trigger, event, now, createdAt) {
  if (trigger === 'repository_dispatch') {
    const first = event.action === 'screening-watch';
    dispatchSlot(event, first ? 'screening-watch' : 'screening-window-close', first ? slots[1] : closing, now);
    return first ? 'first' : 'both';
  }
  const slot = [slots[1], closing].find(s => s.cron === event.schedule);
  // A native event carries the cron but no date. Even a late diagnostic
  // must have been created within this UTC day, at or after its own slot.
  assert.ok(trigger === 'schedule' && slot && Number.isFinite(createdAt) && createdAt <= now &&
    createdAt >= Date.parse(dateAt(now) + 'T' + slot.start + ':00Z'));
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

function validPrior(prior, runId) {
  return prior !== null && typeof prior === 'object' && !Array.isArray(prior) &&
    Object.keys(prior).length === 2 && typeof prior.runId === 'string' &&
    /^[1-9]\d*$/.test(prior.runId) && validId(Number(prior.runId)) &&
    prior.runId !== String(runId) && hex(prior.version);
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
  // Older wake receipts predate all three fields. A partial receipt cannot
  // prove that the Redis preparation was unnecessary.
  if (['precheck','redis','prior'].some(key => Object.hasOwn(wake, key))) {
    assert.equal(wake.precheck, wake.rehearsal ? 'skipped' : 'success');
    if (wake.prior === null) assert.equal(wake.redis, 'success');
    else {
      assert.ok(validPrior(wake.prior, run.id) && wake.redis === 'skipped' && wake.admitted === false);
      row.prior = wake.prior;
    }
  }
  if (wake.rehearsal) {
    assert.ok(manual && wake.admitted === null && sync?.dryRun === true && release === undefined &&
      ['context','tests','sync'].every(k => wake[k] === 'success') &&
      ['claim','preflight','activate','finish','finality'].every(k => wake[k] === 'skipped'));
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

function validAudit(day, row) {
  const created = Date.parse(row.createdAt), checked = Date.parse(row.checkedAt);
  return row.status === 'success' && row.trigger === 'schedule' && row.attempt === 1 &&
    validId(row.runId) && /^[a-f0-9]{40}$/.test(row.sha) && /^sha256:[a-f0-9]{64}$/.test(row.digest) &&
    hex(row.version) && validId(row.block) && hex(row.releaseFingerprint) &&
    created >= Date.parse(day + 'T07:47:00Z') && created <= checked &&
    checked < Date.parse(row.completedAt) + 1000 && checked < Date.parse(day) + dayMs &&
    new Date(checked).toISOString() === row.checkedAt;
}

function integrityEvidence(run, receipt, digest) {
  requireSuccess(run, 'screening-integrity-audit');
  assert.ok(receipt?.schema === 'screening-integrity-receipt.v1' &&
    receipt.runId === String(run.id) && receipt.sha === run.head_sha);
  const row = {
    runId: run.id, status: 'success', trigger: run.event, attempt: run.run_attempt, sha: run.head_sha,
    createdAt: run.created_at, completedAt: run.updated_at, checkedAt: receipt.checkedAt, digest,
    version: receipt.version, block: receipt.block, releaseFingerprint: receipt.releaseFingerprint,
  };
  assert.ok(validAudit(run.created_at.slice(0,10), row));
  return row;
}

function weeklyEvidence(run, checkpoint, preview, final) {
  requireSuccess(run, 'weekly-fatf');
  const week = checkpoint.week;
  // The publishing budget covers a week. Daily acceptance cannot backfill a
  // missing Monday with a scheduled run that first appeared on a later day.
  const created = Date.parse(run.created_at);
  assert.ok(checkpoint.runId === String(run.id) && checkpoint.sha === run.head_sha &&
    hex(checkpoint.plan) && checkpoint.verification && week === dateAt(created) && week >= startDay &&
    new Date(created).getUTCDay() === 1 && created >= Date.parse(week + 'T03:17:00Z'));
  const simulated = Date.parse(preview.checkedAt);
  const finishedBefore = Date.parse(run.updated_at) + 1000; // Actions reports whole seconds.
  assert.ok(created <= simulated && simulated < finishedBefore);
  const report = validateWeeklyReport(checkpoint, preview, final);
  // Sepolia headers use epoch seconds. Match the producer's RPC clock tolerance
  // (weekly-fatf.js), including a Monday job that completes after midnight.
  const skewSeconds = 240;
  for (const { timestamp } of final?.verified ?? []) {
    assert.ok(timestamp > simulated / 1000 - skewSeconds && timestamp < finishedBefore / 1000 + skewSeconds);
  }
  return { runId: run.id, week, sha: run.head_sha, plan: checkpoint.plan, ...report };
}

function buildDay({ day, probe, attempts, audits, weeks, deadlines = [] }, now) {
  assert.ok(dayAt(day, 0) === day && day >= startDay && day <= dateAt(now));
  const closed = day < dateAt(now);
  const issues = [];
  const pending = a => !closed && a.status === 'in-progress';
  const activated = attempts.filter(a => a.status === 'activated');
  const primary = activated[0];
  const sameDayRun = a => {
    const elapsed = Date.parse(a.createdAt) - Date.parse(day);
    return validId(a.runId) && elapsed >= 0 && elapsed < dayMs;
  };
  const matchesPrior = a => !Object.hasOwn(a, 'prior') ||
    (a.status === 'duplicate' && validPrior(a.prior, a.runId) && sameDayRun(a) && sameDayRun(primary) &&
      a.prior.runId === String(primary.runId) && a.prior.version === primary.version);
  if (new Set(attempts.map(a => a.runId)).size !== attempts.length || activated.length !== 1 ||
      !['cloudflare-worker','github-schedule'].includes(primary?.source) ||
      !attempts.every(matchesPrior) ||
      attempts.some(a => !pending(a) && !['activated', 'duplicate', 'rehearsal'].includes(a.status))) issues.push('daily-attempt');
  if (!probe.complete || probe.needsReview || probe.slots.length !== 2 || !hex(primary?.releaseFingerprint) ||
      probe.slots.some(s => s.releaseFingerprint !== primary?.releaseFingerprint ||
        s.state !== 'observed' || s.signal !== 'current')) issues.push('public-observation');
  // A still-valid previous release can pass the scheduled audit before today's
  // activation. Wait for a missing or running audit only while the day is open.
  const matchesAudit = a => primary && validAudit(day, a) &&
    a.version === primary.version && a.block === primary.block && a.releaseFingerprint === primary.releaseFingerprint &&
    Date.parse(primary.evidenceAt) <= Date.parse(a.checkedAt);
  if (audits.length > 1 || (closed && !audits.length) || audits.some(a => !pending(a) && !matchesAudit(a))) {
    issues.push('integrity');
  }
  if (!confirmed(day, deadlines, primary?.releaseFingerprint, !closed)) issues.push('deadline');
  const monday = new Date(day).getUTCDay() === 1;
  if (weeks.length > (monday ? 1 : 0) ||
      weeks.some(w => !pending(w) && (w.week !== day || !['no-change', 'finalized'].includes(w.status))) ||
      (closed && monday && !weeks.length)) issues.push('weekly');
  return { schema: 'acceptance-day.v1', day, state: issues.length ? 'review' : closed ? 'accepted' : 'observing',
    issues, releaseFingerprint: primary?.releaseFingerprint ?? null, chainalysis: primary?.chainalysis ?? null,
    attempts, audits, weeks, deadlines, weeklyDue: monday, probe };
}

function rolling(through, records) {
  assert.ok(dayAt(through,0) === through);
  const map = new Map();
  for (const r of records) {
    assert.ok(r.schema === 'acceptance-day.v1' && dayAt(r.day,0) === r.day && !map.has(r.day) && r.day <= through &&
      ['accepted','review','observing','pending'].includes(r.state));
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
      deadlineRuns: row?.deadlines?.map(d => d.runId) ?? [],
      receipts: row?.receipts ?? [], coveragePercent: row?.probe.coveragePercent ?? null, releaseFingerprint: row?.releaseFingerprint ?? null,
      chainalysis: row?.chainalysis ?? null, dailyRun: row?.attempts.find(a => a.status === 'activated')?.runId ?? null,
      auditRun: row?.audits[0]?.runId ?? null, weeklyRun: row?.weeks[0]?.runId ?? null });
    consecutive = row?.state === 'accepted' ? consecutive + 1 : 0;
  }
  return { schema: 'acceptance-window.v1', through, days, consecutive, passed: consecutive === 30 };
}

module.exports = { startDay, dayAt, dateAt, trustedRun, boundary, dailyEvidence, integrityEvidence, weeklyEvidence, buildDay, rolling };
