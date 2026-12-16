import { confirmedLow } from "./screening-fixture";
import { test, expect, type Page } from "@playwright/test";

async function mockMetrics(page: Page) {
  await page.route("**/api/v1/public/stats*", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      risk_addresses_total: 5348,
      risk_addresses_high: 132,
      monitored_transactions: 0,
      blocked_today: 0,
      generated_at: "2026-11-28T10:00:00+00:00",
    }),
  }));
  await page.route("**/api/v1/public/onchain-profiles*", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ onchain_profiles_total: 1 }),
  }));
}

test.describe("native hero poster", () => {
  test.use({ javaScriptEnabled: false });
  test("the first frame loads without client scripts or video", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", request => { if (request.url().includes("/studio/")) requests.push(request.url()); });
    await page.goto("/", { waitUntil: "load" });
    const still = page.locator(".origin-field img");
    await expect(still).toBeVisible();
    await expect.poll(() => still.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(300);
    expect(requests.filter(url => url.includes("/engine"))).toHaveLength(1);
    expect(requests.filter(url => url.includes("/mechanism"))).toEqual([]);
  });
});

test("the transaction is drawn before application scripts arrive", async ({ page }) => {
  await mockMetrics(page);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/_next/static/chunks/*.js", async route => {
    await waiting;
    await route.continue();
  });
  try {
    await page.goto("/", { waitUntil: "commit" });
    const canvas = page.locator(".origin-field-canvas");
    await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext("2d");
      if (!ctx) return false;
      const sample = (x: number) => ctx.getImageData(x, el.height / 2, 1, 1).data;
      const center = sample(el.width / 2);
      const edge = sample(10);
      return center[3] > 0 && edge[3] > 0 && center[0] !== edge[0];
    })).toBe(true);
    await expect(page.locator("#hero-address")).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.locator("#hero-address")).toBeEnabled({ timeout: 15_000 });
});

test("hero canvas renders and the page has no runtime or local asset errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  page.on("response", response => {
    if (response.url().startsWith("http://127.0.0.1:8310") && response.status() >= 400) {
      errors.push(`${response.status()} ${response.url()}`);
    }
  });
  await mockMetrics(page);
  await page.goto("/", { waitUntil: "networkidle" });
  const canvas = page.locator(".origin-field-canvas");
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => node.width)).toBeGreaterThan(300);
  // Network idle can precede AVIF decoding and the first draw in WebKit.
  await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => {
    const context = node.getContext("2d");
    if (!context) return false;
    const pixels = context.getImageData(0, 0, node.width, node.height).data;
    for (let index = 3; index < pixels.length; index += 160) {
      if (pixels[index] > 0) return true;
    }
    return false;
  })).toBe(true);
  expect(errors).toEqual([]);
});

test("hero screening validates, submits once and renders a real result state", async ({ page }) => {
  await mockMetrics(page);
  let requests = 0;
  await page.route("**/v1/public/risk-check*", route => {
    requests += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(confirmedLow(route)),
    });
  });
  await page.goto("/", { waitUntil: "networkidle" });
  const input = page.getByLabel("Live · Screen any address");
  await input.fill("not-an-address");
  await page.getByRole("button", { name: "Screen", exact: true }).click();
  await expect(page.getByText("Enter a valid 0x address (42 chars)")).toBeVisible();
  expect(requests).toBe(0);
  await input.fill(`0x${"0".repeat(40)}`);
  await input.press("Enter");
  await expect(page.locator("#hero-screen-result")).toContainText("LOW");
  await expect(page.locator("#hero-screen-result")).toContainText("Risk 0/100");
  await expect(page.getByRole("link", { name: "Full demo" })).toHaveAttribute("href", "/demo");
  expect(requests).toBe(1);
});

test("hero remains fully readable with reduced motion on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockMetrics(page);
  await page.goto("/cn", { waitUntil: "networkidle" });
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.locator("#hero-address")).toBeVisible();
  await expect(page.locator(".origin-field-canvas")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});


test("capabilities show three distinct, decoded studio renders", async ({ page }) => {
  await mockMetrics(page);
  await page.goto("/", { waitUntil: "networkidle" });
  const frames = page.locator(".capability-art-frame");
  await expect(frames).toHaveCount(3);
  const images = new Set<string>();
  for (const frame of await frames.all()) {
    await frame.scrollIntoViewIfNeeded();
    const picture = frame.locator("img");
    await expect(picture).toBeVisible();
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    const image = await picture.evaluate(async (node: HTMLImageElement) => {
      await node.decode();
      const box = node.getBoundingClientRect();
      return { src: node.currentSrc, width: box.width, height: box.height, natural: node.naturalWidth };
    });
    expect(image.width).toBeGreaterThan(200);
    expect(image.height).toBeGreaterThan(150);
    expect(image.natural).toBeGreaterThanOrEqual(600);
    images.add(image.src);
  }
  expect(images.size).toBe(3);
});
