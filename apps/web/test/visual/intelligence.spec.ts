import { siteMetrics } from '../../i18n/metrics.generated';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import publicStats from './stats-sample';
import digest from '../../public/studio/intelligence-snapshot.json';
import feeds from '../../public/studio/feed-snapshot.json';

const release = {
  official_list_addresses: 129,
  review_required_addresses: 15,
  data_version: 'e'.repeat(64),
  block_number: 12374710,
  root: '0x' + '2'.repeat(64),
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/public/onchain-profiles*', (route) =>
    route.fulfill({
      json: { onchain_profiles_total: 147 },
    })
  );
});

test('published metrics travel with the page and never invalidate shared scripts', async ({
  page,
}) => {
  await page.route('**/api/v1/public/stats*', (route) => route.abort());
  await page.goto('/cn/verification');
  const meta = page.locator('head meta[name="fidesorigin-snapshot"]');
  await expect(meta).toHaveCount(1);
  expect(JSON.parse((await meta.getAttribute('content'))!)).toEqual(siteMetrics);
  await expect(page.locator('[data-metrics-status="cached"]')).toBeVisible();
  const directory = join(process.cwd(), 'out', '_next', 'static', 'chunks');
  const scripts = readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((name) =>
    name.endsWith('.js')
  );
  expect(scripts.length).toBeGreaterThan(0);
  if (siteMetrics.generatedAt) {
    const embedded = scripts.filter((name) =>
      readFileSync(join(directory, name), 'utf8').includes(siteMetrics.generatedAt)
    );
    expect(embedded).toEqual([]);
  }
});

for (const locale of ['', '/cn', '/tw', '/jp']) {
  test(`source counts reconcile in the verification panel ${locale || 'en'}`, async ({ page }) => {
    await page.route('**/api/v1/public/stats*', (route) =>
      route.fulfill({
        json: {
          ...publicStats,
          ...release,
          sources: { ...publicStats.sources, uksl: 5 },
        },
      })
    );
    await page.goto(locale + '/verification');
    await expect(page.locator('[data-metrics-status="live"]')).toBeVisible();
    await expect(page.locator('[data-risk-total]')).toHaveText('144');
    const sources = page.locator('#intelligence-method');
    await sources.locator('summary').click();
    await expect(sources.locator('[data-release-counts] dd')).toHaveText([
      '127',
      '5',
      '144',
      '144',
    ]);
    await expect(sources.locator('[data-archive-count]')).toHaveText('2,530');
    await expect(sources.locator('[data-archive-updated] time')).toHaveAttribute(
      'datetime',
      publicStats.archive.updated_at
    );
    await expect(sources.locator('[data-archive-checked] time')).toHaveAttribute(
      'datetime',
      publicStats.archive.checked_at
    );
    await expect(sources.locator('a[href$="/blacklist/address.json"]')).toBeVisible();
    await expect(sources.locator('a[href*="scam-database#"]')).toBeVisible();
    await expect(sources.locator('[data-release-expiry] time')).toHaveAttribute(
      'datetime',
      publicStats.expires_at
    );
    await expect(sources.locator('[data-review-counts] dd')).toHaveText(['129', '15']);
    await expect(sources.locator('[data-release-version]')).toHaveText(release.data_version);
    await expect(sources.locator('[data-release-root]')).toHaveText(release.root);
    const file = sources.locator('[data-release-download]');
    await expect(file).toHaveAttribute('download', 'fidesorigin-sepolia-12374710.json');
    const href = await file.getAttribute('href');
    expect(JSON.parse(decodeURIComponent(href!.split(',')[1]))).toMatchObject({
      data_version: release.data_version,
      root: release.root,
      block_number: release.block_number,
      evidence_at: publicStats.evidence_at,
      expires_at: publicStats.expires_at,
    });
    await expect(
      sources.locator('a[href="https://sepolia.etherscan.io/block/12374710"]')
    ).toBeVisible();
    const historical = sources.locator('a[href="/studio/intelligence-snapshot.json"]');
    await expect(historical).toContainText(digest.evidence_at.slice(0, 10));
    await expect(historical).toContainText(digest.sync.version.slice(0, 12));
    await expect(historical).toContainText(String(digest.sync.block_number));
    await expect(sources.locator('a[href="/studio/feed-snapshot.json"]')).toContainText(
      feeds.observedAt.slice(0, 10)
    );
    await expect(sources.locator('a[href="/studio/feed-snapshot.json"]')).toContainText(
      feeds.sanctions.root.slice(0, 14)
    );
    await expect(sources.locator('a[href$="/api/v1/public/stats"]')).toBeVisible();
    await page.setViewportSize({ width: 320, height: 720 });
    expect(await sources.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    await expect(sources.locator('code')).toHaveText('sepolia-attributed-v2');
    await expect(page.locator('body')).not.toContainText('5,364');
  });
}

test('a stale response cannot replace a newer build snapshot or be labelled live', async ({
  page,
}) => {
  const old = new Date(Date.parse(siteMetrics.generatedAt) - 86400000).toISOString();
  await page.route('**/api/v1/public/stats*', (route) =>
    route.fulfill({
      json: {
        ...publicStats,
        generated_at: old,
        evidence_at: new Date(Date.parse(old) - 60000).toISOString(),
        archive: { ...publicStats.archive, checked_at: null },
        expires_at: new Date(Date.parse(old) + 86400000).toISOString(),
      },
    })
  );
  await page.goto('/verification');
  await expect(page.locator('[data-metrics-status="cached"] time')).toHaveAttribute(
    'datetime',
    siteMetrics.evidenceAt
  );
  await expect(page.locator('[data-risk-total]')).toHaveText(siteMetrics.riskAddresses);
});

test('the source link opens the explanation and rechecks an older session observation', async ({
  page,
}) => {
  await page.addInitScript((metrics) => {
    const value = {
      ...metrics,
      methodology: 'sepolia-tagged-v1',
      riskAddresses: '2,674',
      phishingAddresses: '2,530',
      generatedAt: new Date(Date.parse(metrics.generatedAt) - 86400000).toISOString(),
    };
    sessionStorage.setItem(
      'fidesorigin:verified-metrics:' + metrics.methodology,
      JSON.stringify({ createdAt: Date.now(), value })
    );
  }, siteMetrics);
  let calls = 0;
  await page.route('**/api/v1/public/stats*', (route) => {
    calls++;
    return route.fulfill({ json: { ...publicStats, generated_at: new Date().toISOString() } });
  });
  await page.goto('/cn/verification#intelligence-method');
  await expect(page.locator('[data-metrics-status="live"]')).toBeVisible();
  expect(calls).toBe(1);
  await expect(page.locator('[data-risk-total]')).toHaveText('144');
  await expect(page.locator('#intelligence-method dd').last()).toBeVisible();
  await expect(page.locator('[data-release-version], [data-review-counts]')).toHaveCount(0);
});

test('restoring a frozen verification tab immediately invalidates the old release', async ({
  page,
}) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.route('**/api/v1/public/stats*', (route) =>
    route.fulfill({
      json: {
        ...publicStats,
        ...release,
        generated_at: new Date(now).toISOString(),
        evidence_at: new Date(now - 60_000).toISOString(),
        expires_at: new Date(now + 60_000).toISOString(),
      },
    })
  );
  await page.goto('/verification#intelligence-method');
  const summary = page.locator('[data-metrics-status="live"]');
  await expect(summary).toHaveAttribute('data-release-status', 'current');
  await page.clock.setSystemTime(now + 120_000);
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  );
  await expect(summary).toHaveAttribute('data-release-status', 'expired');
  await page.clock.setSystemTime(now);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(summary).toHaveAttribute('data-release-status', 'expired');
});

test('an old release remains expired even when its API response was just generated', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2030-01-01T00:00:00Z'));
  await page.route('**/api/v1/public/stats*', (route) =>
    route.fulfill({ json: { ...publicStats, generated_at: '2030-01-01T00:00:00Z' } })
  );
  await page.goto('/verification');
  const status = page.locator('[data-metrics-status="live"]');
  await expect(status).toHaveAttribute('data-release-status', 'expired');
  await expect(status).toContainText('Expired');
  await expect(status.locator('time')).toHaveAttribute('datetime', publicStats.evidence_at);
});

test('on mobile the floating button never covers an expanded metric or its source links', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/v1/public/stats*', (route) => route.fulfill({ json: publicStats }));
  await page.goto('/cn/verification#intelligence-method');
  const total = page.locator('[data-release-counts] dd').last();
  await expect(total).toBeVisible();
  await total.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    window.scrollBy(0, rect.top + rect.height / 2 - (innerHeight - 46));
  });
  await expect
    .poll(() =>
      total.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return document.elementFromPoint(rect.left + 6, rect.top + rect.height / 2) === node;
      })
    )
    .toBeTruthy();
  const scrollTop = page.locator('.scroll-top');
  await expect(scrollTop).toBeHidden();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(scrollTop).toBeVisible();
});
