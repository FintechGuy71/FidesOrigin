import { test, expect, type Locator } from '@playwright/test';

const address = '0x0000000000000000000000000000000000000001';

async function submitDemo(panel: Locator) {
  const action = panel.getByRole('button');
  await expect(action).toBeEnabled();
  await expect(action).toBeInViewport({ ratio: 1 });
  // Do not start smooth scrolling between pointer down and pointer up in WebKit.
  await action.click({ scroll: 'none' });
}

test('a successful unknown lookup stays unrated across the checker and both demo tabs', async ({
  page,
}) => {
  await page.route('https://api.studio.thegraph.com/**', (route) =>
    route.fulfill({ json: { data: { protocolStats: null } } })
  );
  await page.route('**/v1/public/risk-check*', (route) =>
    route.fulfill({
      json: {
        address,
        risk_level: 'UNKNOWN',
        risk_score: 0,
        known_address: false,
        tags: [],
        risk_factors: [],
      },
    })
  );
  await page.goto('/address-check');
  await page.locator('.ac-search input').fill(address);
  await page.locator('.ac-search button').click();
  await expect(page.locator('.ac-result')).toContainText('No matching risk evidence');
  await expect(page.locator('.ac-result')).toContainText('UNKNOWN');
  await expect(page.locator('.ac-result')).not.toContainText('Unable to verify');

  await page.goto('/demo');
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('textbox').fill(address);
  await submitDemo(panel);
  await expect(panel.getByRole('status')).toContainText('UNKNOWN');
  await page.getByRole('tab', { name: 'Risk Score' }).click();
  await expect(panel.getByRole('textbox')).toHaveValue(address);
  await expect(panel.getByRole('status')).toContainText('UNKNOWN');
  await expect(panel.getByRole('status')).not.toContainText(/COMPLIANT|LOW/);
});

test('medium risk stays medium and non-sanctions factors keep their own label', async ({
  page,
}) => {
  let lookups = 0;
  await page.route('**/v1/public/risk-check*', (route) => {
    lookups++;
    return route.fulfill({
      json: {
        risk_level: 'MEDIUM',
        risk_score: 70,
        known_address: true,
        tags: [],
        risk_factors: [{ name: 'scam_list', description: 'Phishing intelligence match' }],
      },
    });
  });
  await page.goto('/demo');
  const panel = page.getByRole('tabpanel');
  await submitDemo(panel);
  await expect.poll(() => lookups).toBe(1);
  await expect(panel.getByRole('status')).toContainText('MEDIUM');
  await page.getByRole('tab', { name: 'Risk Score' }).click();
  await expect(panel.getByRole('status')).toContainText(
    'Risk factors: Phishing intelligence match'
  );
  await expect(panel.getByRole('status')).not.toContainText(/Sanctions|BLOCKED|COMPLIANT/);
  expect(lookups).toBe(1);
});

for (const chainId of ['0x1', '0x2105']) {
  test(`wallet on ${chainId} requests an explicit switch before asking for accounts`, async ({
    page,
  }) => {
    await page.route('https://api.studio.thegraph.com/**', (route) =>
      route.fulfill({ json: { data: { protocolStats: null } } })
    );
    await page.addInitScript((chain) => {
      const calls: string[] = [];
      Object.assign(window, {
        walletCalls: calls,
        ethereum: {
          async request({ method }: { method: string }) {
            calls.push(method);
            if (method === 'eth_chainId') return chain;
            throw new Error('Rejected by test wallet');
          },
        },
      });
    }, chainId);
    await page.goto('/address-check', { waitUntil: 'networkidle' });
    await page.locator('#wallet-btn').click();
    const switchButton = page.getByRole('button', { name: 'Switch to Sepolia' });
    await expect(switchButton).toBeVisible();
    const calls = () =>
      page.evaluate(() => (window as Window & { walletCalls?: string[] }).walletCalls);
    expect(await calls()).toEqual(['eth_chainId']);
    // A pointer stays at the coordinate where the user first saw the control.
    // Locator.click would wait for motion to finish and hide a missed press.
    await page.waitForFunction(() => {
      const bounds = document.getElementById('wallet-switch-sepolia')?.getBoundingClientRect();
      return bounds && bounds.top > 0 && bounds.bottom < innerHeight;
    });
    const bounds = await switchButton.boundingBox();
    if (!bounds) throw new Error('Network switch button disappeared');
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, {
      delay: 80,
    });
    await expect.poll(calls).toEqual(['eth_chainId', 'wallet_switchEthereumChain']);
    await expect(page.locator('#wallet-status')).toContainText('Sepolia');
    await expect(page.locator('#compliance-result')).toBeHidden();
  });
}

test('wallet buttons wait for their handler on a slow connection', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/wallet-connect.js', async (route) => {
    await pending;
    await route.continue();
  });
  const request = page.waitForRequest('**/wallet-connect.js');
  await page.goto('/address-check', { waitUntil: 'domcontentloaded' });
  await request;
  const desktop = page.locator('#wallet-btn');
  const mobile = page.locator('#mobile-wallet-btn');
  try {
    await expect(desktop).toBeDisabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('button.site-mobile-toggle').click();
    await expect(mobile).toBeVisible();
    await expect(mobile).toBeDisabled();
  } finally {
    release();
  }
  await expect(desktop).toBeEnabled();
  await expect(mobile).toBeEnabled();
});

test('a legacy low result without evidence cannot display a green badge', async ({ page }) => {
  await page.route('**/v1/public/risk-check*', (route) =>
    route.fulfill({
      json: { address, chain: 'sepolia', risk_score: 1, risk_level: 'LOW', known_address: true },
    })
  );
  await page.goto('/address-check');
  await page.locator('.ac-search input').fill(address);
  await page.locator('.ac-search button').click();
  await expect(page.locator('.ac-result')).toContainText('UNKNOWN');
  await expect(page.locator('.ac-result .risk-safe')).toHaveCount(0);
});
