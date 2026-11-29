import { test, expect } from "@playwright/test";

test("verification query controls remain inside their panel", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/v1/public/stats*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ risk_addresses_total: 5348, risk_addresses_high: 132, generated_at: "2026-11-28T10:00:00+00:00" }) }));
  await page.route("https://api.studio.thegraph.com/**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { riskProfiles: [] } }) }));
  await page.goto("/verification", { waitUntil: "domcontentloaded" });
  const panel = page.locator(".bg-secondary .origin-screen");
  const button = panel.getByRole("button", { name: "Screen", exact: true });
  await expect(button).toBeEnabled();
  const panelBox = await panel.boundingBox();
  const buttonBox = await button.boundingBox();
  expect(panelBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  expect(buttonBox!.x).toBeGreaterThanOrEqual(panelBox!.x);
  expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 1);
  const formDirection = await panel.locator("form").evaluate(form => getComputedStyle(form).gridTemplateColumns.split(" ").length);
  expect(formDirection).toBe(1);
});


test("standalone admin login renders the original logo and complete form", async ({ page }) => {
  await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
  await page.goto("/admin/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "管理员登录" })).toBeVisible();
  const logo = page.getByRole("img", { name: "FidesOrigin" });
  await expect(logo).toHaveAttribute("src", "/brand/logo-icon-56.png");
  await expect(page.getByLabel("用户名", { exact: true })).toBeVisible();
  await expect(page.getByLabel("密码", { exact: true })).toBeVisible();
  const button = page.getByRole("button", { name: "登录", exact: true });
  await expect(button).toBeVisible();
  expect(await button.evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(53, 197, 220)");
});
