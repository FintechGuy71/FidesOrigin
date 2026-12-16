import { test, expect } from "@playwright/test";

const routes = [
  { locale: "en", path: "/blog/hong-kong-stablecoin-license" },
  { locale: "cn", path: "/cn/blog/hong-kong-stablecoin-license" },
  { locale: "tw", path: "/tw/blog/hong-kong-stablecoin-license" },
  { locale: "jp", path: "/jp/blog/hong-kong-stablecoin-license" },
];
const sources = [
  "https://www.hkma.gov.hk/eng/news-and-media/press-releases/2025/07/20250729-4/",
  "https://www.hkma.gov.hk/media/eng/doc/key-functions/ifc/stablecoin-issuers/Guideline_on_supervision_of_licensed_stablecoin_issuers_eng.pdf",
  "https://www.hkma.gov.hk/media/eng/doc/key-functions/ifc/stablecoin-issuers/Explanatory_Notes_on_Licensing_of_Stablecoin_Issuers_eng.pdf",
  "https://www.hkma.gov.hk/eng/news-and-media/press-releases/2026/04/20260410-4/",
  "https://www.hkma.gov.hk/eng/key-functions/international-financial-centre/stablecoin-issuers/",
];

for (const { locale, path } of routes) {
  test(`Hong Kong stablecoin sources: ${locale} links are keyboard and touch accessible`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    const rule = page.locator(`.fio-plate a[href="${sources[1]}#page=5"]`);
    await expect(rule).toContainText("2.2");
    const lookup = page.locator('.fio-plate a[href="https://www.hkma.gov.hk/eng/regulatory-resources/registers/register-of-licensed-stablecoin-issuers/"]');
    await expect(lookup).toHaveCount(1);
    await expect(lookup).toContainText("FRS01");
    await expect(lookup).toContainText("Anchorpoint Financial Limited");
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const target of [rule, lookup]) {
        await target.focus();
        await expect(target).toBeFocused();
        const rect = await target.evaluate(element => element.getBoundingClientRect().toJSON());
        expect(rect.height).toBeGreaterThanOrEqual(44);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(width);
      }
    }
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
