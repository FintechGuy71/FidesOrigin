'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { verify } = require('./verify-screening-release.cjs');

const routes = ['fidesorigin.com', 'fidesorigin-api.vercel.app'];
const operations = ['screen', 'transfer'];
const caches = ['HIT', 'MISS', 'STALE', 'BYPASS', 'unknown'];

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
    const readings = report.observations.map(({ path, operation, cache, ms, ageSeconds }) => ({
      path, operation, cache: caches.includes(cache) ? cache : 'unknown', ms, ageSeconds,
    }));
    const first = report.observations[0];
    const window = report.releaseReady || report.releaseExpired
      ? releaseWindow(first.evidenceMs, first.expiryMs, Date.now()) : undefined;
    return { ...observation, protocolReady: true,
      releaseReady: report.releaseReady && window.state !== 'expired' && window.state !== 'unknown', readings, window };
  } catch {
    return observation;
  }
}

function summarize(records) {
  assert.ok(records.length, 'No observations');
  const seen = new Set();
  let protocolReady = 0, releaseReady = 0;
  let late = 0, expired = 0, expiryWarnings = 0, windowUnknown = 0;
  const buckets = new Map();
  const dates = [];
  for (const record of records) {
    assert.ok(record.schema === 'screening-probe.v1' && typeof record.id === 'string' && record.id && !seen.has(record.id));
    seen.add(record.id);
    assert.ok(new Date(record.at).toISOString() === record.at);
    dates.push(record.at);
    assert.ok(typeof record.protocolReady === 'boolean' && typeof record.releaseReady === 'boolean');
    assert.ok(!record.releaseReady || record.protocolReady);
    const window = record.window;
    if (!window || window.state === 'unknown') windowUnknown++;
    else {
      assert.ok(['current', 'awaiting', 'late', 'expired'].includes(window.state));
      assert.ok(Number.isSafeInteger(window.secondsRemaining) && window.secondsRemaining >= 0);
      late += Number(window.state === 'late');
      if (window.state === 'expired') expired++;
      else if (window.secondsRemaining < 7200) expiryWarnings++;
    }
    const pairs = new Set();
    assert.equal(record.readings.length, record.protocolReady ? 4 : 0);
    protocolReady += Number(record.protocolReady);
    releaseReady += Number(record.releaseReady);
    for (const {path, operation, cache, ms, ageSeconds} of record.readings) {
      assert.ok(routes.includes(path) && operations.includes(operation) && caches.includes(cache));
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
function probeStatus({ protocolReady, releaseReady, window }, mode) {
  if (!protocolReady) return { exitCode: 1, warnings: ['Public screening probe failed.'] };
  const warnings = [];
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

module.exports = { sample, summarize, releaseWindow, probeStatus };
if (require.main === module) {
  const [mode, ...files] = process.argv.slice(2);
  if ((mode === '--capture' || mode === '--watch') && files.length === 1) {
    sample().then(record => {
      writeFileSync(files[0], JSON.stringify(record) + '\n', {flag: 'wx'});
      console.log(JSON.stringify(summarize([record]), null, 2));
      const { exitCode, warnings } = probeStatus(record, mode);
      for (const warning of warnings) console.log('::warning::' + warning);
      process.exitCode = exitCode;
    });
  } else if (mode === '--summary' && files.length) {
    console.log(JSON.stringify(summarize(files.map(f => JSON.parse(readFileSync(f, 'utf8')))), null, 2));
  } else {
    throw Error('Use --capture OUTPUT, --watch OUTPUT or --summary INPUT [INPUT ...]');
  }
}
