import { test, expect } from "@playwright/test";

test("shared chrome always renders the original designer logo asset", async ({ page }) => {
  await page.route("**/api/v1/public/stats*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ risk_addresses_total: 5348, risk_addresses_high: 132, generated_at: "2026-11-28T10:00:00+00:00" }) }));
  await page.route("https://api.studio.thegraph.com/**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { riskProfiles: [] } }) }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const logos = page.locator('img[data-original-designer-logo="true"]');
  await expect(logos).toHaveCount(2);
  for (const logo of await logos.all()) {
    await logo.scrollIntoViewIfNeeded();
    await expect(logo).toHaveAttribute("src", "/brand/logo-icon-56.png");
    await expect(logo).toHaveAttribute("loading", "eager");
    await expect(logo).toHaveJSProperty("complete", true);
    expect(await logo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  }
});


test("high-DPI screens use the original high-resolution brand asset", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.route("**/api/v1/public/stats*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ risk_addresses_total: 5348, risk_addresses_high: 132, generated_at: "2026-11-28T10:00:00+00:00" }) }));
  await page.route("https://api.studio.thegraph.com/**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { riskProfiles: [] } }) }));
  await page.goto("http://127.0.0.1:8310/", { waitUntil: "networkidle" });
  const logo = page.locator('header img[data-original-designer-logo="true"]');
  await expect(logo).toHaveAttribute("src", "/brand/logo-icon-56.png");
  await expect.poll(() => logo.evaluate((image: HTMLImageElement) => image.currentSrc)).toContain("/apple-touch-icon.png");
  // naturalWidth is density-corrected for a 2x srcSet candidate (180 physical pixels).
  expect(await logo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(90);
  await context.close();
});
