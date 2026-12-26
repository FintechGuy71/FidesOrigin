import { expect, test } from '@playwright/test';
import sample from './public-stats.json';
import { siteMetrics } from '../../i18n/metrics.generated';
import { mockIntelligence, snapshot } from './chain-intelligence-fixture.mjs';

test('a newly generated response cannot roll back the build evidence on first load', async ({
  page,
}) => {
  const old = Date.parse(siteMetrics.evidenceAt) - 60000;
  await page.route('**/api/v1/public/stats*', (route) =>
    route.fulfill({
      json: {
        ...sample,
        generated_at: new Date().toISOString(),
        evidence_at: new Date(old).toISOString(),
        archive: { ...sample.archive, checked_at: null },
        expires_at: new Date(old + 86400000).toISOString(),
      },
    })
  );
  await page.route('**/api/v1/public/onchain-profiles*', (route) =>
    route.fulfill({ json: { onchain_profiles_total: 155 } })
  );
  await page.goto('/cn/verification');
  await expect(
    page.locator('[data-metrics-status="cached"][data-profiles-status="live"] time')
  ).toHaveAttribute('datetime', siteMetrics.evidenceAt);
});

test('source labels follow the active screening version and keep multi-chain evidence separate', async ({
  page,
}) => {
  const now = Date.now();
  const stats = {
    ...sample,
    risk_addresses_total: 151,
    sanctions_addresses: 151,
    sources: { ...sample.sources, ofac: 131, uksl: 7, opensanctions: 150 },
    evidence_at: new Date(now - 60000).toISOString(),
    generated_at: new Date(now).toISOString(),
    expires_at: new Date(now + 3600000).toISOString(),
  };
  await page.route('**/api/v1/public/stats*', (route) => route.fulfill({ json: stats }));
  await page.route('**/api/v1/public/onchain-profiles*', (route) =>
    route.fulfill({ json: { onchain_profiles_total: 147 } })
  );
  const current = snapshot();
  Object.assign(current.manifest, {
    transaction_authorized: false,
    audit: { verified_facts: 24500, events: 3830 },
  });
  Object.assign(current.manifest.totals, {
    facts: 24500,
    chain_addresses: 21634,
    issuer_events: 3830,
    states: 3752,
  });
  await mockIntelligence(page, current);
  await page.goto('/cn');
  const figure = page.locator('#features .studio-key').first();
  await expect(figure.locator('.studio-note small')).toHaveText([/131$/, /7$/, /150$/, /2530$/]);
  await expect(figure.locator('.studio-summary')).toContainText(stats.evidence_at.slice(0, 10));
  await figure.locator('.studio-summary a').click();
  await expect(page.locator('[data-risk-total]')).toHaveText('151');
  const panel = page.locator('#public-intelligence');
  await expect(panel).toContainText('21,634');
  await expect(panel).toContainText('24,500');
  await expect(panel).toContainText('3,830');
  await expect(panel.locator('a[href="/intelligence"]')).toBeVisible();
});
