import { test, expect, type Page } from "@playwright/test";

const clientChunks = /\/_next\/static\/chunks\/.*\.js(?:\?.*)?$/;

async function pauseBundles(page: Page) {
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  await page.route(clientChunks, async route => { await held; await route.continue(); });
  return resume;
}

async function holdClientJavaScript(page: Page) {
  await page.route("**/_next/static/chunks/*.js", async route => {
    await new Promise(resolve => setTimeout(resolve, 1800));
    await route.continue();
  });
}

async function metrics(page: Page) {
  await page.route("**/api/v1/public/stats*", route => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ risk_addresses_total: 5348, risk_addresses_high: 132, generated_at: "2026-11-28T10:00:00+00:00" }),
  }));
  await page.route("**/api/v1/public/onchain-profiles*", route => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ onchain_profiles_total: 1 }),
  }));
}

test("cold home preserves early input intent until hydration completes", async ({ page }) => {
  await metrics(page);
  await holdClientJavaScript(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const input = page.locator("#hero-address");
  await expect(input).toBeDisabled();
  await expect(page.locator(".origin-screen-form button")).toBeDisabled();
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await input.fill("cold-start-address");
  await expect(input).toHaveValue("cold-start-address");
});

test("a mobile menu opened before hydration remains open when scripts arrive", async ({ page }) => {
  await metrics(page);
  const resume = await pauseBundles(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".site-header .site-brand")).toHaveAttribute("href", "/");
  await page.locator(".site-mobile-toggle").click();
  await expect(page.locator('.site-header a[href="/docs"]:visible')).toBeVisible();
  resume();
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".site-mobile-toggle")).toBeFocused();
});

test("the mobile dialog accepts Escape on its first DOM commit", async ({ page }) => {
  await metrics(page);
  const resume = await pauseBundles(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.locator(".site-mobile-toggle").click();
  const first = await page.evaluateHandle(() => {
    const state = { mounted: false, focused: false };
    const observer = new MutationObserver(() => {
      const dialog = document.querySelector('#mobile-menu[role="dialog"]');
      if (!dialog) return;
      observer.disconnect();
      state.mounted = true;
      state.focused = dialog.contains(document.activeElement);
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    observer.observe(document.body, { subtree: true, childList: true });
    return state;
  });
  resume();
  await expect.poll(() => first.evaluate(s => s.mounted), { timeout: 15_000 }).toBe(true);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await first.evaluate(s => s.focused)).toBe(true);
  await expect(page.locator(".site-mobile-toggle")).toBeFocused();
  await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
});

test("resizing to desktop while scripts load does not lock the screen", async ({ page }) => {
  await metrics(page);
  const resume = await pauseBundles(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.locator(".site-mobile-toggle").click();
  await page.setViewportSize({ width: 1366, height: 800 });
  resume();
  await expect(page.locator("#hero-address")).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
});

test("desktop keyboard focus follows the same link across hydration", async ({ page }) => {
  await metrics(page);
  const resume = await pauseBundles(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.locator(".site-nav-trigger").first().click();
  const link = page.locator('.site-nav a[href="/address-check"]');
  await link.focus();
  resume();
  await expect(page.locator("#hero-address")).toBeEnabled();
  await expect(link).toBeFocused();
});

test("navigation and language links work when client bundles never arrive", async ({ page }) => {
  await page.route(clientChunks, route => route.abort());
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/cn");
  await page.locator(".site-mobile-toggle").click({ timeout: 3000 });
  const header = page.locator(".site-header");
  await header.locator('a[href$="#capabilities"]:visible').click();
  await expect(page).toHaveURL(/\/cn#capabilities$/);
  await expect(header.locator('a[href="/cn/docs"]:visible')).toHaveCount(0);
  await page.locator(".site-mobile-toggle").click();
  await expect(header.locator('a[href="/jp"]:visible')).toBeVisible();
  await header.locator('a[href="/cn/docs"]:visible').click();
  await expect(page).toHaveURL(/\/cn\/docs$/);
  await page.setViewportSize({ width: 1366, height: 800 });
  await page.locator(".site-nav-trigger").first().click();
  await expect(header.locator('a[href="/cn/address-check"]:visible')).toBeVisible();
  await header.locator(".site-language").click();
  await header.locator('a[href="/jp/docs"]:visible').click();
  await expect(page).toHaveURL(/\/jp\/docs$/);
});

test("CJK landing pages reserve the initial font budget for sans", async ({ page }) => {
  await metrics(page);
  const fonts = new Set<string>();
  await page.route("**/*.woff2", route => {
    fonts.add(route.request().url());
    return route.continue();
  });
  for (const path of ["/cn", "/tw", "/jp"]) {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    expect(fonts.size, path).toBe(1);
  }
});

test("cold demo controls cannot lose clicks or text before hydration", async ({ page }) => {
  await holdClientJavaScript(page);
  await page.goto("/demo", { waitUntil: "domcontentloaded" });
  const input = page.getByLabel("Address to Screen");
  await expect(input).toBeDisabled();
  await expect(page.getByRole("tab", { name: "Risk Score" })).toBeDisabled();
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await page.getByRole("tab", { name: "Risk Score" }).click();
  await expect(page.getByRole("tabpanel")).toHaveAttribute("id", "demo-panel-risk");
});

test("cold contact form keeps native validation and accepts input only when ready", async ({ page }) => {
  await holdClientJavaScript(page);
  await page.goto("/contact", { waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("Full Name")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send Message" })).toBeDisabled();
  await expect(page.getByLabel("Full Name")).toBeEnabled({ timeout: 15_000 });
  await page.getByLabel("Full Name").fill("Cold Start");
  await expect(page.getByLabel("Full Name")).toHaveValue("Cold Start");
  await page.getByRole("button", { name: "Send Message" }).click();
  await expect(page.locator("#email")).toBeFocused();
});

test("cold address checker prevents pre-hydration input and duplicate submits", async ({ page }) => {
  await holdClientJavaScript(page);
  await page.route("**/api.studio.thegraph.com/**", route => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.goto("/address-check", { waitUntil: "domcontentloaded" });
  const input = page.getByRole("textbox", { name: /0x/ }).first();
  await expect(input).toBeDisabled();
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator(".ac-search button")).toBeEnabled();
});

test("static scroll regions and documentation menus remain accessible without JavaScript", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: "http://127.0.0.1:8310", viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
  const page = await context.newPage();
  try {
    for (const route of ["/docs", "/cn/docs", "/tw/docs", "/jp/docs"]) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      const toggle = page.locator("#sidebarToggle");
      const visibleName = (await toggle.textContent())!.replace(/\s+/g, " ").trim();
      await expect(toggle).not.toHaveAttribute("aria-label", /.+/);
      await expect(page.getByRole("button", { name: visibleName, exact: true })).toHaveCount(1);
      await expect(page.locator(".docs-code-block > pre").first()).toHaveAttribute("tabindex", "0");
      await expect(page.locator(".docs-table-wrap")).toHaveAttribute("tabindex", "0");
    }
    for (const route of ["/use-cases/stablecoin-compliance", "/blog/mica-stablecoin-compliance"]) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await expect(page.locator("pre").first()).toHaveAttribute("tabindex", "0");
    }
  } finally {
    await context.close();
  }
});
