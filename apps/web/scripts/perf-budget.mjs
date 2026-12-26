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

   首页画布按视口加载一幅静帧。首屏图片按较大的候选文件计重。 */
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
// A native picture selects a single candidate. Charge the largest option.
const posters = ["/studio/engine.avif", "/studio/engine-840.avif", "/studio/engine-840.jpg"];
for (const poster of posters) {
  if (!html.includes(poster)) throw new Error("Missing first-frame alternative: " + poster);
  refs.add(poster);
}

let cssSize = 0, jsSize = 0, imgSize = 0, fontSize = 0, posterSize = 0;
const missing = [];
const metricsChunks = [];
for (const ref of refs) {
  // HTML 中的动态路由 chunk 会 URL 编码方括号，磁盘文件名则是字面量。
  const decodedRef = decodeURIComponent(ref.replace(/^\//, ""));
  const fp = path.join(OUT, decodedRef);
  if (!existsSync(fp)) { missing.push(ref); continue; }
  const content = readFileSync(fp);
  const size = gz(content);
  if (ref.endsWith(".js") && content.includes("evm-address-union-v1")) metricsChunks.push(ref);
  if (ref.endsWith(".css")) cssSize += size;
  else if (ref.endsWith(".js")) jsSize += size;
  else if (/\.(?:woff2?|ttf|otf)$/.test(ref)) fontSize += size;
  else if (posters.includes(ref)) posterSize = Math.max(posterSize, size);
  else imgSize += size;
}

const rows = [
  ["HTML", htmlSize, BUDGETS.html],
  ["CSS (all)", cssSize, BUDGETS.css],
  ["JS (first load)", jsSize, BUDGETS.js],
  ["Images (above fold)", imgSize + posterSize, BUDGETS.imageAboveFold],
  ["Fonts", fontSize, BUDGETS.fonts],
];

let fail = 0;
if (metricsChunks.length !== 1) {
  fail++;
  console.error("FAIL 首页应只加载一份去重统计模块", metricsChunks);
}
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
