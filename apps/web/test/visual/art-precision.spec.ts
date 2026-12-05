import { test, expect } from "@playwright/test";

const routes = ["/", "/use-cases/stablecoin-compliance", "/use-cases/rwa-tokenization", "/use-cases/smart-wallet", "/blog", "/case-studies", "/about", "/security"];
const editorial = new Set(["hero-network", "risk-intelligence", "policy-engine", "audit-ledger", "use-case-stablecoin", "use-case-rwa", "use-case-smart-wallet", "about-trust", "security-review"]);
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
  test(`art precision: ${viewport.name} loads sharp AVIF without layout overflow`, async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ baseURL: "http://127.0.0.1:8310", viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: viewport.dpr, reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto("/", { waitUntil: "networkidle" });
    const expectedFormat = await page.evaluate(async () => {
      const picture = document.createElement("picture");
      const source = document.createElement("source");
      const image = new Image();
      source.type = "image/avif";
      source.srcset = "/art/v2/hero-network-960.avif";
      image.src = "/art/v2/hero-network-960.webp";
      picture.append(source, image);
      picture.hidden = true;
      document.body.append(picture);
      await image.decode();
      const format = image.currentSrc.endsWith(".avif") ? "avif" : "webp";
      picture.remove();
      return format;
    });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", response => {
      if (new URL(response.url()).pathname.startsWith("/art/") && response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    try {
      for (const route of routes) {
        await page.goto(route, { waitUntil: "networkidle" });
        await revealArtwork(page);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${route} horizontal overflow`).toBeLessThanOrEqual(1);
        const images = page.locator('img[src^="/art/"]');
        expect(await images.count(), `${route} must retain its artwork`).toBeGreaterThan(0);
        for (const image of await images.all()) {
          await expect(image).toBeVisible();
          await image.scrollIntoViewIfNeeded();
          await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0), { timeout: 15_000 }, `${route} image must finish loading`).toBe(true);
          await image.evaluate((element: HTMLImageElement) => element.decode());
          const measurement = await image.evaluate((element: HTMLImageElement, dpr) => {
            const rect = element.getBoundingClientRect();
            const wrapper = element.parentElement!.getBoundingClientRect();
            const match = element.currentSrc.match(/-(\d+)\.(avif|webp)(?:\?|$)/);
            const slug = element.currentSrc.split("/").pop()!.replace(/-\d+\.(avif|webp)(?:\?.*)?$/, "");
            return { currentSrc: element.currentSrc, fileWidth: Number(match?.[1]), format: match?.[2], slug, width: rect.width, height: rect.height, wrapperWidth: wrapper.width, wrapperHeight: wrapper.height, dpr, objectFit: getComputedStyle(element).objectFit };
          }, viewport.dpr);
          expect(measurement.format, `${route} ${measurement.slug} negotiated format`).toBe(expectedFormat);
          expect(measurement.fileWidth, `${route} ${measurement.slug} intrinsic file width`).toBeGreaterThan(0);
          expect(Math.abs(measurement.width - measurement.wrapperWidth), `${route} ${measurement.slug} wrapper width`).toBeLessThanOrEqual(2);
          expect(Math.abs(measurement.height - measurement.wrapperHeight), `${route} ${measurement.slug} wrapper height`).toBeLessThanOrEqual(2);
          const ratio = editorial.has(measurement.slug) ? 1900 / 2048 : 900 / 1536;
          const scaleX = measurement.fileWidth / measurement.width;
          const scaleY = measurement.fileWidth * ratio / measurement.height;
          const effectiveScale = ["cover", "contain"].includes(measurement.objectFit) ? Math.min(scaleX, scaleY) : scaleX;
          expect(effectiveScale, `${route} ${measurement.slug} effective pixel density (${measurement.currentSrc})`).toBeGreaterThanOrEqual(Math.min(viewport.dpr, 2) - 0.1);
          if (route === "/" && measurement.slug === "hero-network") {
            const frame = await page.locator(".origin-field").boundingBox();
            expect(Math.abs(measurement.width - frame!.width)).toBeLessThanOrEqual(2);
            expect(Math.abs(measurement.height - frame!.height)).toBeLessThanOrEqual(2);
          }
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test("art precision: capability artwork stays deferred until near the viewport", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/art/v2/")) requests.push(new URL(request.url()).pathname);
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator(".capability-art")).toHaveCount(0);
  expect(requests.filter(path => path.includes("risk-intelligence"))).toEqual([]);
  await page.locator(".capability-visual").first().scrollIntoViewIfNeeded();
  await page.locator(".capability-art").first().waitFor({ state: "attached" });
  await expect.poll(() => page.locator(".capability-art").first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  expect(requests.filter(path => path.includes("risk-intelligence") && /\.(avif|webp)$/.test(path)).length).toBe(1);
});
