import { test, expect } from '@playwright/test';
import { readdir } from 'node:fs/promises';

test('data saver keeps the poster until a single playback is requested', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', {
      value: Object.assign(new EventTarget(), { saveData: true }),
    });
  });
  await page.goto('/');
  const film = page.locator('.origin-film');
  const play = page.getByRole('button', { name: 'Play assembly' });
  await expect(play).toBeVisible();
  expect(await film.evaluate((v: HTMLVideoElement) => [v.currentSrc, v.paused])).toEqual([
    '',
    true,
  ]);
  await play.click();
  await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  expect(await film.evaluate((v: HTMLVideoElement) => v.loop)).toBe(false);
});

test('a browser autoplay refusal leaves the poster and a manual start', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    const play = HTMLVideoElement.prototype.play;
    HTMLVideoElement.prototype.play = function () {
      HTMLVideoElement.prototype.play = play;
      return Promise.reject(new DOMException('Gesture required', 'NotAllowedError'));
    };
  });
  await page.goto('/');
  const button = page.locator('.origin-play');
  await expect(button).toHaveAccessibleName('Pause');
  await expect(button).toHaveAccessibleName('Play assembly', { timeout: 10000 });
  await expect(page.locator('.origin-field-canvas')).toHaveCSS('opacity', '1');
  await button.press('Enter');
  await expect(page.locator('.origin-film')).toHaveCSS('opacity', '1');
  await expect(button).toHaveAccessibleName('Pause');
});

test('assembly can be cancelled while loading and a late error cannot replace a new play', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/', { waitUntil: 'networkidle' });
  const button = page.locator('.origin-play');
  const film = page.locator('.origin-film');
  await film.evaluate((v: HTMLVideoElement) => {
    const play = v.play.bind(v);
    v.play = () =>
      new Promise<void>((_, reject) => {
        v.play = play;
        v.addEventListener(
          'reject-first-play',
          () => reject(new DOMException('Bad movie', 'NotSupportedError')),
          { once: true }
        );
      });
  });
  await button.click();
  await expect(button).toHaveAccessibleName('Cancel load');
  await button.click();
  await expect(button).toHaveAccessibleName('Play assembly');
  await expect(film).toHaveCSS('opacity', '0');
  await button.click();
  await expect(button).toHaveAccessibleName('Pause');
  const original = await film.evaluate((v: HTMLVideoElement) => v.src);
  await film.dispatchEvent('reject-first-play');
  await expect
    .poll(() => film.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0.55);
  await button.click();
  await expect(button).toHaveAccessibleName('Resume');
  await film.evaluate((v: HTMLVideoElement) => {
    Object.defineProperty(v, 'error', { value: { code: 3 } });
    v.dispatchEvent(new Event('error'));
  });
  await expect(button).toHaveAccessibleName('Resume');
  expect(await film.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  expect(original).toMatch(/mechanism\.(mp4|webm)$/);
});

test('a failed movie falls back once and keeps the original poster until an explicit retry', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/', { waitUntil: 'networkidle' });
  const film = page.locator('.origin-film');
  const button = page.locator('.origin-play');
  await film.evaluate((v: HTMLVideoElement) => {
    const play = v.play.bind(v);
    const canPlayType = v.canPlayType.bind(v);
    v.canPlayType = () => 'probably' as const;
    const attempts: string[] = [];
    v.play = () => {
      attempts.push(new URL(v.src).pathname);
      v.dataset.attempts = attempts.join(',');
      if (attempts.length === 2) {
        v.play = play;
        v.canPlayType = canPlayType;
      }
      return Promise.reject(new DOMException('Bad movie', 'NotSupportedError'));
    };
  });
  await button.click();
  await expect(button).toHaveAccessibleName('Retry animation');
  await expect(film).toHaveAttribute(
    'data-attempts',
    '/studio/mechanism.mp4,/studio/mechanism.webm'
  );
  await expect(page.locator('.origin-field-canvas')).toHaveCSS('opacity', '1');
  await expect(film).toHaveCSS('opacity', '0');
  await button.click();
  await expect(button).toHaveAccessibleName('Pause');
  await expect
    .poll(() => film.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0.55);
});

// Simulate a device that does not advertise AVIF even when CI has the codec.
test.describe('native picture fallback', () => {
  test.use({ javaScriptEnabled: false });
  test('the first frame and all three feature illustrations work without AVIF or JS', async ({
    page,
  }) => {
    const media: string[] = [];
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname;
      if (p.startsWith('/studio/')) media.push(p);
    });
    await page.route('**/*', async (route) => {
      if (!route.request().isNavigationRequest()) return route.continue();
      const res = await route.fetch();
      await route.fulfill({
        response: res,
        body: (await res.text()).replaceAll('type="image/avif"', 'type="image/unsupported"'),
      });
    });
    await page.goto('/', { waitUntil: 'load' });
    const art = page.locator('.origin-field img, .capability-art-frame img');
    await expect(art).toHaveCount(4);
    for (const image of await art.all()) {
      await image.scrollIntoViewIfNeeded();
      await expect(image).toBeVisible();
      await expect
        .poll(() => image.evaluate((i: HTMLImageElement) => i.naturalWidth))
        .toBeGreaterThan(300);
      expect(await image.evaluate((i: HTMLImageElement) => i.currentSrc)).toMatch(
        /\/studio\/[a-z0-9-]+\.jpg$/
      );
    }
    expect(media.filter((p) => p.includes('/engine'))).toHaveLength(1);
    expect(media.filter((p) => /\.(avif|mp4|webm)$/.test(p))).toEqual([]);
  });
});

test('every exported studio JPEG decodes at the specified dimensions', async ({ page }) => {
  const files = await readdir('out/studio');
  const originals = files.filter((p) => p.endsWith('.avif') && p !== 'engine.avif');
  expect(originals.length).toBeGreaterThan(0);
  const jpeg = originals.map((p) => p.replace(/\.avif$/, '.jpg')).sort();
  expect(files.filter((p) => p.endsWith('.jpg')).sort()).toEqual(jpeg);
  await page.goto('/studio/engine-840.jpg');
  for (const name of jpeg) {
    const dimensions = await page.evaluate(async (file) => {
      const i = new Image();
      i.src = '/studio/' + file;
      await i.decode();
      return [i.naturalWidth, i.naturalHeight];
    }, name);
    expect(dimensions, name).toEqual(
      name === 'engine-840.jpg' ? [840, 660] : name.endsWith('-720.jpg') ? [720, 540] : [1440, 1080]
    );
  }
});
