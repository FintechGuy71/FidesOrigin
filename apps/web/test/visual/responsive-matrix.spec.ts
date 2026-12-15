import { test, expect, type Page } from "@playwright/test";

const ROUTES = [
  "/", "/cn", "/tw", "/jp", "/pricing", "/docs", "/docs/api", "/docs/sdk", "/blog",
  "/blog/travel-rule-on-chain", "/blog/why-on-chain-compliance", "/case-studies", "/brand",
  "/about", "/security", "/privacy", "/terms", "/changelog", "/contact", "/demo", "/address-check",
  "/use-cases/stablecoin-compliance", "/use-cases/rwa-tokenization", "/use-cases/smart-wallet",
  "/cn/pricing", "/cn/docs", "/jp/blog", "/tw/brand", "/404",
];

const VIEWPORTS = [
  { name: "320-portrait", width: 320, height: 740 },
  { name: "375-portrait", width: 375, height: 812 },
  { name: "768-tablet", width: 768, height: 1024 },
  { name: "1024-tablet-landscape", width: 1024, height: 768 },
  { name: "1440-desktop", width: 1440, height: 900 },
  { name: "844-phone-landscape", width: 844, height: 390 },
];

async function mockExternalData(page: Page) {
  await page.route("**/api/v1/public/stats*", route => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ risk_addresses_total: 5348, risk_addresses_high: 132, monitored_transactions: 0, blocked_today: 0, generated_at: "2026-11-28T10:00:00+00:00" }),
  }));
  await page.route("**/api/v1/public/onchain-profiles*", route => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ onchain_profiles_total: 1 }),
  }));
  await page.route("https://api.studio.thegraph.com/**", route => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ data: { riskProfiles: [{ id: `0x${"1".repeat(40)}` }], protocolStats: { totalComplianceChecks: 12, totalBlocked: 1, totalFlagged: 2, totalHeld: 0, totalSanctioned: 3 } } }),
  }));
  await page.route("https://plausible.io/**", route => route.fulfill({ status: 200, contentType: "application/javascript", body: "" }));
}

async function assertLayout(page: Page, route: string) {
  await expect(page.locator("main#main-content")).toHaveCount(1);
  await expect(page.locator("h1")).toHaveCount(1);
  const state = await page.evaluate(() => {
    const root = document.documentElement;
    const skip = document.querySelector<HTMLElement>("a[href='#main-content']");
    const brand = document.querySelector<HTMLElement>("header a");
    const brandRect = brand?.getBoundingClientRect();
    const hit = brandRect && brandRect.width > 0 && brandRect.height > 0
      ? document.elementFromPoint(brandRect.x + brandRect.width / 2, brandRect.y + brandRect.height / 2)
      : null;
    const unnamedControls = [...document.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea")].filter(element => {
      if (element.getAttribute("aria-hidden") === "true" || element.closest("[aria-hidden='true']")) return false;
      const name = element.getAttribute("aria-label") || element.textContent?.trim() || element.getAttribute("title") || element.getAttribute("placeholder") || (element.id && document.querySelector(`label[for='${element.id}']`)?.textContent?.trim());
      return !name;
    }).map(element => element.outerHTML.slice(0, 160));
    const duplicateIds = [...document.querySelectorAll("[id]")].map(element => element.id).filter((id, index, all) => all.indexOf(id) !== index);
    return {
      overflow: root.scrollWidth - root.clientWidth,
      duplicateIds: [...new Set(duplicateIds)],
      unnamedControls,
      skipBlocksNavigation: Boolean(skip && hit && (hit === skip || skip.contains(hit))),
    };
  });
  expect(state.overflow, `${route}: document overflows the viewport`).toBeLessThanOrEqual(1);
  expect(state.duplicateIds, `${route}: duplicate IDs`).toEqual([]);
  expect(state.unnamedControls, `${route}: unnamed controls`).toEqual([]);
  expect(state.skipBlocksNavigation, `${route}: skip link intercepts the brand navigation`).toBeFalsy();
}

for (const viewport of VIEWPORTS) {
  test(`responsive: ${viewport.name}`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockExternalData(page);
    for (const route of ROUTES) {
      const response = await page.goto(route, { waitUntil: "domcontentloaded" });
      expect(response?.status(), `${route}: document status`).toBeLessThan(400);
      await page.evaluate(() => document.fonts.ready);
      await assertLayout(page, route);
    }
  });
}

for (const route of ["/", "/cn", "/tw", "/jp", "/docs", "/contact", "/verification", "/address-check"]) {
  test(`text resize 200 percent: ${route}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockExternalData(page);
    await page.goto(route, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    await assertLayout(page, route);
  });
}

for (const route of ["/", "/cn", "/docs", "/contact", "/address-check"]) {
  test(`forced colors: ${route}`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await mockExternalData(page);
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await page.goto(route, { waitUntil: "networkidle" });
    await assertLayout(page, route);
    await expect(page.locator("main#main-content")).toBeVisible();
    await expect(page.locator("h1")).toBeVisible();
    const skip = page.locator("a[href='#main-content']").first();
    if (browserName === "webkit") await skip.focus();
    else await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
  });
}

test("independent editorial and contact links provide 44px touch targets", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockExternalData(page);
  await page.goto("/blog/travel-rule-on-chain", { waitUntil: "networkidle" });
  const links = await page.locator(".blog-nav-back, .blog-nav-card").all();
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    await link.scrollIntoViewIfNeeded();
    expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await page.goto("/", { waitUntil: "networkidle" });
  const email = page.locator(".home-contact-action > a");
  await email.scrollIntoViewIfNeeded();
  expect((await email.boundingBox())?.height).toBeGreaterThanOrEqual(44);
});

test("blog navigation is singular and preserves each active locale", async ({ page }) => {
  await mockExternalData(page);
  for (const locale of ["", "cn", "tw", "jp"]) {
    const prefix = locale ? `/${locale}` : "";
    await page.goto(`${prefix}/blog/travel-rule-on-chain`, { waitUntil: "networkidle" });
    await expect(page.locator(".blog-nav")).toHaveCount(1);
    const hrefs = await page.locator(".blog-nav a").evaluateAll(links => links.map(link => link.getAttribute("href") || ""));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) expect(href === `${prefix}/blog` || href.startsWith(`${prefix}/blog/`)).toBe(true);
    const nextLabel = page.locator(".blog-nav-card").last().locator("span").first();
    await nextLabel.scrollIntoViewIfNeeded();
    expect((await nextLabel.boundingBox())?.height).toBeLessThan(25);
    const widths = await page.locator(".blog-nav").evaluate(nav => ({
      available: nav.clientWidth,
      row: nav.querySelector(".blog-nav-row")?.getBoundingClientRect().width || 0,
    }));
    expect(widths.row).toBeGreaterThanOrEqual(widths.available * 0.85);
  }
});

test("console charts and audit titles reflow after viewport changes", async ({ page }) => {
  await mockExternalData(page);
  await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  for (const route of ["/admin/", "/jp/security"]) {
    await page.goto(route, { waitUntil: "networkidle" });
    await expect(page.locator(route === "/admin/" ? "#dashboard" : ".audit-card-header").first()).toBeVisible();
    for (const width of [390, 280, 320, 768, 820, 1024, 1280, 360]) {
      await page.setViewportSize({ width, height: 820 });
      await expect.poll(() => page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth
      ), { message: route + " at " + width + "px" }).toBeLessThanOrEqual(1);
    }
  }
});
