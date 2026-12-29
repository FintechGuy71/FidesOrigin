import { expect, test } from '@playwright/test';
import sample from './public-stats.json';
import { siteMetrics } from '../../i18n/metrics.generated';

test('static homepage never paints a daily count as the risk headline', async ({ browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    for (const path of ['/', '/cn', '/tw', '/jp']) {
      await page.goto(path);
      await expect(page.locator('.origin-metric').first().locator('strong')).toHaveText('—');
    }
  } finally {
    await page.close();
  }
});

test('homepage counts verified identifiers once and withholds expired totals', async ({ page }) => {
  expect('riskUnion' in siteMetrics && siteMetrics.riskUnion != null).toBe(false);
  const now = Date.now();
  await page.clock.install({ time: new Date(now) });
  const stats = {
    ...sample,
    generated_at: new Date(now).toISOString(),
    evidence_at: new Date(now - 30000).toISOString(),
    expires_at: new Date(now + 3600000).toISOString(),
    data_version: 'ab'.repeat(32), block_number: 196, root: '0x' + '19'.repeat(32),
    risk_union: {
      methodology: 'evm-address-union-v1', total: 3457, screening: 144, issuer_addresses: 3353,
      issuer_labels: 3391, overlap: 40, issuer_root: '0x' + 'dd'.repeat(32), issuer_block: 990,
      issuer_generated_at: new Date(now - 60000).toISOString(),
      expires_at: new Date(now + 5*60000).toISOString(),
    },
  };
  let firstRead = true;
  await page.route('**/api/v1/public/stats*', route => {
    const json = firstRead ? { ...stats, risk_union: null } : stats;
    firstRead = false;
    return route.fulfill({ json });
  });
  await page.route('**/api/v1/public/onchain-profiles*', route => route.fulfill({ json: { onchain_profiles_total: 147 } }));
  await page.goto('/cn');
  const first = page.locator('.origin-metric').first();
  await expect(page.locator('[data-metrics-status="live"]').first()).toBeVisible();
  await expect(first.locator('strong')).toHaveText('—');
  await expect(first.locator('strong')).toHaveAccessibleDescription('去重数据待核验');
  await page.clock.fastForward(7000);
  await expect(first).toContainText('风险地址 · 去重');
  await expect(first.locator('strong')).toHaveText('3,457');
  await first.getByRole('link').click();
  await expect(page.locator('[data-risk-union]')).toContainText('144 + 3,353 − 40 = 3,457');
  await expect(page.locator('[data-risk-total]')).toHaveText('144');
  await page.goto('/cn');
  await expect(first.locator('strong')).toHaveText('3,457');
  await page.clock.setSystemTime(now + 6*60000);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})));
  await expect(first.locator('strong')).toHaveText('—');
  await expect(first).toContainText('风险地址 · 去重');
});

test('homepage retains a dated union across a short rotation gap and rechecks automatically', async ({ page }) => {
  const now = Date.now();
  await page.clock.install({ time: new Date(now) });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let requests = 0;
  await page.route('**/api/v1/public/stats*', route => {
    requests++;
    const updated = requests >= 3;
    return route.fulfill({ json: {
      ...sample,
      generated_at: new Date(now + (requests - 1) * 30000).toISOString(),
      evidence_at: new Date(now - 30000).toISOString(),
      expires_at: new Date(now + 3600000).toISOString(),
      data_version: 'ab'.repeat(32), block_number: 196, root: '0x' + '19'.repeat(32),
      risk_union: requests === 2 ? null : {
        methodology: 'evm-address-union-v1', total: 3532, screening: 144,
        issuer_addresses: updated ? 3428 : 3422, issuer_labels: updated ? 3472 : 3460,
        overlap: updated ? 40 : 34, issuer_root: '0x' + (updated ? 'ee' : 'dd').repeat(32),
        issuer_block: updated ? 1000 : 990, issuer_generated_at: new Date(now - 60000).toISOString(),
        expires_at: new Date(now + 300000).toISOString(),
      },
    } });
  });
  await page.route('**/api/v1/public/onchain-profiles*', route => route.fulfill({ json: { onchain_profiles_total: 147 } }));
  await page.goto('/cn');
  const count = page.locator('.origin-metric').first().locator('strong');
  await expect(count).toHaveText('3,532');
  await page.clock.fastForward(65_000);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('[data-metrics-status="cached"]').first()).toBeVisible();
  await expect(count).toHaveText('3,532');
  await page.clock.fastForward(7000);
  await expect(page.locator('[data-metrics-status="live"]').first()).toBeVisible();
  await expect(count).toHaveText('3,532');
  expect(requests).toBe(3);
});
