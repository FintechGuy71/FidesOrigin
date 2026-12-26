import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_VERSION, PUBLIC_EVIDENCE_FILENAME, PUBLIC_EVIDENCE_PATH,
  PUBLIC_EVIDENCE_SHA256, RELEASE_EVIDENCE_URL, RELEASE_URL,
} from '../lib/verification-release.mjs';
import { checkEvidenceLinks, verifyBrowserEvidence, verifyEvidenceArchive, verifyPublicEvidence } from './verify-evidence.mjs';
import { homeRiskMetric, readRiskCount } from './wait-production.mjs';
import { parsePublicStats } from '../lib/public-metrics.mjs';
import { observeReleaseRisk } from './observe-release-risk.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const base = process.env.UI_BASE_URL || 'http://127.0.0.1:7100';
const direct = process.env.UI_DIRECT === 'true';
const evidence = path.resolve(process.env.UI_EVIDENCE_DIR || path.join(__dirname, '../test-results/release'));
fs.mkdirSync(evidence, { recursive: true });
const result = {
  generatedAt: new Date().toISOString(),
  base,
  requestedConnection: direct ? 'direct' : 'system',
  checks: {},
  consoleErrors: [],
  pageErrors: [],
  httpErrors: [],
  requestFailures: [],
  screenshots: [],
  performance: {},
  metrics: {},
};
let liveMetricsSeen = false;

const deployments = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../packages/config/deployments.json'), 'utf8'));
const CONTRACTS = Object.fromEntries(
  ['RiskRegistry', 'MerkleRiskRegistry', 'PolicyEngine', 'ComplianceEngine'].map(name => [name, deployments.networks.sepolia.current[name]]),
);

async function observe(page, name) {
  const live = name === 'live-query';
  // Core production checks must not emit analytics or depend on a third-party telemetry network.
  await page.route('https://plausible.io/api/event', route => route.fulfill({ status: 202, headers: { 'Access-Control-Allow-Origin': '*' }, body: 'ok' }));
  page.on('console', message => {
    if (message.type() === 'error') result.consoleErrors.push({ page: name, text: live ? 'Screening console error' : message.text() });
  });
  page.on('pageerror', error => result.pageErrors.push({ page: name, error: live ? 'Screening page error' : error.message }));
  page.on('response', response => {
    if (response.status() >= 400) result.httpErrors.push({ page: name, url: live ? '/verification' : response.url(), status: response.status() });
  });
  page.on('requestfailed', request => {
    result.requestFailures.push(live ? { page: name, error: 'Screening request failed' } :
      { page: name, url: request.url(), error: request.failure()?.errorText });
  });
}

async function assertNoOverflow(page, name) {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  assert.ok(dimensions.documentWidth <= dimensions.viewport && dimensions.bodyWidth <= dimensions.viewport, `${name} has horizontal overflow: ${JSON.stringify(dimensions)}`);
  return dimensions;
}

async function readMetrics(page) {
  const metric = page.locator(':is([data-metrics-status="live"], [data-metrics-status="cached"]):is([data-profiles-status="live"], [data-profiles-status="cached"])').first();
  await metric.waitFor({ state: 'visible', timeout: 60000 });
  const status = await metric.getAttribute('data-metrics-status');
  const profilesStatus = await metric.getAttribute('data-profiles-status');
  assert.equal(profilesStatus, 'live', `${page.url()} did not obtain the live on-chain profile count`);
  const updatedAt = await metric.locator('time').getAttribute('datetime');
  assert.ok(updatedAt && Number.isFinite(Date.parse(updatedAt)), `${page.url()} has no valid metrics timestamp`);
  if (status === 'live') liveMetricsSeen = true;
  const generatedAt = await metric.getAttribute('data-generated-at');
  const releaseStatus = await metric.getAttribute('data-release-status');
  result.metrics[page.url()] = { status, profilesStatus, updatedAt, generatedAt, releaseStatus };
  return status;
}

async function screenshot(page, filename, fullPage = false) {
  if (fullPage) {
    // 真实触发 LegacyFx 的滚动显现，避免全页截图把尚未进入视口误判为空白。
    await page.evaluate(async () => {
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      for (let y = 0; y < document.body.scrollHeight; y += 500) {
        window.scrollTo(0, y);
        await pause(250);
      }
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(1000);
  }
  const target = path.join(evidence, filename);
  await page.screenshot({ path: target, type: 'jpeg', quality: 85, fullPage });
  result.screenshots.push(filename);
}

// Compare each page to its own response, including method, source arithmetic and time.
function observePublicStats(page) {
  let stats;
  page.on('response', response => {
    if (response.ok() && new URL(response.url()).pathname === '/api/v1/public/stats') {
      stats = response.json().catch(() => null);
    }
  });
  return async () => {
    const status = await readMetrics(page);
    assert.equal(status, 'live', `${page.url()} did not obtain live metrics`);
    const observed = parsePublicStats(await stats);
    const recorded = result.metrics[page.url()];
    assert.equal(recorded.generatedAt, observed.generated_at, 'Statistics timestamp differs from its source');
    assert.equal(recorded.updatedAt, observed.evidence_at, 'Screening evidence time differs from the release');
    if (Date.parse(observed.expires_at) < Date.now() - 1000) {
      assert.equal(recorded.releaseStatus, 'expired', 'An expired release appears current');
    }
    recorded.evidence = observed;
    return recorded;
  };
}

async function openHome(browser, name, locale, viewport, expected, image) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await observe(page, name);
  const readStats = observePublicStats(page);
  const response = await page.goto(`${base}${locale}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const peer = await response.serverAddr();
  const edge = (await response.headerValue('cf-ray'))?.split('-').pop();
  if (direct && new URL(base).hostname === 'fidesorigin.com') {
    assert.ok(peer && peer.port === 443 && !/^(127\.|::1$|::ffff:127\.)/i.test(peer.ipAddress),
      `${name} could not verify a direct HTTPS connection (edge ${edge || 'unknown'})`);
  }
  await page.evaluate(() => document.fonts.ready);
  for (const text of expected) {
    await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });
  }
  const { label, count } = homeRiskMetric(locale, await readStats());
  const renderedCounts = [await readRiskCount(page, count)];
  const title = page.locator('.origin-metrics .origin-metric:first-child dt');
  assert.equal((await title.innerText()).trim(), label, `${name} has an incorrect risk metric label`);
  for (const text of ['<50ms', '6 Networks', '6 条网络', '6 ネットワーク', 'RiskRegistryV2', '0xdA4D86D812b4AdF3e0023a6D4b1FF20139abD3b3']) {
    assert.strictEqual(await page.getByText(text, { exact: false }).count(), 0, `${name} contains retired claim ${text}`);
  }
  const dimensions = await assertNoOverflow(page, name);
  const anchors = await page.locator('a').evaluateAll(items => items.map(item => ({ text: item.textContent?.trim(), href: item.getAttribute('href') })));
  assert.ok(anchors.every(item => item.href && item.href !== '#'), `${name} has a placeholder link`);
  const prefix = locale === '/' ? '' : locale;
  assert.ok(!anchors.some(item => item.href?.startsWith('/admin')), name + ' links visitors to an administrator page');
  assert.ok(anchors.some(item => item.href === prefix + '/contact'), `${name} does not expose the real contact form`);
  assert.ok(anchors.some(item => item.href === `https://sepolia.etherscan.io/address/${CONTRACTS.RiskRegistry}`), `${name} has a stale RiskRegistry link`);
  if (image) await screenshot(page, image);
  result.performance[name] = await page.evaluate((edge) => {
    const resources = performance.getEntriesByType('resource');
    const nav = performance.getEntriesByType('navigation')[0];
    return {
      requests: resources.length,
      encodedBytes: resources.reduce((sum, item) => sum + (item.encodedBodySize || 0), 0),
      protocol: nav.nextHopProtocol,
      edge,
      firstByteMs: Math.round(nav.responseStart),
      bodyMs: Math.round(nav.responseEnd - nav.responseStart),
      domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd || 0),
    };
  }, edge);
  result.checks[name] = { visibleText: [label, ...expected], renderedCounts, metrics: result.metrics[page.url()], dimensions, placeholderLinks: 0 };
  await context.close();
}

async function openVerification(browser, name, locale, viewport, expected, image) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await observe(page, name);
  const readStats = observePublicStats(page);
  await page.goto(`${base}${locale}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  for (const text of expected) {
    await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });
  }
  const { evidence: observed } = await readStats();
  const expectedCount = observed.risk_addresses_total.toLocaleString('en-US');
  const counter = page.locator('.verification-panels .fio-num').first();
  assert.equal((await counter.textContent())?.trim(), expectedCount, `${name} has an incorrect sourced count`);
  const { archive } = observed;
  if (observed.official_list_addresses !== undefined) {
    const values = await page.locator('[data-review-counts] dd').allTextContents();
    assert.deepEqual(values, [observed.official_list_addresses, observed.review_required_addresses]
      .map(n => n.toLocaleString('en-US')), 'Official and review counts differ from the release');
  }
  if (observed.data_version) {
    assert.equal(await page.locator('[data-release-version]').textContent(), observed.data_version);
    assert.equal(await page.locator('[data-release-root]').textContent(), observed.root);
    const download = page.locator('[data-release-download]');
    assert.equal(await download.getAttribute('download'), `fidesorigin-sepolia-${observed.block_number}.json`);
    const summary = JSON.parse(decodeURIComponent((await download.getAttribute('href')).split(',')[1]));
    for (const key of ['data_version', 'block_number', 'root', 'methodology', 'evidence_at', 'expires_at']) {
      assert.equal(summary[key], observed[key], `Downloaded summary differs for ${key}`);
    }
  }
  for (const file of ['intelligence', 'feed']) {
    const link = page.locator(`a[href="/studio/${file}-snapshot.json"]`);
    assert.match(await link.textContent(), /\d{4}-\d{2}-\d{2} UTC/, 'Undated historical snapshot');
  }
  const archiveCount = await page.locator('[data-archive-count]').textContent();
  assert.equal(archiveCount?.trim(), archive.address_count.toLocaleString('en-US'), 'Archive count differs');
  assert.equal(await page.locator('[data-archive-updated] time').getAttribute('datetime'), archive.updated_at);
  const checkTime = page.locator('[data-archive-checked] time');
  if (archive.checked_at) assert.equal(await checkTime.getAttribute('datetime'), archive.checked_at);
  else assert.equal(await checkTime.count(), 0, 'Unverified archive shows a check time');
  for (const address of Object.values(CONTRACTS)) {
    const href = `https://sepolia.etherscan.io/address/${address}`;
    assert.strictEqual(await page.locator(`a[href="${href}"]`).count(), 1, `${name} missing current contract ${address}`);
  }
  const download = page.locator(`a[href="${RELEASE_EVIDENCE_URL}"]`);
  const notes = page.locator(`a[href="${RELEASE_URL}"]`);
  assert.equal(await download.count(), 1, `${name} missing evidence download`);
  assert.equal(await notes.count(), 1, `${name} missing matching release notes`);
  checkEvidenceLinks(await download.getAttribute('href'), await notes.getAttribute('href'));
  const siteCopy = page.locator(`a[href="${PUBLIC_EVIDENCE_PATH}"]`);
  assert.equal(await siteCopy.count(), 1, `${name} missing website copy`);
  assert.equal(await siteCopy.getAttribute('download'), PUBLIC_EVIDENCE_FILENAME);
  assert.equal((await page.locator('[data-public-evidence-hash]').textContent())?.trim(), PUBLIC_EVIDENCE_SHA256);
  assert.ok(await page.getByText(EVIDENCE_VERSION, { exact: false }).first().isVisible(), `${name} missing archive version`);
  const dimensions = await assertNoOverflow(page, name);
  const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
  assert.ok(canonical?.endsWith(locale), `${name} has incorrect canonical ${canonical}`);
  await screenshot(page, image, name === 'verification-en');
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    siteCopy.click({ timeout: 30000 }),
  ]);
  const publicDownload = await verifyBrowserEvidence(file, base);
  result.checks[name] = { visibleText: expected, metrics: result.metrics[page.url()], currentContracts: 4, canonical, dimensions, publicDownload };
  await context.close();
}

async function openContact(browser) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await observe(page, 'mobile-contact');
  await page.goto(`${base}/contact`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.getByText("Let's build", { exact: false }).waitFor({ state: 'visible' });
  await page.locator('#message[required]').waitFor({ state: 'visible' });
  const dimensions = await assertNoOverflow(page, 'mobile-contact');
  await screenshot(page, 'mobile-contact.jpg', true);
  result.checks.mobileContact = { requiredMessage: true, dimensions };
  await context.close();
}

async function verifyProductionContent(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await observe(page, 'production-content');
  await page.goto(`${base}/docs/api`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const api = await page.locator('body').innerText();
  assert.ok(api.includes('https://api.fidesorigin.com/v1'), 'Production API reference has a stale base URL');
  assert.ok(api.includes('Public WebSocket streaming is not enabled'), 'Production API reference still advertises unavailable public streaming');
  await page.goto(`${base}/docs/sdk`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const sdk = await page.locator('body').innerText();
  assert.ok(sdk.includes('https://fidesorigin.com') && !sdk.includes('api.fidesorigin.com'), 'Production SDK examples have a stale hostname');
  await page.goto(`${base}/privacy`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  assert.ok((await page.locator('body').innerText()).includes('Web Vitals and reliability'), 'Production privacy notice is stale');
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('#hero-address')?.disabled, null, { timeout: 30000 });
  const originalLogo = page.locator('.site-header img[data-original-designer-logo="true"]');
  assert.strictEqual(await originalLogo.getAttribute('src'), '/brand/logo-icon-56.png', 'Production header is not using the original designer logo');
  await originalLogo.evaluate(image => image.decode());
  assert.ok(await originalLogo.evaluate(image => image.complete && image.naturalWidth > 0), 'Original production logo did not load');
  const telemetryChunk = await page.evaluate(async () => {
    const scripts = performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.endsWith('.js')).map(entry => entry.name);
    for (const script of scripts) {
      const response = await fetch(script);
      if (!response.ok) continue;
      const body = await response.text();
      if (body.includes('Client Error') && body.includes('unhandledrejection')) return new URL(script).pathname;
    }
    return null;
  });
  assert.ok(telemetryChunk, 'No production chunk contains the new privacy-minimized error telemetry');
  result.checks.productionContent = { currentApiBase: true, retiredHostname: false, currentPrivacyNotice: true, telemetryChunk };
  await context.close();
}

async function verifyLiveQuery(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await observe(page, 'live-query');
  await page.goto(`${base}/verification`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await readMetrics(page);
  const input = page.locator('input[placeholder*="0x"]').first();
  const reference = '0x101ce0cedd142f199c9ef61739ae59b6611a0fc0';
  const payload = await observeReleaseRisk(page, base, reference, async () => {
    await input.fill(reference);
    await page.getByRole('button', { name: 'Screen', exact: true }).click();
  });
  const s = payload.screening;
  if (s.community_listed === true || s.reason_codes.includes('scam_sniffer_historical')) {
    assert.equal(s.community_scope, 'historical_only', 'Incorrect community scope');
    assert.ok(['review', 'block'].includes(s.action), 'Historical signal was ignored');
    await page.locator('#hero-screen-result').getByText('Scam Sniffer archive', { exact: false })
      .first().waitFor({ state: 'visible' });
  }
  // The base score appears both in the evidence and, for a non-hit, in the badge.
  const verdict = page.locator('#hero-screen-result');
  const issuer = payload.issuer_screening;
  const displayed = issuer?.status === 'match' ? Math.max(payload.risk_score, 75) : payload.risk_score;
  const badge = verdict.locator('.fio-num');
  await badge.waitFor({ state: 'visible' });
  assert.equal((await badge.innerText()).trim(), `Risk ${displayed}/100`);
  if (issuer) {
    const text = await verdict.innerText();
    assert.ok(text.includes(`Sepolia ${payload.risk_score}/100`));
    assert.ok(text.includes({
      match: 'Ethereum mainnet issuer restriction ·',
      no_match: 'No USDT / USDC issuer restriction found on Ethereum mainnet',
      unavailable: 'Ethereum mainnet issuer restrictions unavailable',
    }[issuer.status]));
    if (issuer.status !== 'no_match') assert.ok(!text.includes('Screening passed'));
  }
  await screenshot(page, 'live-query.jpg');
  result.checks.liveQuery = { page: '/verification', http: 200, readOnly: true, riskScore: payload.risk_score,
    displayedRiskScore: displayed, issuerStatus: issuer?.status, action: payload.screening.action, quality: payload.screening.quality };
  await context.close();
}

async function verifyContact(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await observe(page, 'contact-submit');
  const marker = `Automated production release acceptance ${new Date().toISOString()}`;
  let postCount = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/contact') postCount += 1;
  });
  await page.goto(`${base}/contact`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.getByLabel('Full Name').fill('FidesOrigin Automated Release Acceptance');
  await page.getByLabel('Work Email').fill('release-acceptance@fidesorigin.com');
  await page.locator('#company').fill('FidesOrigin');
  await page.getByLabel('Use Case').selectOption('other');
  await page.getByLabel('Message', { exact: true }).fill(marker);
  const responsePromise = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/contact' && response.request().method() === 'POST', { timeout: 90000 });
  await page.getByRole('button', { name: 'Send Message', exact: true }).click();
  const response = await responsePromise;
  assert.strictEqual(response.status(), 200);
  const payload = await response.json();
  assert.strictEqual(payload.success, true);
  const stored = { status: 'not_checked', receiptId: payload.receiptId || null };
  if (process.env.UI_ADMIN_TOKEN && payload.receiptId) {
    const receiptResponse = await page.request.get(`${base}/api/v1/contact/${payload.receiptId}/receipt`, { headers: { Authorization: `Bearer ${process.env.UI_ADMIN_TOKEN}` } });
    assert.strictEqual(receiptResponse.status(), 200);
    const receipt = await receiptResponse.json();
    assert.strictEqual(receipt.stored, true);
    assert.strictEqual(receipt.receiptId, payload.receiptId);
    stored.status = receipt.stored ? 'verified' : 'failed';
    stored.createdAt = receipt.createdAt;
    stored.notificationDelivery = receipt.notificationDelivery;
  }
  await page.getByRole('status').filter({ hasText: 'Message sent!' }).waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  assert.strictEqual(postCount, 1, 'contact form retried a write request');
  await screenshot(page, 'contact-submit.jpg');
  result.checks.contactSubmit = { http: response.status(), success: payload.success, postCount, marker, stored };
  await context.close();
}

const browser = await chromium.launch({
  headless: true,
  ...(direct ? { args: ['--no-proxy-server'] } : {}),
  ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
});
try {
  await openHome(browser, 'desktop-en', '/', { width: 1440, height: 1000 }, ['On-chain profiles · Sepolia', 'Automated verification cycle'], 'desktop-en.jpg');
  await openHome(browser, 'mobile-cn', '/cn', { width: 375, height: 812 }, ['链上档案 · Sepolia', '自动验证周期'], 'mobile-cn.jpg');
  await openHome(browser, 'desktop-tw', '/tw', { width: 1280, height: 900 }, ['鏈上檔案 · Sepolia', '自動驗證週期']);
  await openHome(browser, 'desktop-jp', '/jp', { width: 1280, height: 900 }, ['オンチェーンプロファイル · Sepolia', '自動検証サイクル']);

  await openVerification(browser, 'verification-en', '/verification', { width: 1440, height: 1000 }, ['Public Verification', 'Current Sepolia deployments', 'Download evidence bundle'], 'verification-en.jpg');
  await openVerification(browser, 'verification-cn', '/cn/verification', { width: 1280, height: 900 }, ['公开验证中心', '当前 Sepolia 合约部署', '下载验证证据包'], 'verification-cn.jpg');
  await openVerification(browser, 'verification-tw', '/tw/verification', { width: 1280, height: 900 }, ['公開驗證中心', '當前 Sepolia 合約部署', '下載驗證證據包'], 'verification-tw.jpg');
  await openVerification(browser, 'verification-jp', '/jp/verification', { width: 1280, height: 900 }, ['公開検証センター', '現在の Sepolia デプロイ', '検証証拠をダウンロード'], 'verification-jp.jpg');
  await openVerification(browser, 'mobile-verification-cn', '/cn/verification', { width: 375, height: 812 }, ['公开验证中心', '当前 Sepolia 合约部署', '下载验证证据包'], 'mobile-verification-cn.jpg');
  await openContact(browser);
  await verifyProductionContent(browser);
  if (new URL(base).hostname === 'fidesorigin.com') {
    result.checks.publicEvidenceArchive = await verifyPublicEvidence();
    result.checks.evidenceArchive = await verifyEvidenceArchive();
  }

  assert.ok(liveMetricsSeen, 'No page obtained live metrics; contact write was not attempted');
  if (process.env.UI_TEST_LIVE_QUERY === 'true') {
    try { await verifyLiveQuery(browser); }
    catch { throw new Error('Read-only UI observation or rendering failed'); }
  }
  if (process.env.UI_TEST_CONTACT === 'true') await verifyContact(browser);
} catch (error) {
  result.failure = { message: error.message, stack: error.stack };
} finally {
  await browser.close();
}

result.liveMetricsSeen = liveMetricsSeen;
result.pass = !result.failure && liveMetricsSeen && result.consoleErrors.length === 0 && result.pageErrors.length === 0 && result.httpErrors.length === 0 && result.requestFailures.length === 0;
fs.writeFileSync(path.join(evidence, 'ui-verification.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
if (!result.pass) process.exit(1);
