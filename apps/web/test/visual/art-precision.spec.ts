import publicStats from './stats-sample';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Measure real decoded render sizes at each supported density and orientation.

const routes = [
  '/',
  '/use-cases/stablecoin-compliance',
  '/use-cases/rwa-tokenization',
  '/use-cases/smart-wallet',
  '/blog',
  '/case-studies',
  '/about',
  '/security',
];
const viewports = [
  { name: 'desktop', width: 1440, height: 1000, dpr: 2 },
  { name: 'landscape', width: 1024, height: 768, dpr: 2 },
  { name: 'tablet', width: 768, height: 1024, dpr: 2 },
  { name: 'mobile', width: 390, height: 844, dpr: 3 },
  { name: 'mobile-dpr2', width: 390, height: 844, dpr: 2 },
  { name: 'small', width: 320, height: 740, dpr: 2 },
];

async function revealArtwork(page: import('@playwright/test').Page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    window.scrollTo(0, 0);
  });
}

for (const viewport of viewports) {
  test(
    'art precision: ' + viewport.name + ' renders studio artwork without layout overflow',
    async ({ browser }) => {
      test.setTimeout(120_000);
      const context = await browser.newContext({
        baseURL: 'http://127.0.0.1:8310',
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.dpr,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      /* 与 visual.spec.ts 同一约定：公开指标响应本地化。CI 的静态服务器未设
       VISUAL_AUDIT_MODE，/api/v1/public/stats 会返回 404 并被下面的 response
       监听记成错误 —— 那是测试环境缺口，不是站点缺陷。 */
      await page.route('**/api/v1/public/stats*', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(publicStats),
        })
      );
      await page.route('**/api/v1/public/onchain-profiles*', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ onchain_profiles_total: 145 }),
        })
      );
      await page.goto('/', { waitUntil: 'networkidle' });
      const errors: string[] = [];
      const bitmapRequests: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        const pathname = new URL(request.url()).pathname;
        if (pathname.startsWith('/art/')) bitmapRequests.push(pathname);
      });
      page.on('response', (response) => {
        if (response.status() >= 400 && response.url().startsWith('http://127.0.0.1:8310'))
          errors.push(response.status() + ' ' + response.url());
      });
      try {
        for (const route of routes) {
          await page.goto(route, { waitUntil: 'networkidle' });
          await revealArtwork(page);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth
          );
          expect(overflow, route + ' horizontal overflow').toBeLessThanOrEqual(1);

          const plates = page.locator(
            '.capability-art-frame img, .art-picture img, .article-cover-frame img'
          );
          expect(await plates.count(), route + ' must retain its artwork').toBeGreaterThan(0);
          for (const plate of await plates.all()) {
            await plate.scrollIntoViewIfNeeded();
            await expect(plate).toBeVisible();
            await expect
              .poll(() =>
                plate.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
              )
              .toBe(true);
            const result = await plate.evaluate(async (image: HTMLImageElement) => {
              await image.decode();
              const box = image.getBoundingClientRect();
              const parent = image.closest('picture')!.parentElement!.getBoundingClientRect();
              return {
                w: box.width,
                h: box.height,
                frame: parent.width,
                url: image.currentSrc,
                natural: image.naturalWidth,
              };
            });
            expect(result.w).toBeGreaterThan(120);
            expect(Math.abs(result.w - result.frame)).toBeLessThan(1);
            expect(result.w / result.h).toBeCloseTo(4 / 3, 2);
            expect(result.url).toContain('/studio/');
            expect(result.natural).toBeGreaterThan(0);
          }
        }
        expect(bitmapRequests, 'retired artwork must not be requested').toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  );
}

test('reduced motion keeps linked studio illustrations still on hover and focus', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [url, selector] of [
    ['/', '.segment-index article'],
    ['/blog', '.blog-card'],
  ]) {
    await page.goto(url);
    const card = page.locator(selector).first();
    const picture = card.locator('.studio-image');
    await card.hover();
    await expect(picture).toHaveCSS('transform', 'none');
    await page.mouse.move(0, 0);
    await (url === '/' ? card.getByRole('link') : card).focus();
    await expect(picture).toHaveCSS('transform', 'none');
  }
});

test('mobile risk illustration stays legible and clear of the heading', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('https://api.studio.thegraph.com/**', (route) => route.abort());
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const prefix of ['', '/cn', '/tw', '/jp']) {
      await page.goto(prefix + '/address-check');
      await page.evaluate(() => document.fonts.ready);
      const image = await page.locator('main img').first().boundingBox();
      const heading = await page.locator('h1').boundingBox();
      const label = await page.locator('.micro').first().boundingBox();
      expect.soft(image!.width, prefix).toBeGreaterThanOrEqual(width / 3);
      expect.soft(image!.y + image!.height).toBeLessThanOrEqual(heading!.y);
      expect.soft(label!.x + label!.width).toBeLessThanOrEqual(image!.x);
    }
  }
});

test('art precision: reduced motion keeps an interactive, static poster until requested', async ({
  page,
}) => {
  const video: string[] = [];
  const recoveries: string[] = [];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // The local static server does not send the deployment's media policy.
  const config = JSON.parse(await readFile('vercel.json', 'utf8'));
  const headers: { key: string; value: string }[] = config.headers.flatMap(
    (rule: { headers: unknown[] }) => rule.headers
  );
  const policy = headers.find((h) => h.key === 'Content-Security-Policy')!.value;
  await page.route('**/', async (route) => {
    if (!route.request().isNavigationRequest()) return route.continue();
    const response = await route.fetch();
    const headers = response.headers();
    await route.fulfill({
      response,
      headers: {
        ...headers,
        'content-security-policy': headers['content-security-policy'] || policy,
      },
    });
  });
  page.on('request', (request) => {
    if (/mechanism\.(webm|mp4)/.test(request.url())) {
      video.push(request.url());
      if (request.resourceType() === 'fetch') recoveries.push(new URL(request.url()).pathname);
    }
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  const play = page.getByRole('button', { name: 'Play assembly' });
  await expect(play).toBeVisible();
  expect(video).toEqual([]);
  const film = page.locator('.origin-field video');
  const canvas = page.locator('.origin-field-canvas');
  const frame = (source = film) =>
    source.evaluate((node: HTMLVideoElement | HTMLCanvasElement) => {
      const sample = document.createElement('canvas');
      sample.width = 48;
      sample.height = 36;
      sample.getContext('2d')!.drawImage(node, 0, 0, sample.width, sample.height);
      return sample.toDataURL();
    });
  expect(
    await film.evaluate((v: HTMLVideoElement) => [v.currentSrc, v.readyState, v.paused])
  ).toEqual(['', 0, true]);
  await expect(film).toHaveCSS('opacity', '0');
  const poster = await frame(canvas);
  await play.click();
  // Some native players request the media outside Playwright's network
  // events. Check the actual source, advancing decoder and visible pixels.
  await expect
    .poll(() => film.evaluate((v: HTMLVideoElement) => v.currentSrc))
    .toMatch(/\/studio\/mechanism\.(mp4|webm)$/);
  await expect
    .poll(() =>
      film.evaluate(
        (v: HTMLVideoElement) =>
          !v.paused && v.videoWidth > 0 && v.readyState >= 2 && v.currentTime > 0
      )
    )
    .toBe(true);
  const pause = page.getByRole('button', { name: 'Pause', exact: true });
  await expect(pause).toBeVisible();
  await expect(film).toHaveCSS('opacity', '1');
  await expect(canvas).toHaveCSS('opacity', '0');
  await expect.poll(frame).not.toBe(poster);
  const first = await frame();
  await expect.poll(frame).not.toBe(first);
  await pause.click();
  const resume = page.getByRole('button', { name: 'Resume', exact: true });
  await expect(resume).toBeVisible();
  const at = await film.evaluate((v: HTMLVideoElement) => v.currentTime);
  expect(await film.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  const still = await frame();
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );
  expect(await frame()).toBe(still);
  await resume.click();
  await expect(pause).toBeVisible();
  await expect(film).toHaveCSS('opacity', '1');
  await expect(canvas).toHaveCSS('opacity', '0');
  await expect
    .poll(() => film.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(at);
  await expect.poll(frame).not.toBe(still);
  const replay = page.getByRole('button', { name: 'Replay', exact: true });
  await expect(replay).toBeVisible({ timeout: 15000 });
  await expect(film).toHaveCSS('opacity', '0');
  await expect(canvas).toHaveCSS('opacity', '1');
  expect(await frame(canvas)).toBe(poster);
  await replay.click();
  await expect(pause).toBeVisible();
  await expect(film).toHaveCSS('opacity', '1');
  await expect.poll(frame).not.toBe(poster);
  await expect
    .poll(() => film.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0.2);
  const again = await frame();
  await expect.poll(frame).not.toBe(again);
  // A failed decoder can move from MP4 to WebM. No format may be recovered
  // twice, including after pause, resume and replay.
  const mp4 = '/studio/mechanism.mp4';
  const webm = '/studio/mechanism.webm';
  expect([[], [mp4], [webm], [mp4, webm]]).toContainEqual(recoveries);
});
