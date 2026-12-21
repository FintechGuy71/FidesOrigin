import { confirmedLow } from './screening-fixture';
import { test, expect, type Page } from '@playwright/test';
import screeningTotals from './protocol-stats.json';

async function observeCopyPayload(page: Page, denyPermission = false) {
  await page.addInitScript(
    ({ deny }) => {
      const observed = window as unknown as { __copyPayload?: string; __copyEvents?: number };
      const original = navigator.clipboard?.writeText?.bind(navigator.clipboard);
      if (original) {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: async (text: string) => {
            observed.__copyPayload = text;
            if (deny) throw new DOMException('Intentional permission denial', 'NotAllowedError');
            return original(text);
          },
        });
      }
      document.addEventListener('copy', () => {
        observed.__copyEvents = (observed.__copyEvents || 0) + 1;
        observed.__copyPayload = window.getSelection()?.toString() || observed.__copyPayload;
      });
    },
    { deny: denyPermission }
  );
}

test('documentation copy control invokes the real clipboard with the displayed code', async ({
  page,
}) => {
  await observeCopyPayload(page);
  await page.goto('/docs', { waitUntil: 'networkidle' });
  const copy = page.locator('.docs-code-copy').first();
  await expect(copy).toHaveAttribute('aria-live', 'polite');
  const code = await copy
    .locator("xpath=ancestor::div[contains(@class,'docs-code-block')]")
    .locator('pre')
    .textContent();
  await copy.click();
  await expect(copy).toHaveText('Copied');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __copyPayload?: string }).__copyPayload)
    )
    .toBe(code);
});

test('documentation copy falls back after permission denial and reports total failure', async ({
  page,
}) => {
  await observeCopyPayload(page, true);
  await page.goto('/docs', { waitUntil: 'networkidle' });
  const copy = page.locator('.docs-code-copy').first();
  await expect(copy).toHaveAttribute('aria-live', 'polite');
  await copy.click();
  await expect(copy).toHaveText('Copied');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __copyEvents?: number }).__copyEvents))
    .toBe(1);
  await page.evaluate(() => {
    document.execCommand = () => false;
  });
  await copy.click();
  await expect(copy).toHaveText('Copy failed');
  await expect(copy).toHaveAttribute('aria-label', 'Copy failed');
});

test('mobile code copy scrolls clear of the scroll-to-top control', async ({ page }) => {
  await observeCopyPayload(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/docs/sdk', { waitUntil: 'networkidle' });
  const copy = page.locator('.docs-code-copy').nth(2);
  await copy.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const absoluteCenter = window.scrollY + rect.top + rect.height / 2;
    window.scrollTo(0, absoluteCenter - 818);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
  await expect(page.locator('.scroll-top.visible')).toBeVisible();
  await copy.scrollIntoViewIfNeeded();
  const hitAllowed = await copy.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return (
      document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === element
    );
  });
  expect(hitAllowed).toBe(true);
  const code = await copy
    .locator("xpath=ancestor::div[contains(@class,'docs-code-block')]")
    .locator('pre')
    .textContent();
  await copy.click();
  await expect(copy).toHaveText('Copied');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __copyPayload?: string }).__copyPayload)
    )
    .toBe(code);
});

test('the language menu stays opaque throughout its opening motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/', { waitUntil: 'networkidle' });
  // Hold the actual entrance animation so a fast frame cannot hide a contrast regression.
  await page.addStyleTag({ content: '#lang-menu { animation-play-state: paused !important; }' });
  await page.locator('button[aria-haspopup="menu"]').click();
  const menu = page.locator('#lang-menu');
  await expect(menu.locator('a.active')).toBeVisible();
  const opacity = await menu.evaluate((element) => {
    const animations = element.getAnimations();
    return [0, 0.25, 0.5, 0.75, 1].map((progress) => {
      for (const animation of animations) {
        const duration = animation.effect?.getTiming().duration;
        if (typeof duration === 'number') animation.currentTime = progress * duration;
      }
      return getComputedStyle(element).opacity;
    });
  });
  expect(opacity).toEqual(['1', '1', '1', '1', '1']);
});

for (const control of ['keyboard', 'pointer'] as const) {
  test(`demo tabs with ${control} activation render both distinct API results`, async ({
    page,
  }) => {
    let requests = 0;
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.route('**/v1/public/risk-check*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          risk_score: ++requests === 1 ? 100 : 98,
          risk_level: 'critical',
          tags: ['OFAC_SDN_ADVANCED'],
          risk_factors: [{ name: 'OFAC SDN' }],
          transactions_count: 4,
          last_updated_at: '2026-11-28',
        }),
      })
    );
    await page.goto('/demo', { waitUntil: 'networkidle' });
    const activate = async (name: string, key: 'Enter' | 'Space') => {
      const button = page.getByRole('button', { name, exact: true });
      await expect(button).toBeEnabled();
      if (control === 'keyboard') {
        const selected = page.getByRole('tab', { selected: true });
        await expect(selected).toHaveAttribute('tabindex', '0');
        await selected.focus();
        await page.keyboard.press('Tab');
        await expect(page.locator('#demo-address')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(button).toBeFocused();
        await page.keyboard.press(key);
        return;
      }
      // WebKit can start scrolling an already visible button halfway through
      // a locator click. Use the hit target on screen and keep smooth motion on.
      await expect(button).toBeInViewport({ ratio: 1 });
      const box = await button.boundingBox();
      if (!box) throw new Error('No visible demo action');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: 120 });
    };
    const screenTab = page.getByRole('tab', { name: 'Address Screening' });
    await expect(screenTab).toHaveAttribute('aria-selected', 'true');
    await activate('Screen Address', 'Enter');
    await expect(page.locator('#demo-panel-screen')).toContainText('CRITICAL');
    await expect(page.locator('#demo-panel-screen')).toContainText('100/100');
    expect(requests).toBe(1);
    const historical = 'Historical risk tag (cannot confirm list membership)';
    await expect(page.locator('#demo-panel-screen')).toContainText(historical);
    await expect(page.locator('#demo-panel-screen')).not.toContainText('OFAC_SDN_ADVANCED');
    await screenTab.focus();
    await page.keyboard.press('ArrowRight');
    const riskTab = page.getByRole('tab', { name: 'Risk Score', exact: true });
    await expect(riskTab).toBeFocused();
    await expect(riskTab).toHaveAttribute('aria-selected', 'true');
    await activate('Check Risk', 'Space');
    await expect(page.locator('#demo-panel-risk')).toContainText('98/100');
    expect(requests).toBe(2);
    await expect(page.locator('#demo-panel-risk')).toContainText(historical);
    await expect(page.locator('#demo-panel-risk')).not.toContainText('OFAC SDN');
    await expect(page.locator('#demo-panel-risk')).toHaveCSS('opacity', '1');
    await expect(page.locator('#demo-panel-risk .demo-result')).toHaveAttribute('role', 'status');
  });
}

for (const [verdict, score] of [
  ['LOW', 5],
  ['HIGH', 95],
] as const) {
  test(`demo ${verdict} result keeps the entire address readable on phones`, async ({ page }) => {
    const address = '0x' + 'abc123'.repeat(6) + 'def4';
    await page.setViewportSize({ width: 320, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/v1/public/risk-check*', (route) =>
      route.fulfill({
        json:
          score >= 80
            ? { risk_score: score, risk_level: 'HIGH', tags: [] }
            : confirmedLow(route, score),
      })
    );
    await page.goto('/demo');
    const panel = page.getByRole('tabpanel');
    await panel.getByRole('textbox').fill(address);
    await panel.getByRole('button').click();
    const result = panel.getByRole('status');
    await expect(result).toContainText(verdict);
    await expect(result).toContainText(address);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(() =>
          result.evaluate(
            (node) =>
              node.scrollWidth <= node.clientWidth &&
              node.getBoundingClientRect().right <= innerWidth
          )
        )
        .toBe(true);
    }
  });
}

test('address check rejects invalid input and renders a low-risk API response', async ({
  page,
}) => {
  let requests = 0;
  await page.route('https://api.studio.thegraph.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { protocolStats: screeningTotals } }),
    })
  );
  await page.route('**/v1/public/risk-check*', (route) => {
    requests += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(confirmedLow(route)),
    });
  });
  await page.goto('/address-check', { waitUntil: 'networkidle' });
  await expect(page.locator('.ac-summary .num')).toHaveText(['12', '9', '1', '2']);
  const input = page.locator('.ac-search input');
  await input.fill('invalid');
  await page.getByRole('button', { name: 'Check Risk Level' }).click();
  await expect(page.locator('.ac-result')).toContainText('Invalid Address');
  expect(requests).toBe(0);
  await input.fill(`0x${'0'.repeat(40)}`);
  await input.press('Enter');
  await expect(page.locator('.ac-result')).toContainText('Low Risk');
  await expect(page.locator('.ac-result')).toContainText('FidesOrigin Backend');
  expect(requests).toBe(1);
});

test('primary navigation reaches pricing, documentation and the contact form', async ({ page }) => {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.locator('.site-nav').getByRole('link', { name: 'Pricing', exact: true }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  await expect(page.getByRole('heading', { name: 'Simple, transparent pricing' })).toBeVisible();
  await page.locator('.site-nav').getByRole('link', { name: 'Docs', exact: true }).click();
  await expect(page).toHaveURL(/\/docs$/);
  await expect(page.getByRole('heading', { name: /Documentation/ })).toBeVisible();
  await page.locator('.site-brand').first().click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('link', { name: 'Request Demo', exact: true }).first().click();
  await expect(page).toHaveURL(/\/contact$/);
  await expect(page.getByRole('button', { name: 'Send Message' })).toBeVisible();
});

test('mobile scroll regions are keyboard focusable and preserve readable content', async ({
  page,
}) => {
  await observeCopyPayload(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/pricing', { waitUntil: 'networkidle' });
  const table = page.locator('.compare-table-wrap');
  await expect(table).toHaveAttribute('tabindex', '0');
  await table.focus();
  await expect(table).toBeFocused();
  await page.goto('/cn', { waitUntil: 'networkidle' });
  const journey = page.locator('.journey-track');
  await expect(journey).toHaveAttribute('tabindex', '0');
  await journey.focus();
  await expect(journey).toBeFocused();

  await page.goto('/docs/sdk', { waitUntil: 'networkidle' });
  const coreTable = page
    .locator('.docs-table-wrap')
    .filter({ hasText: 'checkRisk(input)' })
    .first();
  await expect(coreTable).toHaveAttribute('tabindex', '0');
  expect(await coreTable.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
    true
  );
  await coreTable.focus();
  await expect(coreTable).toBeFocused();
  await coreTable.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect.poll(() => coreTable.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await expect(
    coreTable.getByText('Single address risk assessment', { exact: true })
  ).toBeInViewport();

  await page.goto('/docs', { waitUntil: 'networkidle' });
  const contracts = page.locator('.docs-contract-table');
  await expect(contracts.locator('tbody tr')).toHaveCount(6);
  await expect(contracts.locator('[data-label]')).toHaveCount(18);
  const address = '0xa5Db586Fd93F49582405803eaB99C147267EfCbE';
  const addressCode = contracts.locator('code.copyable').nth(3);
  await expect(addressCode).toHaveText(address);
  await addressCode.click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __copyPayload?: string }).__copyPayload)
    )
    .toBe(address);
  expect(
    await contracts.evaluate((element) =>
      Array.from(element.querySelectorAll('code.copyable')).every((code) => {
        const tableBounds = element.getBoundingClientRect();
        const codeBounds = code.getBoundingClientRect();
        return codeBounds.left >= tableBounds.left - 1 && codeBounds.right <= tableBounds.right + 1;
      })
    )
  ).toBe(true);
  expect(
    await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        document.body.scrollWidth - window.innerWidth
      )
    )
  ).toBeLessThanOrEqual(1);
});

test('SDK React example matches the exported hook in every locale', async ({ page }) => {
  for (const prefix of ['', '/cn', '/tw', '/jp']) {
    await page.goto(`${prefix}/docs/sdk`, { waitUntil: 'networkidle' });
    const block = page.locator('.docs-code-block').last();
    // [AUDIT 2026-12-12] 本断言原先锁的是**已废弃**的示例形状：
    //   useRiskCheck({ baseUrl, apiKey }) + check(address, chain) + data.risk_level /
    //   data.risk_score，并显式 not.toContainText("data.risk.level")。
    //   packages/sdk/examples/website-react.tsx 已改为已发布入口的真实签名
    //   useRiskCheck(address, options) + refetch() + data.risk.level / data.risk.score
    //   （docs-sdk-react-example.ts 由 sync-sdk-docs-example.mjs 从该源生成）。
    //   断言随示例一起更新，否则示例修对了、测试却把它判为回归。
    await expect(block).toContainText('useRiskCheck(address, {');
    await expect(block).toContainText('void refetch()');
    await expect(block).toContainText('data.risk.level');
    await expect(block).toContainText('data.risk.score');
    await expect(block).not.toContainText('data.risk_level');
  }
});
