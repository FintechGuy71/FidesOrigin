# findings/88 — Production UI Verification 残留的根因修复与闭环

（2026-12-12，主会话串行；承接 findings/86）

## 88.1 背景

findings/86 §86.7 记 main 上 Production UI Verification 连续失败，直接原因是所有页面请求
`api.studio.thegraph.com` 返回 429，脚本断言「No page obtained live metrics」后退出。
当时判定为第三方限流与 `apps/web` 范围外，本轮按用户要求做掉。

## 88.2 根因

官网是静态导出（`next.config.js` 的 `output: "export"`），浏览器侧没有服务端，
链上档案数由**每个访客**直连 The Graph Studio 分页查询。上游配额被打满后，
`useLiveMetrics` 的两个请求之一失败，整体退回 `cached`，
而 `verify-release-ui` 只在 `data-metrics-status="live"` 时置 `liveMetricsSeen`，断言因此失败。

关键缺口在网关侧：官网早已改为请求 `/api/v1/public/onchain-profiles`，
但网关的公开动作表只登记了 `stats` 与 `risk-check`，该端点返回 404 `Unknown public action`。
**修复其实已在本地完整实现（实现、路由登记、openapi、单测、官网改动），只是从未推送。**

## 88.3 修复

网关新增 `GET /v1/public/onchain-profiles`：

- 与 `public/stats` 一致的防护组合 —— CORS 白名单（`withMiddleware`）+ 端点级限流（20 req/min/IP，独立桶）+ 强制 GET-only
- 60s 实例内缓存（与响应头 CDN 窗口对齐）+ 上游失败 30s 冷却，不再逐请求去撞 429
- 游标分页带安全边界：上限保护、游标必须为非空唯一字符串、重复游标即失败
- 上游不可用时返回 503 `ONCHAIN_PROFILES_UNAVAILABLE` 且 `Cache-Control: no-store`

官网 `live-metrics` 改为读取该端点的 `onchain_profiles_total`，移除浏览器直连 Subgraph 的分页逻辑。

## 88.4 连带修复（缺一个都会让 CI 继续红）

- `static-server.mjs` 补 `VISUAL_AUDIT_MODE` 下的该端点桩 —— 缺它 Lighthouse 因 404 掉 `best-practices` 分（实测 0.96，要求 ≥1）
- `art-precision` / `accessibility` / `brand-integrity` / `cold-start` / `hero` / `layout-integrity` / `resilience` / `responsive-matrix` / `rum` / `visual` 十个用例把 Subgraph 桩换成新端点桩
- `live-metrics` 单测改为断言读取网关总数
- `verify-all-routes.mjs` 补新端点桩

## 88.5 验证

- 网关单测 6/6 通过（游标推进、缺失游标、重复游标、缓存命中、失败冷却、非 GET 拒绝）
- PR #294 共 22 项检查全部通过（含 Lighthouse 桌面与移动、Visual Regression、lint-and-typecheck、Secret Scan）
- 线上实测 `https://fidesorigin-api.vercel.app/v1/public/onchain-profiles` 与
  `https://fidesorigin.com/api/v1/public/onchain-profiles` 均返回 200，`onchain_profiles_total` 为 145
- **Production UI Verification 在合并提交上成功**（此前同一工作流在连续四个 main 提交上失败）

## 88.6 并行修复

另一个会话同时提交了 PR #295（`71b43cec`），做了同一件事，先于本轮合并进入 main；
两者内容一致、互不冲突，main 上该端点工作正常。

## 88.7 合约残留的处置

findings/87 记的两条合约修复（02-P2-8 / 02-P2-9）已合并进源码，但**未上链应用**。
按 findings/87 §87.8 的判断：应用需 diamondCut（48 小时时间锁 + 部署者私钥），
02-P2-8 当前无数据损坏，02-P2-9 会改变执法语义并清空当日累计，
当前单发行方场景下收益低于风险。该判断未变，故不上链；
链上实测无在飞提案，日后若决定上链不会孤立任何提案。

## 88.8 本轮交付物

- 本文件（Production UI Verification 残留的根因、修复与验证）
