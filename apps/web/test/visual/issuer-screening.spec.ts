import { expect, test } from '@playwright/test';
import { confirmedLow } from './screening-fixture';
import { address, snapshot, tx } from './chain-intelligence-fixture.mjs';

for (const [path, lang, review, expired] of [
  ['/', 'en', 'Review required', 'Evidence expired'],
  ['/cn/verification', 'cn', '需要复核', '证据已过期'],
  ['/tw/address-check', 'tw', '需要複核', '證據已過期'],
  ['/jp/demo', 'jp', '要確認', '有効期限が切れました'],
] as const) {
  test(
    path + ' verifies asset evidence in the existing form and expires the rating',
    async ({ page }) => {
      const now = Date.now();
      await page.clock.setFixedTime(new Date(now));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const demo = path.endsWith('/demo');
      const detailed = path.endsWith('/address-check');
      const at = new Date(now).toISOString();
      const statuses = [{ address, asset: 'USDT', block: 140, at, restricted: true }];
      const { manifest } = snapshot('restricted', statuses, true, {
        generated: new Date(now).toISOString(),
        minutes: 1,
      });
      const event = { address, asset: 'USDT', tx, idx: 1, block: 125 };
      const lookups: string[] = [];
      await page.route('**/v1/public/risk-check*', (route) => {
        const url = new URL(route.request().url());
        lookups.push(url.search);
        return route.fulfill({
          json: {
            ...confirmedLow(route, 4),
            issuer_screening: {
              status: 'match',
              risk_score: 75,
              transaction_authorized: false,
              action: 'review',
              evidence: {
                ...manifest,
                coverage: { ...manifest.coverage, latest: at },
                address,
                chain: 'eip155:1',
                statuses,
                events: [{ ...event, kind: 'restricted', at }],
                labels: [
                  {
                    ...event,
                    state_block: 140,
                    proof: [],
                    code: 'ISSUER_RESTRICTED',
                    action: 'REVIEW',
                  },
                ],
              },
            },
          },
        });
      });
      await page.goto(path);
      await page
        .locator(demo ? '#demo-address' : detailed ? '.ac-search input' : '#hero-address')
        .fill(address);
      expect(lookups).toHaveLength(0);
      await page
        .locator(demo ? '.demo-btn' : detailed ? '.ac-search button' : '.origin-screen-form button')
        .click();
      const result = page.locator(
        demo ? '#demo-result' : detailed ? '.ac-result' : '#hero-screen-result'
      );
      await expect(result).toContainText('MEDIUM');
      await expect(result).toContainText('Sepolia 4/100');
      await expect(result).toContainText('75/100');
      await expect(result).toContainText('USDT');
      await expect(result).toContainText(review);
      await expect(result).not.toContainText(/LOW|Screening passed|筛查通过|篩查通過|審査通過/);
      expect(lookups).toHaveLength(1);
      expect(Object.fromEntries(new URLSearchParams(lookups[0]))).toEqual({
        address,
        chainId: '11155111',
        lang,
        include_issuer: 'true',
      });
      await page.clock.setFixedTime(new Date(now + 65000));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(result).toContainText(expired);
      await expect(result).not.toContainText('75/100');
    }
  );
}
