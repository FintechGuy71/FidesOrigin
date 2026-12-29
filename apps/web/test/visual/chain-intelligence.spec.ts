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

test('verified asset labels and their event traces stay local and expire independently', async ({
  page,
}) => {
  const generated = new Date().toISOString();
  const expiry = Date.parse(generated) + 10 * 60000;
  const at = new Date(expiry - 27 * 3600000).toISOString();
  const current = snapshot(
    'restricted',
    [{ asset: 'USDT', address, block: 140, restricted: true, at }],
    true,
    { generated, eventAt: at }
  );
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.clock.install({ time: new Date(current.manifest.generated) });
  await mockIntelligence(page, current);
  await page.goto('/intelligence');
  await expect(page.locator('#issuerStatus')).toContainText('正式限制标签 1 条，涉及 1 个地址');
  const category = page.getByRole('button', { name: '正式限制标签' });
  await category.click();
  await page.getByRole('searchbox').fill(address);
  const result = page.locator('#results article');
  await expect(result).toContainText('USDT · 正式限制标签 · 需复核');
  await result.locator('summary').click();
  await expect(result).toContainText('ISSUER_RESTRICTED');
  await expect(result).toContainText(tx);
  await expect(result).toContainText('Sepolia 注册表');
  await page.clock.setSystemTime(expiry);
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  );
  await expect(page.locator('#issuerStatus')).toContainText('暂不可用');
  await expect(category).toHaveCount(0);
  await expect(result).not.toContainText('正式限制标签');
  await expect(result).toContainText('USDT · 未知');
  await expect(result).toContainText('历史回读 #140');
  expect(requests).toHaveLength(3);
});

test('a fresh download cannot extend a state read beyond 27 hours', async ({ page }) => {
  const generated = new Date().toISOString();
  const at = new Date(Date.parse(generated) - 28 * 3600000).toISOString();
  const current = snapshot(
    'restricted',
    [{ asset: 'USDT', address, block: 140, restricted: true, at }],
    true,
    { generated, eventAt: at }
  );
  await mockIntelligence(page, current);
  await page.goto('/intelligence');
  await expect(page.locator('#issuerStatus')).toContainText('暂不可用');
  const result = page.locator('#results article');
  await expect(result).toContainText('USDT · 未知');
  await expect(result).toContainText('历史回读 #140');
  await expect(result).not.toContainText('正式限制标签');
  await result.locator('summary').click();
  await expect(result).toContainText(tx);
});

test('watch detects promotion, ignores renewal and uses the verified label deadline', async ({
  page,
}) => {
  const generated = new Date().toISOString();
  const statuses = [{ asset: 'USDT', address, block: 140, restricted: true, at: generated }];
  const release = (minutes: number, pending = false) =>
    snapshot('restricted', statuses, true, { generated, minutes, pending });
  const current = release(160, true);
  await page.clock.install({ time: new Date(generated) });
  await mockIntelligence(page, current);
  await page.goto('/intelligence');
  await page.getByRole('button', { name: '加入观察' }).click();
  const watch = page.locator('#watchBody');
  await expect(watch).not.toContainText('有变化');
  Object.assign(current, release(160));
  await page.reload();
  await expect(watch).toContainText('有变化');
  await watch.getByRole('button', { name: '标为已读' }).click();
  Object.assign(current, release(165));
  await page.clock.setSystemTime(Date.parse(generated) + 140 * 60000);
  await page.reload();
  const result = page.locator('#results article');
  await expect(result).toContainText('USDT · 正式限制标签');
  await expect(result).toContainText('USDT · 受限');
  await expect(result).not.toContainText('未知');
  await expect(watch).not.toContainText('有变化');
  await page.clock.setSystemTime(Date.parse(generated) + 166 * 60000);
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  );
  await expect(result).toContainText('USDT · 未知');
  await expect(result).not.toContainText('正式限制标签');
  await expect(watch).toContainText('有变化');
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

test('users explicitly request and verify an issuer proof from the mainnet counts', async ({
  page,
}) => {
  const statuses = [
    { asset: 'USDT', address, block: 140, restricted: true, at: new Date().toISOString() },
  ];
  const { manifest } = snapshot('restricted', statuses, true);
  const evidence = { asset: 'USDT', address, tx, block: 125, idx: 1 };
  const requests: string[] = [];
  await page.route('**' + endpoint + '*', (route) => {
    const { search } = new URL(route.request().url());
    if (!search)
      return route.fulfill({
        json: {
          ...manifest,
          totals: { ...manifest.totals, chain_addresses: 1 },
          audit: { verified_facts: 1, events: 1 },
        },
      });
    requests.push(search);
    return route.fulfill({
      json: {
        ...manifest,
        coverage: { ...manifest.coverage, latest: manifest.generated },
        address,
        chain: 'eip155:1',
        statuses,
        events: [{ ...evidence, kind: 'restricted', at: statuses[0].at }],
        labels: [
          { ...evidence, state_block: 140, proof: [], code: 'ISSUER_RESTRICTED', action: 'REVIEW' },
        ],
      },
    });
  });
  await page.goto('/cn/verification#intelligence-method');
  const panel = page.locator('#issuer-labels');
  await expect(panel.locator('dd')).toHaveText(['1', '0', '1', '1']);
  await panel.getByRole('link', { name: /查询发行方标签/ }).click();
  const lookup = page.locator('#issuer-restrictions');
  const input = lookup.getByRole('searchbox');
  await expect(input).toBeVisible();
  await page.locator('.ac-search input').fill(address);
  await expect(input).toHaveValue('');
  await input.fill(address);
  expect(requests).toHaveLength(0);
  await lookup.getByRole('button').click();
  await expect(lookup).toContainText('USDT · 发行方限制');
  await expect(lookup.getByRole('link', { name: /查看限制交易/ })).toHaveAttribute(
    'href',
    'https://etherscan.io/tx/' + tx
  );
  expect(requests).toEqual(['?chain=eip155%3A1&address=' + address]);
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
