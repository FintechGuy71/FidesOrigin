import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./verify-production-health.mjs', import.meta.url));
const stats = JSON.parse(readFileSync(new URL('../test/visual/public-stats.json', import.meta.url), 'utf8'));
const forbidden = {
  error: { type: 'access_forbidden', message: 'Access from 192.0.2.10 has been forbidden for security reasons.' },
};

// Run the real command with a replacement HTTP boundary. The subprocess has
// only test settings and can never reach a site, a provider or a real webhook.
function runProbe(t, {
  create = forbidden, createStatus = 403, key = '', siteStatus = 200,
  measurement, readStatus = 200, publicStats = stats, enabled = true,
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fo-health-'));
  const reportPath = join(directory, 'health.json');
  const output = join(directory, 'output');
  const summary = join(directory, 'summary');
  t.after(() => {
    for (const file of [reportPath, output, summary]) if (existsSync(file)) unlinkSync(file);
    rmdirSync(directory);
  });
  const mock = `
    globalThis.fetch = async (url, init) => {
      const { hostname, pathname } = new URL(url);
      if (hostname === 'fidesorigin.com') {
        if (pathname === '/api/v1/public/stats') return Response.json(${JSON.stringify(publicStats)});
        return new Response('site', { status: pathname === '/' ? ${siteStatus} : 200 });
      }
      if (hostname === 'api.globalping.io' && init.method === 'POST') {
        if (${createStatus} === 0) throw new Error('network failure: never-log-this');
        return Response.json(${JSON.stringify(create)}, { status: ${createStatus} });
      }
      if (hostname === 'api.globalping.io' && pathname === '/v1/measurements/abc123') {
        return Response.json(${JSON.stringify(measurement)}, { status: ${readStatus} });
      }
      throw new Error('Unexpected request');
    };
  `;
  const child = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(mock), script], {
    encoding: 'utf8', timeout: 5000,
    env: { GLOBALPING: String(enabled), GLOBALPING_API_KEY: key, MONITOR_OUTPUT: reportPath, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
  });
  assert.ifError(child.error);
  const read = file => existsSync(file) ? readFileSync(file, 'utf8') : '';
  return {
    code: child.status, log: child.stdout + child.stderr, summary: read(summary), output: read(output),
    report: existsSync(reportPath) ? JSON.parse(read(reportPath)) : null,
  };
}

test('a confirmed anonymous Globalping IP refusal warns, preserves local evidence and never certifies regional health', t => {
  const result = runProbe(t);
  assert.equal(result.code, 0, result.log);
  assert.equal(result.report.status, 'degraded');
  assert.equal(result.report.pass, false);
  assert.equal(result.report.local.filter(item => item.ok).length, 4);
  assert.deepEqual(result.report.regions, []);
  assert.deepEqual(result.report.regional, { status: 'unavailable', stage: 'create', httpStatus: 403, reason: 'access_forbidden' });
  assert.match(result.log, /::warning.*Globalping.*403/);
  assert.match(result.summary, /Globalping.*403/);
  assert.match(result.output, /^health_status=degraded$/m);
  assert.doesNotMatch(JSON.stringify(result), /192\.0\.2\.10/);
});

test('an anonymous refusal cannot mask a site failure or invalid public statistics', t => {
  for (const options of [{ siteStatus: 403 }, { publicStats: {} }]) {
    const result = runProbe(t, options);
    assert.equal(result.code, 1);
    assert.equal(result.report.status, 'failed');
    assert.equal(result.report.pass, false);
    assert.equal(result.report.local.filter(item => !item.ok).length, 1);
    assert.match(result.output, /^health_status=failed$/m);
  }
});

test('other provider errors fail and retain sanitized evidence, even if the API echoes credentials', t => {
  for (const options of [
    { key: 'never-log-this' },
    { createStatus: 429 },
    { create: { error: { ...forbidden.error, type: 'invalid_token' } } },
    { create: { error: { type: 'access_forbidden', message: 'never-log-this' } } },
    { create: { error: { type: 'access_forbidden', message: 'Access from unknown has been forbidden for security reasons.' } } },
    { createStatus: 0 },
    { createStatus: 202, create: {} },
    { createStatus: 202, create: { id: 'abc123' }, readStatus: 403, measurement: forbidden },
  ]) {
    const result = runProbe(t, options);
    assert.equal(result.code, 1);
    assert.equal(result.report?.status, 'failed', result.log);
    assert.equal(result.report.regional.status, 'failed');
    assert.equal(result.report.local.filter(item => item.ok).length, 4);
    assert.doesNotMatch(JSON.stringify(result), /::warning|192\.0\.2\.10|never-log-this/);
  }
});

function measurement() {
  return {
    status: 'finished',
    results: [['NA', 'US'], ['EU', 'DE'], ['AS', 'JP']].map(([continent, country]) => ({
      probe: { continent, country },
      result: { status: 'finished', statusCode: 200, tls: { authorized: true } },
    })),
  };
}

test('only three finished HTTPS probes in the requested regions can certify public regional health', t => {
  const options = { createStatus: 202, create: { id: 'abc123' } };
  const healthy = runProbe(t, { ...options, measurement: measurement() });
  assert.equal(healthy.code, 0, healthy.log);
  assert.equal(healthy.report.pass, true);
  assert.equal(healthy.report.regional.status, 'passed');
  assert.match(healthy.output, /^health_status=passed$/m);
  for (const breakProbe of [
    data => { data.results[0].result.statusCode = 403; },
    data => { data.results[1].result.tls.authorized = false; },
    data => { data.results[2].result.status = 'failed'; },
    data => { data.results.pop(); },
    data => { delete data.results[1].result.tls; },
    data => { data.results[1].probe.continent = 'NA'; },
    data => { data.status = 'unknown'; },
    data => { data.results = 'unknown'; },
  ]) {
    const data = measurement();
    breakProbe(data);
    const result = runProbe(t, { ...options, measurement: data });
    assert.equal(result.code, 1, String(breakProbe));
    assert.equal(result.report.status, 'failed');
    assert.equal(result.report.regional.status, 'failed');
    assert.equal(result.report.pass, false);
    assert.doesNotMatch(result.log, /::warning/);
  }
});

test('an explicitly local run makes no claim about regional coverage', t => {
  const result = runProbe(t, { enabled: false });
  assert.equal(result.code, 0);
  assert.equal(result.report.regional.status, 'not_requested');
  assert.deepEqual(result.report.regions, []);
  assert.equal(result.report.pass, true);
});

test('production keeps regional evidence on failures and the offline suite runs in PR CI', () => {
  const workflows = new URL('../../../.github/workflows/', import.meta.url);
  const workflow = readFileSync(new URL('production-ui-verification.yml', workflows), 'utf8');
  const steps = workflow.split(/^      - /m);
  const health = steps.find(step => step.includes('run: node scripts/verify-production-health.mjs'));
  assert.match(health, /id: health\s+working-directory: apps\/web/);
  assert.match(health, /GLOBALPING: 'true'/);
  assert.match(health, /MONITOR_OUTPUT: test-results\/release\/production-health\.json/);
  assert.doesNotMatch(health, /continue-on-error:|\|\|/);
  const upload = steps.find(step => step.includes('path: apps/web/test-results/release/'));
  assert.match(upload, /if: always\(\)\s+uses: actions\/upload-artifact@[a-f0-9]{40}/);
  const ci = readFileSync(new URL('ci.yml', workflows), 'utf8');
  assert.match(ci, /node --test [^\n]*scripts\/verify-production-health\.test\.mjs/);
});
