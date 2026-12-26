import { expect, test } from '@playwright/test';
import sample from './public-stats.json';
import { siteMetrics } from '../../i18n/metrics.generated';

test('homepage counts verified identifiers once and reverts to the list on expiry', async ({ page }) => {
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
  await page.route('**/api/v1/public/stats*', route => route.fulfill({ json: stats }));
  await page.route('**/api/v1/public/onchain-profiles*', route => route.fulfill({ json: { onchain_profiles_total: 147 } }));
  await page.goto('/cn');
  const first = page.locator('.origin-metric').first();
  await expect(first).toContainText('风险地址 · 去重');
  await expect(first.locator('strong')).toHaveText('3,457');
  await first.getByRole('link').click();
  await expect(page.locator('[data-risk-union]')).toContainText('144 + 3,353 − 40 = 3,457');
  await expect(page.locator('[data-risk-total]')).toHaveText('144');
  await page.goto('/cn');
  await expect(first.locator('strong')).toHaveText('3,457');
  await page.clock.setSystemTime(now + 6*60000);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})));
  await expect(first.locator('strong')).toHaveText('144');
  await expect(first).toContainText('筛查名单收录地址');
});
