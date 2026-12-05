import { test, expect } from "@playwright/test";

const routes = [
  { locale: "en", path: "/blog/travel-rule-on-chain" },
  { locale: "cn", path: "/cn/blog/travel-rule-on-chain" },
  { locale: "tw", path: "/tw/blog/travel-rule-on-chain" },
  { locale: "jp", path: "/jp/blog/travel-rule-on-chain" },
];
const sources = [
  "https://www.fatf-gafi.org/content/dam/fatf/documents/recommendations/Updated-Guidance-VA-VASP.pdf",
  "https://www.fatf-gafi.org/en/publications/Fatfrecommendations/update-Recommendation-16-payment-transparency-june-2025.html",
  "https://eur-lex.europa.eu/eli/reg/2023/1113/oj/eng",
];

for (const { locale, path } of routes) {
  test(`travel rule sources: ${locale} links are keyboard and touch accessible`, async ({ page }) => {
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
