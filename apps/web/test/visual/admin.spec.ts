import { test, expect } from "@playwright/test";

const stats = {
  today_blocked: { value: 12, change: 4 },
  risk_addresses: { value: 5348, change: -2 },
  compliance_rate: { value: 98.7, change: 1.2 },
  monitored_transactions: { value: 1200, change: 8 },
  risk_trend: [{ time: "10:00", score: 18 }, { time: "11:00", score: 42 }],
};

test("admin dashboard requires a session and completes the real login state transition", async ({ page }) => {
  await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
  await page.route("**/api/v1/auth/login", route => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/api/v1/dashboard/stats", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ stats }) }));
  await page.route("**/api/v1/dashboard/events", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ events: [] }) }));
  await page.goto("/admin/dashboard", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "管理员登录" })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("登录卡片双语");
  await expect(page.getByLabel("管理员用户名")).toHaveAttribute("required", "");
  await expect(page.getByLabel("管理员密码")).toHaveAttribute("required", "");
  await page.getByLabel("管理员用户名").fill("release-check");
  await page.getByLabel("管理员密码").fill("not-a-real-password");
  /* 按钮文本双语化后（PR #259）精确名从「登录」变为「登录 / Sign in」。 */
  await page.getByRole("button", { name: "登录 / Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "运营仪表盘" })).toBeVisible();
  await expect(page.getByText("12", { exact: true })).toBeVisible();
  await expect(page.getByText("98.7%", { exact: true })).toBeVisible();
  await expect(page.getByText("暂无风险事件", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "地址查询" })).toHaveAttribute("href", "/cn/address-check");
  await expect(page.getByRole("main")).not.toContainText("即将上线");
});

test("admin login and mocked dashboard stay within a mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/api/v1/dashboard/stats", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ stats }) }));
  await page.route("**/api/v1/dashboard/events", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ events: [] }) }));
  await page.goto("/admin/dashboard", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "运营仪表盘" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("contract console navigation and modal close paths remain operational", async ({ page }) => {
  await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.goto("/admin/", { waitUntil: "networkidle" });
  await expect(page.locator("#dashboard")).toHaveClass(/active/);
  await page.locator('.nav-item[data-page="tags"]').click();
  await expect(page.locator("#tags")).toHaveClass(/active/);
  await page.locator('[data-action="openTagModal"]').click();
  await expect(page.locator("#tagModal")).toHaveClass(/active/);
  await page.locator('#tagModal [data-action="closeModal"]').click();
  await expect(page.locator("#tagModal")).not.toHaveClass(/active/);
});


test("standalone admin uses canonical-independent asset URLs and aligned CSP", async ({ request }) => {
  const response = await request.get("/admin/");
  expect(response.ok()).toBeTruthy();
  const html = await response.text();
  expect(html).toContain('href="/admin/admin-theme.css"');
  expect(html).toContain('src="/admin/admin-config.js"');
  expect(html).toContain('src="/admin/admin.js"');
  expect(html).toContain("script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com");
});
