import { expect, test } from '@playwright/test';
import {
  address,
  endpoint,
  mockIntelligence,
  snapshot,
  tx,
} from './chain-intelligence-fixture.mjs';

test('download once per visit, then search and acknowledge evidence locally', async ({
  page,
  baseURL,
}) => {
  const current = snapshot();
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.method() + ' ' + request.url()));
  await mockIntelligence(page, current);
  await page.goto('/intelligence');
  await expect(page.getByRole('link', { name: /首页/ })).toHaveAttribute('href', '/cn');
  await expect(page.locator('#sources')).toContainText('Open Government Licence v3.0');
  const search = page.getByRole('searchbox');
  await search.fill(tx);
  await expect(page.locator('#results')).toContainText(address);
  await search.fill(tx.slice(2));
  await expect(page.locator('#results article')).toHaveCount(1, { timeout: 1500 });
  await page.getByRole('button', { name: '关联主体 uksl:42' }).click();
  await expect(search).toHaveValue('uksl:42');
  await page.getByRole('button', { name: '加入观察' }).click();
  const list = page.locator('#watchBody');
  await expect(list).toContainText('Ethereum');
  expect(requests).toEqual([
    'GET ' + baseURL + '/intelligence',
    'GET ' + baseURL + endpoint,
    'GET ' + baseURL + endpoint + '?format=gzip&sha256=' + current.manifest.sha256,
  ]);
  Object.assign(current, snapshot('released'));
  await page.getByRole('button', { name: '刷新快照' }).click();
  await expect(list).toContainText('有变化');
  await list.getByRole('button', { name: '标为已读' }).click();
  await page.reload();
  await expect(list).toContainText('Ethereum');
  await expect(list).not.toContainText('有变化');
  await expect(page.locator('#results')).toContainText('USDT · 已解除');
});

test('expired snapshots cannot imply a current issuer restriction, even after tab restore', async ({
  page,
}) => {
  const current = snapshot();
  await page.clock.install({ time: new Date(current.manifest.generated) });
  await mockIntelligence(page, current);
  await page.goto('/intelligence');
  await expect(page.locator('#results')).toContainText('USDT · 受限');
  await page.clock.setSystemTime(Date.parse(current.manifest.generated) + 4 * 3600_000);
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  );
  await expect(page.locator('#freshness')).toContainText('快照已过期');
  await expect(page.locator('#results')).toContainText('USDT · 未知');
  await page.clock.setSystemTime(Date.parse(current.manifest.generated));
  current.manifest.stale = true;
  await page.reload();
  await expect(page.locator('#freshness')).toContainText('快照已过期');
  await expect(page.locator('#results')).toContainText('USDT · 未知');
});

test('corrupt data leaves search unavailable until a verified retry', async ({ page }) => {
  const current = snapshot();
  const validDigest = current.manifest.sha256;
  current.manifest.sha256 = '0'.repeat(64);
  await mockIntelligence(page, current);
  await page.goto('/intelligence');
  await expect(page.locator('#stamp')).toContainText('校验失败');
  await expect(page.getByRole('searchbox')).toBeHidden();
  await expect(page.locator('article')).toHaveCount(0);
  current.manifest.sha256 = validDigest;
  await page.getByRole('button', { name: '刷新快照' }).click();
  await expect(page.locator('#results')).toContainText(address);
});

test('an invalid issuer read cannot be mistaken for clearance', async ({ page }) => {
  const invalid = { address, asset: 'USDC', block: 140, restricted: null };
  await mockIntelligence(page, snapshot('restricted', [invalid]));
  await page.goto('/intelligence');
  await expect(page.locator('#stamp')).toContainText('校验失败', { timeout: 1500 });
  await expect(page.getByRole('searchbox')).toBeHidden();
});

test('a release change during download refreshes the manifest once', async ({ page }) => {
  const current = snapshot();
  await mockIntelligence(page, current);
  let manifests = 0;
  page.on('request', (r) => {
    if (r.url().endsWith(endpoint)) manifests++;
  });
  await page.route(
    '**' + endpoint + '?format=gzip*',
    (route) => {
      Object.assign(current, snapshot('released'));
      return route.fulfill({ status: 409, json: { code: 'INTELLIGENCE_CHANGED' } });
    },
    { times: 1 }
  );
  await page.goto('/intelligence');
  await expect(page.locator('#results')).toContainText('USDT · 已解除', { timeout: 1500 });
  expect(manifests).toBe(2);
});

test('localized address checks offer a visible entry point without forwarding user input', async ({
  page,
}) => {
  for (const [prefix, label] of [
    ['', 'Explore on-chain evidence'],
    ['/cn', '链上情报台'],
    ['/tw', '鏈上情報台'],
    ['/jp', 'オンチェーン情報'],
  ]) {
    await page.goto(prefix + '/address-check');
    const link = page.locator('a[href="/intelligence"]');
    await expect(link).toBeVisible();
    await expect(link).toContainText(label);
    await expect(link).toHaveAttribute('hreflang', 'zh-CN');
  }
});
