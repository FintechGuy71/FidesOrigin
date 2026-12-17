import publicStats from "./stats-sample";
import { siteMetrics } from "../../i18n/metrics.generated";
import { confirmedLow } from "./screening-fixture";
import { test, expect, type Page } from "@playwright/test";
import screeningTotals from "./protocol-stats.json";

const ADDRESS = `0x${"1".repeat(40)}`;

async function fillContact(page: Page) {
  await page.goto("/contact", { waitUntil: "networkidle" });
  await page.getByLabel("Full Name").fill("Resilience Test");
  await page.getByLabel("Work Email").fill("release-acceptance@fidesorigin.com");
  await page.getByLabel("Message", { exact: true }).fill("Mocked failure-path verification; no production request.");
}

test("contact timeout restores the form and never retries the write", async ({ page }) => {
  test.setTimeout(50_000);
  let posts = 0;
  await page.route("**/api/v1/contact", async route => {
    posts += 1;
    await new Promise(resolve => setTimeout(resolve, 31_000));
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) }).catch(() => {});
  });
  await fillContact(page);
  const button = page.getByRole("button", { name: "Send Message", exact: true });
  await button.click();
  await page.getByLabel("Work Email").press("Enter");
  await expect(page.getByRole("button", { name: "Sending...", exact: true })).toBeDisabled();
  await expect(page.locator("#contactForm").getByRole("alert")).toContainText("Request timed out", { timeout: 35_000 });
  await expect(button).toBeEnabled();
  expect(posts).toBe(1);
});

for (const scenario of [
  { name: "offline", status: 0, payload: "", error: "Network error" },
  { name: "rate limited", status: 429, payload: { success: false }, error: "Too many submissions" },
  { name: "server error", status: 503, payload: { success: false }, error: "Server error" },
  { name: "invalid payload", status: 400, payload: { success: false }, error: "Please check your input" },
  { name: "unprocessable input", status: 422, payload: { detail: [] }, error: "Please check your input" },
  { name: "false success payload", status: 200, payload: { success: false }, error: "Server error" },
]) {
  test(`contact handles ${scenario.name} without a false success or retry`, async ({ page }) => {
    let posts = 0;
    await page.route("**/api/v1/contact", route => {
      posts += 1;
      return scenario.status === 0
        ? route.abort("internetdisconnected")
        : route.fulfill({ status: scenario.status, contentType: "application/json", body: JSON.stringify(scenario.payload) });
    });
    await fillContact(page);
    await page.getByRole("button", { name: "Send Message", exact: true }).click();
    await expect(page.locator("#contactForm").getByRole("alert")).toContainText(scenario.error);
    await expect(page.locator("#contactForm").getByRole("alert")).toContainText("contact@fidesorigin.com");
    await expect(page.getByText("Message sent!", { exact: false })).toHaveCount(0);
    await page.waitForTimeout(200);
    expect(posts).toBe(1);
  });
}

test("address check keeps the query usable when screening totals are incomplete", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("https://api.studio.thegraph.com/**", route => route.fulfill({
    json: { data: { protocolStats: { totalComplianceChecks: 12, totalBlocked: 1 } } },
  }));
  await page.goto("/address-check");
  await expect(page.locator(".ac-summary [role=status]")).toContainText("temporarily unavailable");
  await expect(page.locator(".ac-stat-box .num")).toHaveText(["—", "—", "—", "—"]);
  await expect(page.locator(".ac-search input")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Check Risk Level" })).toBeInViewport();
});

test("screening totals separate blocked checks from the size of the registry", async ({ page }) => {
  const protocolStats = { totalComplianceChecks: 12, totalAllowed: 8, totalBlocked: 1, totalHeld: 1, totalFlagged: 2, totalSanctioned: 132 };
  await page.route("https://api.studio.thegraph.com/**", route => route.fulfill({ json: { data: { protocolStats } } }));
  await page.goto("/address-check");
  await expect(page.locator(".ac-stat-box .num")).toHaveText(["12", "8", "1", "3"]);
});

test("address check never presents an unavailable result as low risk", async ({ page }) => {
  await page.route("**/v1/public/risk-check*", route => route.abort("internetdisconnected"));
  await page.route("https://api.studio.thegraph.com/**", route => route.abort("internetdisconnected"));
  await page.goto("/address-check", { waitUntil: "networkidle" });
  await page.locator(".ac-search input").fill(ADDRESS);
  await page.getByRole("button", { name: "Check Risk Level" }).click();
  await expect(page.locator(".ac-result")).toContainText("Unable to verify");
  await expect(page.locator(".ac-result")).not.toContainText("Low Risk");
  await expect(page.locator(".ac-result .risk-safe")).toHaveCount(0);
});

test("address check uses a labeled Subgraph fallback when the backend fails", async ({ page }) => {
  await page.route("**/v1/public/risk-check*", route => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await page.route("https://api.studio.thegraph.com/**", route => {
    const query = route.request().postData() || "";
    const data = query.includes("riskProfile(id:")
      ? { riskProfile: { id: ADDRESS, riskScore: 55, tier: "MEDIUM", isSanctioned: false, tags: ["REVIEW"] } }
      : { protocolStats: screeningTotals };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data }) });
  });
  await page.goto("/address-check", { waitUntil: "networkidle" });
  await page.locator(".ac-search input").fill(ADDRESS);
  await page.getByRole("button", { name: "Check Risk Level" }).click();
  await expect(page.locator(".ac-result")).toContainText("Medium Risk");
  await expect(page.locator(".ac-result")).toContainText("Subgraph");
});

test("address check coalesces Enter and click during a slow request", async ({ page }) => {
  let queries = 0;
  await page.route("**/v1/public/risk-check*", async route => {
    queries += 1;
    await new Promise(resolve => setTimeout(resolve, 500));
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(confirmedLow(route)) });
  });
  await page.route("https://api.studio.thegraph.com/**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { protocolStats: null } }) }));
  await page.goto("/address-check", { waitUntil: "networkidle" });
  await page.locator(".ac-search input").fill(ADDRESS);
  await page.getByRole("button", { name: "Check Risk Level" }).click();
  await page.locator(".ac-search input").press("Enter");
  await expect(page.locator(".ac-result")).toContainText("Low Risk");
  expect(queries).toBe(1);
});

test("an expired cached metrics snapshot remains explicitly cached and dated", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2030-01-01T00:00:00Z"));
  await page.route("**/api/v1/public/stats*", route => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await page.route("**/api/v1/public/onchain-profiles*", route => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await page.goto("/verification", { waitUntil: "networkidle" });
  await expect(page.locator('[data-metrics-status="cached"]')).toBeVisible();
  await expect(page.getByText("Cached snapshot", { exact: true })).toBeVisible();
  const timestamp = page.locator('[data-metrics-status="cached"] time');
  const date = await timestamp.getAttribute("datetime");
  expect(date && Date.parse(date)).toBeTruthy();
  expect(Number(date && Date.parse(date))).toBeLessThan(Date.parse("2030-01-01T00:00:00Z"));
  await expect(timestamp).toBeVisible();
  await expect(page.getByText("Live verified", { exact: true })).toHaveCount(0);
});

test("an unfiltered response and a fresh v1 session cannot replace the tagged snapshot", async ({ page }) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem("fidesorigin:verified-metrics:v1", JSON.stringify({
      createdAt: Date.now(),
      value: { riskAddresses: 5364, onchainProfiles: 147, updatedAt: new Date().toISOString() },
    }));
  });
  await page.route("**/api/v1/public/stats*", route => route.fulfill({
    json: { risk_addresses_total: 5364, generated_at: publicStats.generated_at },
  }));
  await page.route("**/api/v1/public/onchain-profiles*", route => route.fulfill({
    json: { onchain_profiles_total: 147 },
  }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator('[data-metrics-status="cached"] time')).toHaveAttribute("datetime", siteMetrics.generatedAt);
  await expect(page.locator(".origin-metric .fio-num").first()).toHaveText(siteMetrics.riskAddresses);
});

test("verified metrics are reused across client-side navigation", async ({ page }) => {
  let statsRequests = 0;
  let onchainRequests = 0;
  await page.route("**/api/v1/public/stats*", route => {
    statsRequests += 1;
    return route.fulfill({ json: { ...publicStats, overlap_addresses: 4, risk_addresses_total: 2670 } });
  });
  await page.route("**/api/v1/public/onchain-profiles*", route => {
    onchainRequests += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ onchain_profiles_total: 1 }) });
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator('[data-metrics-status="live"]').first()).toBeVisible();
  await expect(page.locator(".origin-metric .fio-num").first()).toHaveText("2,670");
  await page.getByRole("link", { name: "Pricing", exact: true }).first().click();
  await expect(page).toHaveURL(/\/pricing$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('[data-metrics-status="live"]').first()).toBeVisible();
  await expect(page.locator(".origin-metric .fio-num").first()).toHaveText("2,670");
  expect(statsRequests).toBe(1);
  expect(onchainRequests).toBe(1);
});
