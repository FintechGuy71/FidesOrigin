import type { Locale } from "./locales";

/* ================================================================
   路由可用性（客户端安全）
   ─────────────────────────
   i18n/registry.ts 在模块顶层 import 了全部页面组件，因此不能被
   "use client" 的 SiteHeader / SiteFooter 引用 —— 那会把所有页面组件
   打进客户端 bundle。这里只保留「哪些路径目前只有英文版」这一条数据。

   为什么必须有：静态导出下 /cn/case-studies 与 /cn/contact 并不存在，
   verify-all-routes.mjs 的 targetExists() 会把它们判为坏链，
   verify-release-ui.mjs 也会因 404 失败。

   维护约定：新增仅英文页面时必须同步此处。
   ================================================================ */
export const EN_ONLY_PATHS: ReadonlySet<string> = new Set(["/case-studies", "/contact"]);

export function isPathAvailable(path: string, lang: Locale): boolean {
  return lang === "en" || !EN_ONLY_PATHS.has(path);
}
