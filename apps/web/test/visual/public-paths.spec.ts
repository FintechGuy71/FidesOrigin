import { test, expect } from '@playwright/test';

for (const [prefix, language] of [
  ['', 'en'],
  ['/cn', 'zh-CN'],
  ['/tw', 'zh-TW'],
  ['/jp', 'ja'],
]) {
  test(`public journeys retain ${language} without an admin login`, async ({ page }) => {
    await page.route('**/api/v1/public/**', (route) => route.abort());
    await page.goto(prefix || '/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
    await expect(page.locator('.origin-actions .fio-btn-primary')).toHaveAttribute(
      'href',
      prefix + '/contact'
    );
    await expect(page.locator('.origin-secondary')).toHaveAttribute(
      'href',
      prefix + '/verification'
    );
    await expect(page.locator('footer a[href$="/case-studies"]')).toHaveAttribute(
      'href',
      prefix + '/case-studies'
    );
    await expect(page.locator('footer a[href$="/LICENSE"]')).toContainText('BUSL-1.1');
    for (const route of ['/contact', '/case-studies', '/pricing']) {
      const url = prefix + route;
      const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        'https://fidesorigin.com' + url
      );
      await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
    }
    await expect(page.locator('.pricing-card.featured a')).toHaveAttribute(
      'href',
      prefix + '/contact'
    );
    await expect(page.locator('.pricing-card.featured')).toContainText('Sepolia');
    const labels = await page.locator('.pricing-features .missing').allTextContents();
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(label).toMatch(/not included|不含|不包含|対象外/i);
  });
}
