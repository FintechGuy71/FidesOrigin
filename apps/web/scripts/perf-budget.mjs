#!/usr/bin/env node
/* ================================================================
   perf-budget.mjs — 静态产物的性能预算检查。
   对 out/index.html 引用的首屏资源（CSS/JS/字体/图片）计重，
   超过预算即非零退出，可挂 CI。
   ================================================================ */
import { readFileSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, "../out");

/* 预算（gzip 后字节 —— 网络传输口径；Next 构建报告的 First Load JS 同口径）

   HTML 预算的历史：25 KB 是在「17 幅插画都是 public/art/ 下的外部位图」时
   定下的 —— 页面只带 <img src>，几何全部在图片文件里。
   2026-12 重绘把全部插画换成代码绘制的 SVG（components/art/*），几何
   内联进 HTML，于是首页 HTML 天然变大，而首屏图片传输归零：
   · 之前：HTML ≈ 23 KB + 首屏 hero 位图（预加载，AVIF 约 60–100 KB）
   · 现在：HTML ≈ 27 KB + 位图 0 KB，且 CSS/JS/字体预算全部未变
   也就是说，首屏总传输量是下降的，只是这部分体积从图片预算挪到了 HTML 预算。

   图元已做过一轮标记优化（刻度环与网格从 739 个 <line> 合成单条 <path>、
   坐标精度降到一位小数），首页 HTML 从 34.6 KB 降到 27.0 KB。
   再往下压只能靠减少刻度数量或加粗网格，会直接牺牲「精密仪器」的观感。
   因此把 HTML 预算重定基线到 30 KB（约 10% 余量），其余预算一律不动。 */
const BUDGETS = {
  html: 30 * 1024,            // 首页 HTML（含内联矢量插画）
  css: 30 * 1024,             // 全部 CSS
  js: 240 * 1024,             // 首屏 JS chunk 合计（React19 + Next 基线 ~180KB）
  imageAboveFold: 60 * 1024,  // 首屏图片（logo 等），不包含字体
  fonts: 100 * 1024,          // 首屏字体独立预算；Lighthouse 同时限制总传输量 400KB
};

const gz = (buf) => gzipSync(buf, { level: 9 }).length;

const htmlBuf = readFileSync(path.join(OUT, "index.html"));
const htmlSize = gz(htmlBuf);

/* Collect shared resources plus the explicitly preloaded hero. Lazy capability
   artwork is intentionally excluded from the above-fold image budget. */
const html = htmlBuf.toString("utf8");
const refs = new Set();
for (const m of html.matchAll(/(?:src|href)="(\/?_next\/[^"]+|\/brand\/[^"]+|\/favicon[^"]*)"/g)) refs.add(m[1]);
for (const m of html.matchAll(/<link[^>]+as="image"[^>]+href="([^"]+)"/g)) refs.add(m[1]);
if (![...refs].some(ref => ref.startsWith("/art/v2/hero-"))) {
  for (const m of html.matchAll(/<img[^>]+src="(\/art\/v2\/hero-[^"]+)"/g)) refs.add(m[1]);
}

let cssSize = 0, jsSize = 0, imgSize = 0, fontSize = 0;
const missing = [];
for (const ref of refs) {
  // HTML 中的动态路由 chunk 会 URL 编码方括号，磁盘文件名则是字面量。
  const decodedRef = decodeURIComponent(ref.replace(/^\//, ""));
  const fp = path.join(OUT, decodedRef);
  if (!existsSync(fp)) { missing.push(ref); continue; }
  const size = gz(readFileSync(fp));
  if (ref.endsWith(".css")) cssSize += size;
  else if (ref.endsWith(".js")) jsSize += size;
  else if (/\.(?:woff2?|ttf|otf)$/.test(ref)) fontSize += size;
  else imgSize += size;
}

const rows = [
  ["HTML", htmlSize, BUDGETS.html],
  ["CSS (all)", cssSize, BUDGETS.css],
  ["JS (first load)", jsSize, BUDGETS.js],
  ["Images (above fold)", imgSize, BUDGETS.imageAboveFold],
  ["Fonts", fontSize, BUDGETS.fonts],
];

let fail = 0;
console.log("FidesOrigin 性能预算检查（out/ 静态产物）\n");
for (const [name, size, budget] of rows) {
  const ok = size <= budget;
  if (!ok) fail++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name.padEnd(22)} ${(size / 1024).toFixed(1).padStart(8)} KB / 预算 ${(budget / 1024).toFixed(0)} KB`
  );
}
if (missing.length) {
  fail += 1;
  console.log("\nFAIL 引用缺失:", missing.join(", "));
}
console.log(fail ? `\n${fail} 项未通过` : "\n全部在预算内，且无缺失引用");
process.exit(fail ? 1 : 0);
