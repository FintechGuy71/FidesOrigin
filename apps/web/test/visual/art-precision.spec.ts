import { test, expect } from "@playwright/test";

/* ================================================================
   ART PRECISION — 重绘位图版
   ================================================================
   v1 断言的是 public/art/v2/ 下的 17 幅位图：协商格式、固有宽度、像素密度。
   v2 全部插画改为代码绘制的 SVG（components/art/*），没有位图请求。
   v3 插画重绘为 public/illustrations/art-<slug>.jpg 位图，断言回到位图上：
   ① 每条路由仍然带插画；② 每幅插画都加载完成并铺满自己的容器；
   ③ 页面不再请求任何 /art/ 旧位图；④ 没有横向溢出与 4xx。
   ================================================================ */

const routes = ["/", "/use-cases/stablecoin-compliance", "/use-cases/rwa-tokenization", "/use-cases/smart-wallet", "/blog", "/case-studies", "/about", "/security"];
const viewports = [
  { name: "desktop", width: 1440, height: 1000, dpr: 2 },
  { name: "landscape", width: 1024, height: 768, dpr: 2 },
  { name: "tablet", width: 768, height: 1024, dpr: 2 },
  { name: "mobile", width: 390, height: 844, dpr: 3 },
  { name: "mobile-dpr2", width: 390, height: 844, dpr: 2 },
  { name: "small", width: 320, height: 740, dpr: 2 },
];

async function revealArtwork(page: import("@playwright/test").Page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    window.scrollTo(0, 0);
  });
}

for (const viewport of viewports) {
  test("art precision: " + viewport.name + " renders vector artwork without layout overflow", async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ baseURL: "http://127.0.0.1:8310", viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: viewport.dpr, reducedMotion: "reduce" });
    const page = await context.newPage();
    /* 与 visual.spec.ts 同一约定：公开指标响应本地化。CI 的静态服务器未设
       VISUAL_AUDIT_MODE，/api/v1/public/stats 会返回 404 并被下面的 response
       监听记成错误 —— 那是测试环境缺口，不是站点缺陷。 */
    await page.route("**/api/v1/public/stats*", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        risk_addresses_total: 5348,
        risk_addresses_high: 132,
        monitored_transactions: 0,
        blocked_today: 0,
        generated_at: "2026-11-23T22:45:08+00:00",
      }),
    }));
    await page.goto("/", { waitUntil: "networkidle" });
    const errors: string[] = [];
    const bitmapRequests: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith("/art/")) bitmapRequests.push(pathname);
    });
    page.on("response", response => {
      if (response.status() >= 400 && response.url().startsWith("http://127.0.0.1:8310")) errors.push(response.status() + " " + response.url());
    });
    try {
      for (const route of routes) {
        await page.goto(route, { waitUntil: "networkidle" });
        await revealArtwork(page);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, route + " horizontal overflow").toBeLessThanOrEqual(1);

        /* 内页插画是 .art-picture 里的重绘位图；首页三层防护是 .capability-art-frame
           里的内联 SVG 图版 —— 两者都必须在，且都要真的画出了内容。 */
        const bitmaps = page.locator(".art-picture > img");
        const plates = page.locator(".capability-art-frame svg");
        expect((await bitmaps.count()) + (await plates.count()), route + " must retain its artwork").toBeGreaterThan(0);
        for (const plate of await plates.all()) {
          await plate.scrollIntoViewIfNeeded();
          await expect(plate, route + " plate must be visible").toBeVisible();
          const box = await plate.boundingBox();
          expect(box!.width, route + " plate must fill its frame").toBeGreaterThan(200);
          const shapes = await plate.evaluate((node: SVGElement) => node.querySelectorAll("path, circle, rect, text, line").length);
          expect(shapes, route + " plate must render content").toBeGreaterThan(20);
        }
        for (const image of await bitmaps.all()) {
          /* 位图是 loading="lazy"：先滚进视口，再等它解码完成。 */
          await image.scrollIntoViewIfNeeded();
          await expect(image, route + " artwork must be visible").toBeVisible();
          await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth), { timeout: 15000 }).toBeGreaterThan(0);
          const measurement = await image.evaluate((node: HTMLImageElement) => {
            const frame = node.parentElement!.getBoundingClientRect();
            const rect = node.getBoundingClientRect();
            return {
              src: node.getAttribute("src"),
              naturalWidth: node.naturalWidth,
              naturalHeight: node.naturalHeight,
              width: rect.width,
              height: rect.height,
              frameWidth: frame.width,
              frameHeight: frame.height,
            };
          });
          expect(measurement.src, route + " artwork must point at the redrawn bitmap").toMatch(/^\/illustrations\/art-[a-z-]+\.jpg$/);
          expect(measurement.naturalWidth, route + " artwork must be loaded").toBeGreaterThan(0);
          expect(measurement.naturalHeight, route + " artwork must be loaded").toBeGreaterThan(0);
          expect(Math.abs(measurement.width - measurement.frameWidth), route + " artwork must fill its frame width").toBeLessThanOrEqual(2);
        }
      }
      expect(bitmapRequests, "no bitmap artwork may be requested").toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test("art precision: capability artwork renders the instrument plate", async ({ page }) => {
  const legacyRequests: string[] = [];
  page.on("request", request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith("/art/") || /art-capability/.test(pathname)) legacyRequests.push(pathname);
  });
  await page.goto("/", { waitUntil: "networkidle" });
  const frames = page.locator(".capability-art-frame");
  await expect(frames).toHaveCount(3);
  for (const frame of await frames.all()) {
    /* 图版是内联 SVG：零网络请求，断言它确实画出了内容而不是空画布。 */
    await frame.scrollIntoViewIfNeeded();
    const plate = frame.locator("svg");
    await expect(plate).toBeVisible();
    const shapes = await plate.evaluate((node: SVGElement) => node.querySelectorAll("path, circle, rect, text, line").length);
    expect(shapes).toBeGreaterThan(20);
  }
  expect(legacyRequests, "the retired /art/ bitmaps must not be requested").toEqual([]);
});
