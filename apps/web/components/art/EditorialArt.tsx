/* ═══════════════════════════════════════════════════════════════════
   EDITORIAL SLUGS — 重绘插画的 slug 清单
   ═══════════════════════════════════════════════════════════════════
   v1：17 幅插画是 public/art/v2/ 下的位图。
   v2：全部改为代码绘制 SVG —— 本文件原先承载 13 个场景（5 幅文章封面
       + 8 幅内页插画）。
   v3：重绘为 public/illustrations/art-<slug>.jpg 位图，13 个代码绘制场景
       随之删除。ArtImage 仍按这份清单校验 legacy 调用点传入的
       /art/<slug>.webp，因此清单保持不变，本文件不再渲染任何 SVG。
   ═══════════════════════════════════════════════════════════════════ */

export const EDITORIAL_SLUGS = [
  "about-trust",
  "security-review",
  "use-case-stablecoin",
  "use-case-rwa",
  "use-case-smart-wallet",
  "travel-rule-on-chain",
  "ofac-sanctions-screening-blockchain",
  "hong-kong-stablecoin-license",
  "mica-stablecoin-compliance",
  "why-on-chain-compliance",
  "scenario-stablecoin-controls",
  "scenario-rwa-controls",
  "scenario-wallet-controls",
];
