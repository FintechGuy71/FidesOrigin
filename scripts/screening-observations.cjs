'use strict';

const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const { verify } = require('./verify-screening-release.cjs');

const routes = ['fidesorigin.com', 'api.fidesorigin.com'];
// Historical exports used the Vercel alias. Keep their original bucket, and
// require both operations to come from the same gateway in each observation.
const legacyGateway = 'fidesorigin-api.vercel.app';
const operations = ['screen', 'transfer'];
const caches = ['HIT', 'MISS', 'STALE', 'BYPASS', 'unknown'];
const repository = 'FintechGuy71/FidesOrigin';
const workflow = '.github/workflows/screening-freshness.yml';
const slots = [
  { cron: '53 7 * * *', start: '07:53', end: '08:47' },
  { cron: '47 8 * * *', start: '08:47', end: '09:17' },
];

// A sample can establish the age of the active release, not which publisher
// ran. Retain the stricter, authenticated issuance decision in the backend.
function releaseWindow(observed, expires, now) {
  if (![observed, expires, now].every(Number.isSafeInteger) || observed > now || expires <= observed) {
    return { state: 'unknown', secondsRemaining: null };
  }
  const d = new Date(now);
  d.setUTCHours(7, 17, 0, 0);
  if (d.getTime() > now) d.setUTCDate(d.getUTCDate() - 1);
  const state = expires <= now ? 'expired' : observed >= d.getTime() ? 'current' :
    now - d.getTime() < 30 * 60000 ? 'awaiting' : 'late';
  return { state, secondsRemaining: Math.max(0, Math.floor((expires - now) / 1000)) };
}

// One observation is one probe of the complete public path. Never fabricate
// timing samples for a failed request or export any response fields verbatim.
async function sample(request) {
  const observation = {
    schema: 'screening-probe.v1', id: randomUUID(), at: new Date().toISOString(),
    protocolReady: false, releaseReady: false, readings: [],
  };
  try {
    const report = await verify(request);
    const readings = report.observations.map(({ path, operation, cache, ms, ageSeconds }) => {
      const state = cache?.trim().toUpperCase();
      return { path, operation, cache: caches.includes(state) ? state : 'unknown', ms, ageSeconds };
    });
    const first = report.observations[0];
    const window = report.releaseReady || report.releaseExpired
      ? releaseWindow(first.evidenceMs, first.expiryMs, Date.now()) : undefined;
    const releaseFingerprint = report.releaseReady ? fingerprint(first) : undefined;
    return { ...observation, protocolReady: true, releaseFingerprint,
      releaseReady: report.releaseReady && window.state !== 'expired' && window.state !== 'unknown', readings, window };
  } catch {
    return observation;
  }
}

// Hash only the public release identity. Do not archive the probed address or decision body.
function fingerprint({ snapshot, block, blockHash, root, evidenceMs, expiryMs }) {
  return createHash('sha256').update(JSON.stringify([snapshot, block, blockHash, root, evidenceMs, expiryMs])).digest('hex');
}

function dispatchSlot(event, action, slot, now) {
  const payload = event?.client_payload;
  const day = new Date(now).toISOString().slice(0, 10);
  assert.ok(slot && event.action === action && payload && Object.keys(payload).length === 3 &&
    payload.source === 'cloudflare-worker' && payload.cron === slot.cron &&
    payload.scheduled_at === day + 'T' + slot.start + ':00.000Z' &&
    now >= Date.parse(payload.scheduled_at) && now < Date.parse(day + 'T' + slot.end + ':00Z'),
    'Invalid or expired observation event');
  return { source: payload.source, scheduledAt: payload.scheduled_at };
}

// A delayed first wake must never fill the second wake's slot.
async function watch(request, env = process.env) {
  if (env.GITHUB_ACTIONS !== 'true') return sample(request);
  assert.ok(env.GITHUB_REPOSITORY === repository && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_WORKFLOW_REF === repository + '/' + workflow + '@refs/heads/main' &&
    ['schedule', 'repository_dispatch'].includes(env.GITHUB_EVENT_NAME) && env.GITHUB_RUN_ATTEMPT === '1' &&
    /^[1-9]\d*$/.test(env.GITHUB_RUN_ID) && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA) &&
    slots.some(slot => slot.cron === env.SCREENING_CRON), 'Unexpected watch context');
  const dispatch = env.GITHUB_EVENT_NAME === 'repository_dispatch'
    ? dispatchSlot(JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')), 'screening-watch',
      slots.find(slot => slot.cron === env.SCREENING_CRON), Date.now()) : {};
  const result = await sample(request);
  result.watch = {
    ...dispatch,
    runId: env.GITHUB_RUN_ID, sha: env.GITHUB_SHA, cron: env.SCREENING_CRON, finishedAt: new Date().toISOString(),
  };
  return result;
}

function summarize(records) {
  assert.ok(records.length, 'No observations');
  const seen = new Set();
  const runs = new Set();
  let protocolReady = 0, releaseReady = 0;
  let late = 0, expired = 0, expiryWarnings = 0, windowUnknown = 0;
  const buckets = new Map();
  const dates = [];
  for (const record of records) {
    assert.ok(record.schema === 'screening-probe.v1' && typeof record.id === 'string' && record.id && !seen.has(record.id));
    seen.add(record.id);
    assert.ok(new Date(record.at).toISOString() === record.at);
    dates.push(record.at);
    if (record.watch !== undefined) {
      const { runId, sha, cron, finishedAt } = record.watch;
      assert.ok(typeof runId === 'string' && /^[1-9]\d*$/.test(runId) && !runs.has(runId));
      assert.ok(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha) && slots.some(slot => slot.cron === cron));
      assert.ok(new Date(finishedAt).toISOString() === finishedAt && finishedAt >= record.at);
      runs.add(runId);
    }
    assert.ok(typeof record.protocolReady === 'boolean' && typeof record.releaseReady === 'boolean');
    assert.ok(!record.releaseReady || record.protocolReady);
    const window = record.window;
    if (window === undefined) windowUnknown++; // Pre-window samples remain useful as raw observations.
    else if (window.state === 'unknown') {
      assert.ok(!record.releaseReady && window.secondsRemaining === null);
      windowUnknown++;
    } else {
      assert.ok(['current', 'awaiting', 'late', 'expired'].includes(window.state));
      assert.ok(record.protocolReady && record.releaseReady === (window.state !== 'expired'));
      if (window.state === 'expired') assert.equal(window.secondsRemaining, 0);
      assert.ok(Number.isSafeInteger(window.secondsRemaining) && window.secondsRemaining >= 0);
      late += Number(window.state === 'late');
      if (window.state === 'expired') expired++;
      else if (window.secondsRemaining < 7200) expiryWarnings++;
    }
    const pairs = new Set();
    assert.ok(Array.isArray(record.readings));
    assert.equal(record.readings.length, record.protocolReady ? 4 : 0);
    protocolReady += Number(record.protocolReady);
    releaseReady += Number(record.releaseReady);
    const gateway = record.readings.some(r => r.path === legacyGateway) ? legacyGateway : routes[1];
    for (const {path, operation, cache, ms, ageSeconds} of record.readings) {
      assert.ok((path === routes[0] || path === gateway) && operations.includes(operation) && caches.includes(cache));
      assert.ok(Number.isSafeInteger(ms) && ms >= 0);
      assert.ok(ageSeconds === null || (Number.isSafeInteger(ageSeconds) && ageSeconds >= 0));
      const pair = path + '/' + operation;
      assert.ok(!pairs.has(pair));
      pairs.add(pair);
      if (!record.releaseReady) continue;
      assert.notEqual(ageSeconds, null);
      const key = pair + '/' + cache;
      if (!buckets.has(key)) buckets.set(key, { path, operation, cache, maximumAgeSeconds: 0, times: [] });
      const group = buckets.get(key);
      group.maximumAgeSeconds = Math.max(group.maximumAgeSeconds, ageSeconds);
      group.times.push(ms);
    }
  }
  dates.sort();
  const groups = Array.from(buckets.values(), ({ times, ...group }) => {
    times.sort((a, b) => a - b);
    const percentile = q => times[Math.ceil(q * times.length) - 1];
    return { ...group, samples: times.length, p95ms: percentile(0.95), p99ms: percentile(0.99) };
  });
  return {
    first: dates[0], last: dates.at(-1), probes: records.length, protocolReady, releaseReady,
    late, expired, expiryWarnings, windowUnknown,
    unavailable: records.length - protocolReady, degraded: protocolReady - releaseReady, groups,
  };
}

// Deployment may precede the first release. The scheduled watch also checks
// that a usable snapshot was observed in the current UTC collection window.
function probeStatus({ protocolReady, releaseReady, window, watch, at }, mode) {
  const warnings = [];
  if (mode === '--watch' && watch) {
    const slot = slots.find(s => s.cron === watch.cron);
    const day = at.slice(0, 10) + 'T';
    if (!slot || Date.parse(at) < Date.parse(day + slot.start + ':00Z') ||
        Date.parse(watch.finishedAt) >= Date.parse(day + slot.end + ':00Z')) {
      warnings.push('This check missed its scheduled observation window.');
    }
  }
  if (!protocolReady) return { exitCode: 1, warnings: [...warnings, 'Public screening probe failed.'] };
  if (window?.state === 'expired') warnings.push('Public screening evidence has expired.');
  else if (!releaseReady || !window) warnings.push('Public screening has no consistent current release.');
  else {
    if (window.state === 'late') warnings.push('Refresh overdue. Evidence still predates the scheduled refresh after 30 minutes.');
    if (mode === '--watch' && window.state === 'awaiting') warnings.push('Awaiting the current daily release.');
    if (window.secondsRemaining < 7200) warnings.push('Less than two hours of valid screening evidence remain.');
  }
  const missed = mode === '--watch' && (!releaseReady || window?.state !== 'current');
  return { exitCode: missed ? 2 : 0, warnings };
}

// The offline summary and deadline workflows share a strict parser with data-sync.
function readEvidence(file, limit = 8192) {
  const { parseEvidenceJson } = require('../data-sync/src/services/evidenceJson');
  const info = fs.lstatSync(file);
  assert.ok(info.isFile() && info.nlink === 1 && info.size <= limit);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const actual = fs.fstatSync(fd);
    assert.ok(actual.dev === info.dev && actual.ino === info.ino && actual.size === info.size);
    const buffer = Buffer.alloc(info.size + 1);
    assert.equal(fs.readSync(fd, buffer, 0, buffer.length, 0), info.size);
    const bytes = buffer.subarray(0, info.size);
    return {
      data: parseEvidenceJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  } finally { fs.closeSync(fd); }
}

module.exports = { dispatchSlot, fingerprint, sample, watch, summarize, releaseWindow, probeStatus, slots, repository, workflow, readEvidence };
if (require.main === module) {
  const [mode, ...files] = process.argv.slice(2);
  if ((mode === '--capture' || mode === '--watch') && files.length === 1) {
    (mode === '--watch' ? watch() : sample()).then(record => {
      fs.writeFileSync(files[0], JSON.stringify(record) + '\n', {flag: 'wx'});
      console.log(JSON.stringify(summarize([record]), null, 2));
      const { exitCode, warnings } = probeStatus(record, mode);
      for (const warning of warnings) console.log('::warning::' + warning);
      process.exitCode = exitCode;
    }).catch(() => {
      console.error('Screening probe could not write valid evidence.');
      process.exitCode = 1;
    });
  } else if (mode === '--summary' && files.length) {
    try {
      console.log(JSON.stringify(summarize(files.map(file => readEvidence(file).data)), null, 2));
    } catch {
      console.error('Invalid, duplicate or unreadable screening observations.');
      process.exitCode = 1;
    }
  } else {
    console.error('Use --capture OUTPUT, --watch OUTPUT or --summary INPUT [INPUT ...]');
    process.exitCode = 1;
  }
}
