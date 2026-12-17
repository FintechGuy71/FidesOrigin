import { expect, test } from '@playwright/test';
import { EVIDENCE_VERSION, RELEASE_URL } from '../../lib/verification-release.mjs';
import deployment from '../../../../packages/config/deployments.json';
import sdk from '../../../../packages/sdk/package.json';

for (const [prefix, internal, offChain, candidate] of [
  ['', 'internal', 'off-chain', 'Release candidate'],
  ['/cn', '内部', '链下', '候选版'],
  ['/tw', '內部', '鏈下', '候選版'],
  ['/jp', '社内', 'オフチェーン', 'リリース候補版'],
]) {
  test(`legal disclosures identify the software and data flows in ${prefix || 'English'}`, async ({
    page,
  }) => {
    const content = page.locator('.legal-page');
    await page.goto(prefix + '/terms');
    await expect(content).toContainText('BUSL-1.1');
    await expect(content.locator('a[href$="/LICENSE"]')).toHaveCount(1);
    await expect(content.locator('a[href$="/packages/sdk/package.json"]')).toContainText('SDK');
    await expect(content).toContainText('MIT');
    if (prefix) await expect(content).not.toContainText('binding arbitration');

    await page.goto(prefix + '/privacy');
    for (const field of [
      offChain,
      '/api/v1/public/risk-check',
      '/api/v1/contact',
      'HttpOnly',
      'Web Vitals',
      'Resend',
    ]) {
      await expect(content).toContainText(field);
    }
  });

  test(`review scope and release versions in ${prefix || 'English'}`, async ({ page }) => {
    await page.goto(prefix + '/about');
    await expect(page.locator('.about-mission')).toContainText(internal);
    await expect(page.locator('.values-grid')).toContainText(offChain);
    await page.locator(`.about-mission a[href="${prefix}/security"]`).click();
    await expect(page.locator('.sec-hero')).toContainText(internal);
    await expect(page.locator('.audit-stats')).not.toContainText('300+');
    await expect(page.locator('.audit-card')).toHaveCount(3);
    await expect(page.locator('.audit-card').filter({ hasText: /CertiK|Stripe|CNCF/ })).toHaveCount(
      0
    );

    await page.locator(`.section-intro a[href="${prefix}/changelog"]`).click();
    const versions = page.locator('.cl-hero');
    await expect(versions.locator(`a[href="${RELEASE_URL}"]`)).toContainText(EVIDENCE_VERSION);
    await expect(versions).toContainText(`Sepolia v${deployment.version}`);
    await expect(versions.locator('a[href$="/sdk/package.json"]')).toContainText(
      `REST SDK v${sdk.version} · ${candidate}`
    );
    const entries = page.locator('.timeline-item');
    await expect(entries.filter({ hasText: 'v3.1.0' })).toContainText('449');
    await expect(entries.filter({ hasText: 'v3.3.4' })).toContainText('450');
    await expect(entries.filter({ hasText: 'v2.7.0' })).toContainText('391');
  });
}
