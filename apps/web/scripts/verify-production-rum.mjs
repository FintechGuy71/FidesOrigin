import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const base = process.env.UI_BASE_URL || 'https://fidesorigin.com';
const write = process.env.RUM_WRITE === 'true';
const hostname = new URL(base).hostname;
if (write && !['fidesorigin.com', 'www.fidesorigin.com'].includes(hostname)) throw new Error('Real RUM writes require the production hostname');
const evidence = path.resolve(process.env.UI_EVIDENCE_DIR || path.join('test-results/release'));
fs.mkdirSync(evidence, { recursive: true });
const browser = await chromium.launch({ headless: true });
const report = { generatedAt: new Date().toISOString(), base, write, events: [], errors: [] };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  const eventPromise = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).hostname === 'plausible.io', { timeout: 90000 });
  await page.route('https://plausible.io/api/event', async route => {
    if (write) return route.continue();
    return route.fulfill({ status: 202, headers: { 'Access-Control-Allow-Origin': '*' }, body: 'ok' });
  });
  await page.goto(`${base}/?rum-acceptance=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const request = await eventPromise;
  const payload = request.postDataJSON();
  assert.strictEqual(payload.domain, 'fidesorigin.com');
  assert.strictEqual(payload.name, 'Web Vitals');
  assert.strictEqual(payload.interactive, false);
  assert.ok(['CLS', 'FCP', 'INP', 'LCP', 'TTFB'].includes(payload.props?.metric));
  assert.ok(Number.isFinite(payload.props?.value) && payload.props.value >= 0);
  assert.ok(!String(payload.url).includes('?') && !String(payload.url).includes('#'));
  const serialized = JSON.stringify(payload);
  for (const forbidden of ['rum-acceptance', 'navigationId', 'entries', 'private-instance-id']) assert.ok(!serialized.includes(forbidden));
  let status = 202;
  if (write) {
    const response = await request.response();
    assert.ok(response, 'Missing Plausible response');
    status = response.status();
    assert.strictEqual(status, 202);
  }
  report.events.push({ payload, status });
  report.pass = true;
} catch (error) {
  report.failure = { message: error.message, stack: error.stack };
  report.pass = false;
} finally {
  await browser.close();
}
report.pass = report.pass === true && report.errors.length === 0;
fs.writeFileSync(path.join(evidence, 'rum-verification.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!report.pass) process.exit(1);
