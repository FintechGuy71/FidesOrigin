import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("skip link receives focus and moves focus to the main landmark", async ({ page, browserName }) => {
  await page.goto("/docs", { waitUntil: "networkidle" });
  const skip = page.locator(".skip-link");
  if (browserName === "webkit") {
    test.info().annotations.push({ type: "browser-limit", description: "This WebKit test port does not Tab through ordinary links; explicit focus and Enter activation are verified instead." });
    await skip.focus();
  } else {
    await page.keyboard.press("Tab");
  }
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/docs#main-content$/);
  await expect(page.locator("main#main-content")).toBeFocused();
});

test("language menu supports Enter, arrow keys, Home, End and Escape", async ({ page }) => {
  await page.goto("/", { waitUntil: "networkidle" });
  const button = page.locator("button[aria-haspopup='menu']");
  await expect(button).toBeEnabled();
  await button.focus();
  await page.keyboard.press("Enter");
  const items = page.locator("#lang-menu a[role='menuitem']");
  await expect(items).toHaveCount(4);
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(items.last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#lang-menu")).toHaveCount(0);
  await expect(button).toBeFocused();
});

test("mobile dialog traps forward and reverse Tab movement and restores focus", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/", { waitUntil: "networkidle" });
  const toggle = page.getByRole("button", { name: "Toggle menu", exact: true });
  await toggle.click();
  const close = page.getByRole("button", { name: "Close menu", exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  const last = page.locator("#mobile-menu a[href], #mobile-menu button:not([disabled])").last();
  await expect(last).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(page.locator("#mobile-menu")).toHaveCount(0);
});

for (const route of ["/", "/cn", "/tw", "/jp", "/docs", "/contact", "/address-check"]) {
  test(`accessibility tree exposes meaningful structure: ${route}`, async ({ page }) => {
    await page.goto(route, { waitUntil: "networkidle" });
    const snapshot = await page.locator("body").ariaSnapshot();
    expect(snapshot).toContain("heading");
    expect(snapshot).toContain("navigation");
    expect(snapshot).toContain("main");
    await test.info().attach("accessibility-tree", { body: snapshot, contentType: "text/plain" });
  });
}

for (const scenario of ["mobile-menu", "language-menu", "docs-sidebar", "contact-error"]) {
  test(`dynamic UI remains accessible: ${scenario}`, async ({ page }) => {
    if (scenario === "mobile-menu") {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto("/", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Toggle menu", exact: true }).click();
    } else if (scenario === "language-menu") {
      await page.goto("/", { waitUntil: "networkidle" });
      await page.locator("button[aria-haspopup='menu']").click();
    } else if (scenario === "docs-sidebar") {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto("/docs", { waitUntil: "networkidle" });
      await page.locator(".docs-sidebar-toggle").click();
    } else {
      await page.route("**/api/v1/contact", route => route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ success: false }) }));
      await page.goto("/contact", { waitUntil: "networkidle" });
      await page.getByLabel("Full Name").fill("Accessibility Test");
      await page.getByLabel("Work Email").fill("release-acceptance@fidesorigin.com");
      await page.getByLabel("Message", { exact: true }).fill("Mocked accessibility state; no production request.");
      await page.getByRole("button", { name: "Send Message", exact: true }).click();
      await expect(page.locator("#contactForm").getByRole("alert")).toBeVisible();
    }
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
  });
}
