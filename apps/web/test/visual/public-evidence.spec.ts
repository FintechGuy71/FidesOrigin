import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  PUBLIC_EVIDENCE_BYTES,
  PUBLIC_EVIDENCE_FILENAME,
  PUBLIC_EVIDENCE_PATH,
  PUBLIC_EVIDENCE_SHA256,
  RELEASE_EVIDENCE_URL,
  RELEASE_URL,
} from '../../lib/verification-release.mjs';

for (const locale of ['', '/cn', '/tw', '/jp']) {
  test(`release evidence downloads without GitHub ${locale || 'en'}`, async ({ page }) => {
    await page.route('https://github.com/**', (route) => route.abort());
    await page.route('https://release-assets.githubusercontent.com/**', (route) => route.abort());
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(locale + '/verification');
    const link = page.locator(`a[href="${PUBLIC_EVIDENCE_PATH}"]`);
    await expect(link).toHaveAttribute('download', PUBLIC_EVIDENCE_FILENAME);
    await expect(page.locator(`a[href="${RELEASE_EVIDENCE_URL}"]`)).toBeVisible();
    await expect(page.locator(`a[href="${RELEASE_URL}"]`)).toBeVisible();
    const checksum = page.getByText(PUBLIC_EVIDENCE_SHA256, { exact: true });
    await expect(checksum).toBeVisible();
    await link.scrollIntoViewIfNeeded();
    await expect(link).toHaveAccessibleName(/\S/);
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toBe(PUBLIC_EVIDENCE_FILENAME);
    const path = await download.path();
    expect(path).toBeTruthy();
    const bytes = await readFile(path!);
    expect(bytes.length).toBe(PUBLIC_EVIDENCE_BYTES);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(PUBLIC_EVIDENCE_SHA256);
    for (const width of [320, 640, 768]) {
      await page.setViewportSize({ width, height: 760 });
      await expect
        .poll(() => checksum.evaluate((el) => el.scrollWidth <= el.clientWidth))
        .toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width
      );
    }
  });
}
