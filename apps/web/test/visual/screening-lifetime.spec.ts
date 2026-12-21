import { expect, test, type Page, type Route } from '@playwright/test';
import { confirmedLow } from './screening-fixture';

const address = '0x' + '1'.repeat(40);

function checker(page: Page, route: string) {
  const demo = route.endsWith('/demo');
  const detailed = route.endsWith('/address-check');
  return {
    input: page.locator(demo ? '#demo-address' : detailed ? '.ac-search input' : '#hero-address'),
    submit: page.locator(
      demo ? '.demo-btn' : detailed ? '.ac-search button' : '.origin-screen-form button'
    ),
    result: page.locator(demo ? '#demo-result' : detailed ? '.ac-result' : '#hero-screen-result'),
  };
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('https://api.studio.thegraph.com/**', (route) =>
    route.fulfill({ json: { data: { protocolStats: null, riskProfile: null } } })
  );
});

test('demo tabs keep stable panel relationships and a single editable address', async ({
  page,
}) => {
  await page.goto('/demo');
  const tabs = page.getByRole('tab');
  const panels = page.locator('[role=tabpanel]');
  await expect(tabs).toHaveCount(2);
  await expect(panels).toHaveCount(2);
  const initial = await panels.elementHandles();
  await page.locator('#demo-address').fill(address);
  for (const selected of [0, 1, 0]) {
    await tabs.nth(selected).click();
    for (const index of [0, 1]) {
      const tab = tabs.nth(index);
      const panel = panels.nth(index);
      await expect(tab).toHaveAttribute('aria-selected', String(index === selected));
      await expect(panel).toHaveAttribute('aria-labelledby', (await tab.getAttribute('id'))!);
      await expect(panel).toHaveAttribute('id', (await tab.getAttribute('aria-controls'))!);
      await expect(panel).toBeVisible({ visible: index === selected });
      expect(await initial[index].evaluate((el) => el.isConnected)).toBe(true);
    }
    await expect(page.locator('#demo-address')).toHaveCount(1);
    await expect(page.getByRole('tabpanel').getByRole('textbox')).toHaveValue(address);
  }
});

test('the address checker waits through a 27 second cold start without falling back', async ({
  page,
}) => {
  await page.clock.install();
  let held!: Route;
  await page.route('**/v1/public/risk-check*', (r) => {
    held = r;
  });
  const { input, submit, result } = checker(page, '/address-check');
  await page.goto('/address-check');
  await input.fill(address);
  await submit.click();
  await expect.poll(() => !!held).toBe(true);
  await page.clock.fastForward(27_308);
  await expect(result.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(submit).toBeDisabled();
  await held.fulfill({ json: confirmedLow(held) });
  await expect(result).toContainText('Low Risk');
  await expect(result).toContainText('FidesOrigin Backend');
  await expect(result.getByRole('button')).toHaveCount(0);
});

test('verification revokes a passing no-match at expiry even when no new query is made', async ({
  page,
}) => {
  await page.clock.install();
  await page.route('**/v1/public/risk-check*', (route) =>
    route.fulfill({
      json: {
        ...confirmedLow(route),
        risk_level: 'UNKNOWN',
        known_address: false,
        status: 'NOT_STORED',
      },
    })
  );
  const route = '/cn/verification';
  const { input, submit, result } = checker(page, route);
  await page.goto(route);
  await input.fill(address);
  await submit.click();
  await expect(result).toContainText('筛查通过');
  await page.clock.fastForward(660_000);
  await expect(result).toContainText('证据已过期，请重新查询');
  await expect(result).not.toContainText('筛查通过');
});

test('moving the clock backwards cannot extend an accepted verdict', async ({ page }) => {
  await page.clock.install();
  await page.route('**/v1/public/risk-check*', (r) => r.fulfill({ json: confirmedLow(r) }));
  const { input, submit, result } = checker(page, '/demo');
  await page.goto('/demo');
  await input.fill(address);
  await submit.click();
  await expect(result).toContainText('LOW');
  await page.clock.setSystemTime(new Date(Date.now() - 3_600_000));
  await page.clock.fastForward(660_000);
  await expect(result).toContainText('Evidence expired');
  await expect(result).not.toContainText('LOW');
});

test('a late reply cannot replace a newer result after cancellation', async ({ page }) => {
  await page.clock.install();
  // Simulate a transport which finishes reading a cancelled response.
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) =>
      original(
        input,
        String(input).includes('/risk-check?') ? { ...init, signal: undefined } : init
      );
  });
  let late!: Route;
  await page.route('**/v1/public/risk-check*', (r) => {
    if (!late) {
      late = r;
      return;
    }
    return r.fulfill({ json: { risk_level: 'HIGH', risk_score: 90, tags: ['REVIEW'] } });
  });
  const { input, submit, result } = checker(page, '/demo');
  await page.goto('/demo');
  await input.fill(address);
  await submit.click();
  await expect.poll(() => !!late).toBe(true);
  await page.clock.fastForward(8_100);
  await result.getByRole('button', { name: 'Cancel' }).click();
  await input.fill('0x' + '2'.repeat(40));
  await submit.click();
  await expect(result).toContainText('HIGH');
  await late.fulfill({ json: confirmedLow(late) });
  await page.waitForLoadState('networkidle');
  await expect(result).toContainText('HIGH');
  await expect(result).not.toContainText('LOW');
});

test('a lookup hitting the full deadline leaves no verdict and permits another query', async ({
  page,
}) => {
  await page.clock.install();
  let held!: Route;
  await page.route('**/v1/public/risk-check*', (r) => {
    held = r;
  });
  const { input, submit, result } = checker(page, '/cn');
  await page.goto('/cn');
  await input.fill(address);
  await submit.click();
  await expect.poll(() => !!held).toBe(true);
  await page.clock.fastForward(60_100);
  await expect(result).toContainText('查询超时');
  await expect(result).not.toContainText('筛查通过');
  await expect(submit).toBeEnabled();
  await held.abort().catch(() => {});
});

test('an address record conflict requires review and never falls back to an index', async ({
  page,
}) => {
  await page.route('**/v1/public/risk-check*', (route) =>
    route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
  );
  let lookups = 0;
  await page.route('https://api.studio.thegraph.com/**', (route) => {
    if (route.request().postData()?.includes(address)) lookups++;
    return route.fulfill({ json: { data: { protocolStats: null, riskProfile: null } } });
  });
  const path = '/cn/address-check';
  await page.goto(path);
  const { input, submit, result } = checker(page, path);
  await input.fill(address);
  await submit.click();
  await expect(result).toContainText('记录存在冲突');
  await expect(result.locator('.risk-safe')).toHaveCount(0);
  expect(lookups).toBe(0);
});

test('an unverified LOW index result after API failure never becomes a pass', async ({ page }) => {
  await page.route('**/v1/public/risk-check*', (r) => r.fulfill({ status: 503, json: {} }));
  await page.route('https://api.studio.thegraph.com/**', (r) =>
    r.fulfill({
      json: {
        data: {
          riskProfile: { id: address, riskScore: '0', tier: 'LOW', isSanctioned: false, tags: [] },
        },
      },
    })
  );
  const { input, submit, result } = checker(page, '/address-check');
  await page.goto('/address-check');
  await input.fill(address);
  await submit.click();
  await expect(result).toContainText('Index freshness unverified');
  await expect(result).toContainText('UNKNOWN');
  await expect(result).not.toContainText(/Low Risk|Screening passed/);
  await expect(result.locator('.risk-safe')).toHaveCount(0);
});

for (const [prefix, message] of [
  ['', 'Evidence expired'],
  ['/cn', '证据已过期'],
  ['/tw', '證據已過期'],
  ['/jp', '有効期限が切れました'],
] as const) {
  for (const [screen, event] of [
    ['', 'pageshow'],
    ['/verification', 'focus'],
    ['/demo', 'visibilitychange'],
    ['/address-check', 'focus'],
  ] as const) {
    const route = prefix + screen || '/';
    test(`${route} removes the LOW verdict on ${event} and requires fresh evidence`, async ({
      page,
    }) => {
      const start = Date.now();
      await page.clock.setFixedTime(new Date(start));
      // A single release has one deadline, even across distinct addresses and lookups.
      const releaseExpiry = new Date(start + 600_000).toISOString();
      await page.route('**/v1/public/risk-check*', (r) => {
        const reply = confirmedLow(r);
        reply.screening.expires_at = releaseExpiry;
        return r.fulfill({ json: reply });
      });
      const { input, submit, result } = checker(page, route);
      await page.goto(route);
      await input.fill(address);
      await submit.click();
      await expect(result).toContainText('LOW');
      // Change wall time without running timers, as on a suspended phone.
      await page.clock.setFixedTime(new Date(start + 660_000));
      await page.evaluate((name) => {
        const target = name === 'visibilitychange' ? document : window;
        target.dispatchEvent(new Event(name));
      }, event);
      await expect(result).toContainText(message);
      await expect(result).not.toContainText('LOW');
      await expect(result).not.toHaveClass(/\bsafe\b/);
      await expect(result.locator('.risk-safe')).toHaveCount(0);
      await page.clock.setFixedTime(new Date(start));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      if (route.endsWith('/demo')) await page.getByRole('tab').nth(1).click();
      await expect(result).toContainText(message);
      const nextAddress = screen === '/address-check' ? '0x' + '2'.repeat(40) : address;
      if (nextAddress !== address) await input.fill(nextAddress);
      await submit.click();
      await expect(result).toContainText('LOW');
      if (nextAddress !== address) await expect(result).toContainText(nextAddress);
    });
  }
}
