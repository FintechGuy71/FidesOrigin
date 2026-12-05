import { test, expect } from "@playwright/test";

const routes = [
  { locale: "en", path: "/blog/mica-stablecoin-compliance" },
  { locale: "cn", path: "/cn/blog/mica-stablecoin-compliance" },
  { locale: "tw", path: "/tw/blog/mica-stablecoin-compliance" },
  { locale: "jp", path: "/jp/blog/mica-stablecoin-compliance" },
];
const sources = [
  "https://eur-lex.europa.eu/eli/reg/2023/1114/oj/eng",
  "https://eur-lex.europa.eu/EN/legal-content/summary/european-crypto-assets-regulation-mica.html",
  "https://www.eba.europa.eu/regulation-and-policy/asset-referenced-and-e-money-tokens-mica",
  "https://www.esma.europa.eu/esmas-activities/digital-finance-and-innovation/markets-crypto-assets-regulation-mica",
];

for (const { locale, path } of routes) {
  test(`MiCA sources: ${locale} links are keyboard and touch accessible`, async ({ page }) => {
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
