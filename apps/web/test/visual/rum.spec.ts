import { test, expect } from "@playwright/test";
import type { Metric } from "web-vitals";
import { buildRumPayload, isRumHost } from "../../lib/rum";

function metric(overrides: Partial<Metric> = {}): Metric {
  return {
    name: "LCP", value: 1234.56, delta: 1234.56, rating: "good", id: "private-instance-id",
    entries: [], navigationType: "navigate", navigationId: 42, ...overrides,
  } as Metric;
}

test("production error listener sends a generic event without the resource URL", async ({ playwright, browserName }) => {
  test.skip(browserName !== "chromium", "Chromium host-resolver integration is covered in the primary matrix");
  const browser = await playwright.chromium.launch({ args: ["--host-resolver-rules=MAP fidesorigin.com 127.0.0.1"] });
  try {
    const page = await browser.newPage();
    // Keep the production hostname in the document but never send fixture traffic to an OS proxy.
    await page.route("http://fidesorigin.com:8310/**", async route => {
      const url = new URL(route.request().url());
      url.hostname = "127.0.0.1";
      await route.continue({ url: url.href });
    });
    let payload: { name?: string; props?: { kind: string; path: string } } | undefined;
    await page.route("https://plausible.io/api/event", async route => {
      const body = route.request().postDataJSON();
      if (body.name === "Client Error") payload = body;
      await route.fulfill({ status: 202, body: "ok" });
    });
    await page.route("**/api/v1/public/stats*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ risk_addresses_total: 5348, risk_addresses_high: 132, generated_at: "2026-11-28T10:00:00+00:00" }) }));
    await page.route("**/api/v1/public/onchain-profiles*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ onchain_profiles_total: 1 }) }));
    await page.goto("http://fidesorigin.com:8310/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#hero-address")).toBeEnabled();
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.src = "/_next/static/chunks/private-test-not-found.js?wallet=0xprivate";
      document.head.appendChild(script);
    });
    await expect.poll(() => payload).toBeTruthy();
    expect(payload?.props).toEqual({ kind: "resource", path: "/" });
    expect(JSON.stringify(payload)).not.toContain("0xprivate");
    expect(JSON.stringify(payload)).not.toContain("private-test-not-found");
  } finally {
    await browser.close();
  }
});

test("RUM payload strips query, hash, instance IDs and performance entries", () => {
  const payload = buildRumPayload(metric(), new URL("https://fidesorigin.com/docs?address=private#section"));
  expect(payload).toEqual({
    domain: "fidesorigin.com", name: "Web Vitals", url: "https://fidesorigin.com/docs", interactive: false,
    props: { metric: "LCP", value: 1235, rating: "good", navigation: "navigate", path: "/docs" },
  });
  expect(JSON.stringify(payload)).not.toContain("private");
  expect(JSON.stringify(payload)).not.toContain("entries");
  expect(JSON.stringify(payload)).not.toContain("navigationId");
});

test("RUM normalizes CLS separately and rejects invalid values", () => {
  expect(buildRumPayload(metric({ name: "CLS", value: 0.123456 }), new URL("https://fidesorigin.com/"))?.props.value).toBe(0.1235);
  expect(buildRumPayload(metric({ value: -1 }), new URL("https://fidesorigin.com/"))).toBeNull();
  expect(buildRumPayload(metric({ value: Number.NaN }), new URL("https://fidesorigin.com/"))).toBeNull();
});

test("RUM only enables production hosts without an explicit override", () => {
  expect(isRumHost("fidesorigin.com")).toBe(true);
  expect(isRumHost("www.fidesorigin.com")).toBe(true);
  expect(isRumHost("fidesorigin-website.vercel.app")).toBe(false);
  expect(isRumHost("127.0.0.1")).toBe(false);
});
