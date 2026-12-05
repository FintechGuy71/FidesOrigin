import { test, expect } from "@playwright/test";

const routes = [
  { locale: "en", path: "/blog/why-on-chain-compliance" },
  { locale: "cn", path: "/cn/blog/why-on-chain-compliance" },
  { locale: "tw", path: "/tw/blog/why-on-chain-compliance" },
  { locale: "jp", path: "/jp/blog/why-on-chain-compliance" },
];
const sources = [
  "https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/examples/CompliantStableCoin.sol",
  "https://github.com/FintechGuy71/FidesOrigin/blob/main/apps/contracts/contracts/FidesCompliance.sol",
];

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
