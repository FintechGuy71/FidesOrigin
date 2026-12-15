import { test, expect } from "@playwright/test";

const routes = [
  { locale: "en", path: "/blog/why-on-chain-compliance" },
  { locale: "cn", path: "/cn/blog/why-on-chain-compliance" },
  { locale: "tw", path: "/tw/blog/why-on-chain-compliance" },
  { locale: "jp", path: "/jp/blog/why-on-chain-compliance" },
] as const;
const sources = [
  "https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol",
  "https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/FidesCompliance.sol",
];

test("article dates and reading times share a line below the headline in each language", async ({ page }) => {
  const readingTime = { en: "6 min read", cn: "6 分钟阅读", tw: "6 分鐘閱讀", jp: "6分で読めます" };
  await page.setViewportSize({ width: 375, height: 812 });
  for (const { locale, path } of routes) {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const cover = page.locator(".article-cover");
    const date = cover.locator("time");
    const duration = cover.getByText(readingTime[locale], { exact: true });
    await expect(date).toHaveAttribute("datetime", "2026-06");
    await expect(duration).toBeVisible();
    const title = await cover.getByRole("heading", { level: 1 }).boundingBox();
    const published = await date.boundingBox();
    const estimate = await duration.boundingBox();
    expect(published!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
    expect(Math.abs(published!.y - estimate!.y)).toBeLessThan(2);
    expect(Math.abs(published!.height - estimate!.height)).toBeLessThan(2);
  }
});

for (const { locale, path } of routes) {
  test(`architecture references: ${locale} code and links remain accessible`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    await expect(page.locator(".blog-code-body pre")).toHaveAttribute("tabindex", "0");
    const links = page.locator(".article .source-link");
    await expect(links).toHaveCount(sources.length);
    for (const [index, href] of sources.entries()) {
      const link = links.nth(index);
      await expect(link).toHaveAttribute("href", href);
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(link).toHaveAttribute("rel", /\bnoreferrer\b/);
      await link.scrollIntoViewIfNeeded();
      const box = await link.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    await links.first().focus();
    await expect(links.first()).toBeFocused();
    const hasVisibleFocus = await links.first().evaluate(element => {
      const style = getComputedStyle(element);
      return style.outlineStyle !== "none" || style.boxShadow !== "none";
    });
    expect(hasVisibleFocus).toBe(true);
  });
}
