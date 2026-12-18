import { siteMetrics } from '../../i18n/metrics.generated';
import { expect, test } from '@playwright/test';
import publicStats from './stats-sample';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/public/onchain-profiles*', (route) =>
    route.fulfill({
      json: { onchain_profiles_total: 147 },
    })
  );
});

for (const locale of ['', '/cn', '/tw', '/jp']) {
  test(`source counts reconcile in the verification panel ${locale || 'en'}`, async ({ page }) => {
    await page.route('**/api/v1/public/stats*', (route) =>
      route.fulfill({
        json: {
          ...publicStats,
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
      '127', '5', '144', '144',
    ]);
    await expect(sources.locator('[data-archive-count]')).toHaveText('2,530');
    await expect(sources.locator('[data-archive-updated] time')).toHaveAttribute(
      'datetime', publicStats.archive.updated_at
    );
    await expect(sources.locator('[data-archive-checked] time')).toHaveAttribute(
      'datetime', publicStats.archive.checked_at
    );
    await expect(sources.locator('a[href$="/blacklist/address.json"]')).toBeVisible();
    await expect(sources.locator('a[href*="scam-database#"]')).toBeVisible();
    await expect(sources.locator('[data-release-expiry] time')).toHaveAttribute(
      'datetime', publicStats.expires_at
    );
    await expect(sources.locator('a[href="/studio/intelligence-snapshot.json"]')).toBeVisible();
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
});

test('an old release remains expired even when its API response was just generated', async ({ page }) => {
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
