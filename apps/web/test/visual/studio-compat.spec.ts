import { test, expect } from '@playwright/test';
import { readdir } from 'node:fs/promises';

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
