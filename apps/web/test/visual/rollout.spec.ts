import { expect, test } from '@playwright/test';

const previous = 'a'.repeat(40);
const current = 'b'.repeat(40);
const path = '/jp/blog/ofac-sanctions-screening-blockchain';

for (const scenario of ['newer', 'unchanged', 'draft', 'during-check', 'recent', 'history']) {
  test(
    'a retired chunk at first paint respects the document and user state ' + scenario,
    async ({ page }) => {
      let navigations = 0;
      let committed = 0;
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame() && new URL(frame.url()).pathname === path) {
          committed = navigations;
        }
      });
      let checks = 0;
      let failures = 0;
      let chunk = '';
      const withRevision = (html: string, revision: string) =>
        html
          .replace(/data-fo-rollout="[^"]*"/, 'data-fo-rollout="' + revision + '"')
          .replace(/<meta name="fidesorigin-revision"[^>]*>/g, '')
          .replace(
            '</head>',
            '<meta name="fidesorigin-revision" content="' + revision + '"/></head>'
          );
      await page.route('**/_next/static/chunks/**', (route) => {
        if (new URL(route.request().url()).pathname !== chunk || navigations !== 1)
          return route.continue();
        failures++;
        return route.fulfill({ status: 404, contentType: 'text/plain', body: 'retired' });
      });
      await page.route('**/_next/static/css/**', async (route) => {
        if (navigations === 1) await new Promise((resolve) => setTimeout(resolve, 200));
        await route.continue().catch(() => undefined);
      });
      await page.route('**' + path, async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        if (!route.request().isNavigationRequest()) {
          checks++;
          expect(route.request().method()).toBe('GET');
          if (scenario === 'during-check') {
            await page.evaluate(() => document.dispatchEvent(new Event('input')));
          }
          return route.fulfill({
            response,
            body: withRevision(html, scenario === 'unchanged' ? previous : current),
          });
        }
        navigations++;
        if (navigations > 1) return route.fulfill({ response, body: withRevision(html, current) });
        const interact =
          scenario === 'draft' ? '<script>document.dispatchEvent(new Event("input"))</script>' : '';
        const guard = html.indexOf('<script data-fo-rollout=');
        expect(guard).toBeGreaterThan(0);
        expect(guard).toBeLessThan(html.indexOf('<link'));
        const firstScript = html.match(/<script src="(\/_next\/static\/chunks\/[^"]+\.js)"/);
        expect(firstScript).not.toBeNull();
        chunk = firstScript![1];
        return route.fulfill({
          response,
          body: withRevision(html, previous).replace('<link', interact + '<link'),
        });
      });
      if (scenario === 'recent')
        await page.addInitScript(() =>
          sessionStorage.setItem('fo:asset-reload', String(Date.now()))
        );
      if (scenario === 'history')
        await page.addInitScript(() => {
          const entries = performance.getEntriesByType.bind(performance);
          Object.defineProperty(performance, 'getEntriesByType', {
            value: (type: string) =>
              type === 'navigation' ? [{ type: 'back_forward' }] : entries(type),
          });
        });
      await page.goto(path, { waitUntil: 'commit' });
      // Engines may speculatively fetch the same failed asset again.
      await expect.poll(() => failures).toBeGreaterThan(0);
      if (scenario === 'newer') {
        await expect.poll(() => navigations).toBe(2);
        // The route handler sees the request before the second document commits.
        // Reading sessionStorage before commit races with the old document's disposal.
        await expect.poll(() => committed).toBe(2);
        expect(
          await page.evaluate(() => Number(sessionStorage.getItem('fo:asset-reload')))
        ).toBeGreaterThan(0);
      }
      if (scenario === 'unchanged' || scenario === 'during-check')
        await expect.poll(() => checks).toBe(1);
      await expect(page.locator('h1').first()).toBeVisible();
      await page.waitForLoadState('load');
      expect(navigations).toBe(scenario === 'newer' ? 2 : 1);
      expect(checks).toBe(['newer', 'unchanged', 'during-check'].includes(scenario) ? 1 : 0);
    }
  );
}
