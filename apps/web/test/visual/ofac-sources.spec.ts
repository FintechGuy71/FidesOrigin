import { test, expect } from "@playwright/test";

const routes = [
  { locale: "en", path: "/blog/ofac-sanctions-screening-blockchain" },
  { locale: "cn", path: "/cn/blog/ofac-sanctions-screening-blockchain" },
  { locale: "tw", path: "/tw/blog/ofac-sanctions-screening-blockchain" },
  { locale: "jp", path: "/jp/blog/ofac-sanctions-screening-blockchain" },
];
const sources = [
  "https://ofac.treasury.gov/media/913571/download",
  "https://ofac.treasury.gov/faqs/topic/1626",
  "https://ofac.treasury.gov/faqs/all-faqs",
];

for (const { locale, path } of routes) {
  test(`OFAC sources: ${locale} links are keyboard and touch accessible`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    const links = page.locator(".blog-content .source-link");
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
