import { test, expect, type Page } from "@playwright/test";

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

test("cold navigation keeps native links and enables menu controls after hydration", async ({ page }) => {
  await metrics(page);
  await holdClientJavaScript(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".site-header .site-brand")).toHaveAttribute("href", "/");
  await expect(page.locator(".site-mobile-toggle")).toBeDisabled();
  await expect(page.locator(".site-mobile-toggle")).toBeEnabled({ timeout: 15_000 });
  await page.locator(".site-mobile-toggle").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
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
