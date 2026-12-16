'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { verify } = require('./verify-screening-release.cjs');

const routes = ['fidesorigin.com', 'fidesorigin-api.vercel.app'];
const operations = ['screen', 'transfer'];
const caches = ['HIT', 'MISS', 'STALE', 'BYPASS', 'unknown'];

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
    return { ...observation, protocolReady: true, releaseReady: report.releaseReady, readings };
  } catch {
    return observation;
  }
}

function summarize(records) {
  assert.ok(records.length, 'No observations');
  const seen = new Set();
  let protocolReady = 0, releaseReady = 0;
  const buckets = new Map();
  const dates = [];
  for (const record of records) {
    assert.ok(record.schema === 'screening-probe.v1' && typeof record.id === 'string' && record.id && !seen.has(record.id));
    seen.add(record.id);
    assert.ok(new Date(record.at).toISOString() === record.at);
    dates.push(record.at);
    assert.ok(typeof record.protocolReady === 'boolean' && typeof record.releaseReady === 'boolean');
    assert.ok(!record.releaseReady || record.protocolReady);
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
    unavailable: records.length - protocolReady, degraded: protocolReady - releaseReady, groups,
  };
}

module.exports = { sample, summarize };
if (require.main === module) {
  const [mode, ...files] = process.argv.slice(2);
  if (mode === '--capture' && files.length === 1) {
    sample().then(record => {
      writeFileSync(files[0], JSON.stringify(record) + '\n', {flag: 'wx'});
      console.log(JSON.stringify(summarize([record]), null, 2));
      if (!record.protocolReady) process.exitCode = 1;
      else if (!record.releaseReady) console.log('::warning::Public screening has no consistent current release.');
    });
  } else if (mode === '--summary' && files.length) {
    console.log(JSON.stringify(summarize(files.map(f => JSON.parse(readFileSync(f, 'utf8')))), null, 2));
  } else {
    throw Error('Use --capture OUTPUT or --summary INPUT [INPUT ...]');
  }
}
