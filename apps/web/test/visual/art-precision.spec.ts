import { test, expect } from "@playwright/test";

/* ================================================================
   ART PRECISION — 矢量插画版
   ================================================================
   v1 断言的是 public/art/v2/ 下的 17 幅位图：协商格式、固有宽度、像素密度。
   v2 起全部插画改为代码绘制的 SVG（components/art/*），没有位图请求、没有
   固有尺寸、也没有格式协商。这里改成断言真正成立的东西：
   ① 每条路由仍然带插画；② 每幅插画都渲染出内容并铺满自己的容器；
   ③ 页面不再请求任何 /art/ 位图；④ 没有横向溢出与 4xx。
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

        const artwork = page.locator(".fio-art > svg");
        expect(await artwork.count(), route + " must retain its artwork").toBeGreaterThan(0);
        for (const svg of await artwork.all()) {
          await expect(svg, route + " artwork must be visible").toBeVisible();
          const measurement = await svg.evaluate((node: SVGSVGElement) => {
            const frame = node.parentElement!.getBoundingClientRect();
            const rect = node.getBoundingClientRect();
            return {
              viewBox: node.getAttribute("viewBox"),
              tone: node.parentElement!.getAttribute("data-tone"),
              children: node.children.length,
              width: rect.width,
              height: rect.height,
              frameWidth: frame.width,
              frameHeight: frame.height,
            };
          });
          expect(measurement.viewBox, route + " artwork must declare a viewBox").toBeTruthy();
          expect(measurement.tone, route + " artwork must declare a surface tone").toMatch(/^(ink|paper)$/);
          expect(measurement.children, route + " artwork must render content").toBeGreaterThan(0);
          expect(Math.abs(measurement.width - measurement.frameWidth), route + " artwork must fill its frame width").toBeLessThanOrEqual(2);
          expect(Math.abs(measurement.height - measurement.frameHeight), route + " artwork must fill its frame height").toBeLessThanOrEqual(2);
        }
      }
      expect(bitmapRequests, "no bitmap artwork may be requested").toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test("art precision: capability artwork ships inline with no bitmap request", async ({ page }) => {
  const bitmapRequests: string[] = [];
  page.on("request", request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith("/art/")) bitmapRequests.push(pathname);
  });
  await page.goto("/", { waitUntil: "networkidle" });
  const frames = page.locator(".capability-art-frame");
  await expect(frames).toHaveCount(3);
  for (const frame of await frames.all()) {
    await expect(frame.locator("svg")).toBeVisible();
  }
  expect(bitmapRequests, "capability artwork must not cost a bitmap request").toEqual([]);
});
