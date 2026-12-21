import { test, expect } from '@playwright/test';

const stats = {
  today_blocked: { value: 12, change: 4 },
  risk_addresses: {
    value: 144,
    change: null,
    methodology: 'sepolia-attributed-v2',
    release_status: 'current',
    data_version: 'ab'.repeat(32),
    block_number: 188,
    root: '0x' + '39'.repeat(32),
    evidence_at: new Date(Date.now() - 60_000).toISOString(),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  },
  compliance_rate: { value: null, change: null },
  monitored_transactions: { value: 1200, change: 8 },
  risk_trend: [
    { time: '10:00', score: 18 },
    { time: '11:00', score: 42 },
  ],
};

test('admin dashboard requires a session and completes the real login state transition', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({ status: 401, contentType: 'application/json', body: '{}' })
  );
  await page.route('**/api/v1/auth/login', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
  await page.route('**/api/v1/dashboard/stats', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ stats }) })
  );
  await page.route('**/api/v1/dashboard/events', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ events: [] }),
    })
  );
  await page.goto('/admin/dashboard', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '管理员登录' })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('登录卡片双语');
  await expect(page.getByLabel('管理员用户名')).toHaveAttribute('required', '');
  await expect(page.getByLabel('管理员密码')).toHaveAttribute('required', '');
  await page.getByLabel('管理员用户名').fill('release-check');
  await page.getByLabel('管理员密码').fill('not-a-real-password');
  /* 按钮文本双语化后（PR #259）精确名从「登录」变为「登录 / Sign in」。 */
  await page.getByRole('button', { name: '登录 / Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: '运营仪表盘' })).toBeVisible();
  await expect(page.getByText('12', { exact: true })).toBeVisible();
  await expect(page.getByText('144', { exact: true })).toBeVisible();
  await expect(page.getByText('Sepolia · 去重 · 版本 abababab', { exact: true })).toBeVisible();
  await expect(page.getByText('暂无数据', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('0%', { exact: true })).toHaveCount(0);
  await expect(page.getByText('+4 较昨日', { exact: true })).toBeVisible();
  await expect(page.getByText('+0% 较昨日', { exact: true })).toHaveCount(0);
  await expect(page.getByText('暂无风险事件', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '地址查询' })).toHaveAttribute(
    'href',
    '/cn/address-check'
  );
  await expect(page.getByRole('main')).not.toContainText('即将上线');
});

test('dashboard cannot display row-derived counts and percentages from a legacy server', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v1/dashboard/events', (route) =>
    route.fulfill({
      json: { events: [{ id: 'event-1', type: 'Screening', status: 'CONFIRMED', risk: 'HIGH' }] },
    })
  );
  await page.route('**/api/v1/dashboard/stats', (route) =>
    route.fulfill({
      json: {
        ...stats,
        risk_addresses: { value: 276, change: null },
        compliance_rate: { value: 94.85, change: null },
      },
    })
  );
  await page.goto('/admin/dashboard', { waitUntil: 'networkidle' });
  await expect(page.getByText('12', { exact: true })).toBeVisible();
  await expect(page.getByText('276', { exact: true })).toHaveCount(0);
  await expect(page.getByText('94.85%', { exact: true })).toHaveCount(0);
  await expect(page.getByText('暂无数据', { exact: true })).toHaveCount(2);
  await expect(page.getByText('已确认', { exact: true })).toBeVisible();
  await expect(page.getByText('已拦截', { exact: true })).toHaveCount(0);
});

test('dashboard withdraws a release count at expiry without a network refresh', async ({
  page,
}) => {
  const now = Date.now();
  await page.clock.install({ time: new Date(now) });
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v1/dashboard/events', (route) =>
    route.fulfill({ json: { events: [] } })
  );
  await page.route('**/api/v1/dashboard/stats', (route) =>
    route.fulfill({
      json: {
        ...stats,
        risk_addresses: {
          ...stats.risk_addresses,
          evidence_at: new Date(now - 5000).toISOString(),
          expires_at: new Date(now + 12_000).toISOString(),
        },
      },
    })
  );
  await page.goto('/admin/dashboard', { waitUntil: 'networkidle' });
  await expect(page.getByText('144', { exact: true })).toBeVisible();
  await page.clock.fastForward(13_000);
  await expect(page.getByText('144', { exact: true })).toHaveCount(0);
  await expect(page.getByText('证据已过期', { exact: true })).toBeVisible();
});

test('admin login and mocked dashboard stay within a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
  await page.route('**/api/v1/dashboard/stats', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ stats }) })
  );
  await page.route('**/api/v1/dashboard/events', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ events: [] }),
    })
  );
  await page.goto('/admin/dashboard', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '运营仪表盘' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test('contract console navigation and modal close paths remain operational', async ({ page }) => {
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
  await page.goto('/admin/', { waitUntil: 'networkidle' });
  await expect(page.locator('#dashboard')).toHaveClass(/active/);
  await page.locator('.nav-item[data-page="tags"]').click();
  await expect(page.locator('#tags')).toHaveClass(/active/);
  await page.locator('[data-action="openTagModal"]').click();
  await expect(page.locator('#tagModal')).toHaveClass(/active/);
  await page.locator('#tagModal [data-action="closeModal"]').click();
  await expect(page.locator('#tagModal')).not.toHaveClass(/active/);
});

test('standalone admin uses canonical-independent asset URLs and aligned CSP', async ({
  request,
}) => {
  const response = await request.get('/admin/');
  expect(response.ok()).toBeTruthy();
  const html = await response.text();
  expect(html).toContain('href="/admin/admin-theme.css"');
  expect(html).toContain('src="/admin/admin-config.js"');
  expect(html).toContain('src="/admin/admin.js"');
  expect(html).toContain("script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com");
});
