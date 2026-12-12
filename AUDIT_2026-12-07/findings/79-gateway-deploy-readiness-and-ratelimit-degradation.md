# findings/79 — 网关部署就绪度与限流静默降级风险

（2026-12-12，主会话串行；承接 findings/74、findings/77）

## 79.1 背景

findings/74 已把「后端/API 未上线」拆成可核对的项。本轮进一步核到**部署就绪度**层面：
跑通网关自带测试，并检查在 Vercel serverless 形态下会静默失效的机制。

## 79.2 部署就绪度：网关自带测试全通过

`apps/api` 的 `node --test test/*.test.js` —— **16 tests / 16 pass / 0 fail**，退出码 0。
网关在代码层面具备上线条件；阻塞只剩凭据与上游可达性（findings/74 §74.7）。

## 79.3 限流在 Redis 不可用时静默降级为进程内内存

网关限流中间件优先走 Redis，不可用时**静默**回退到进程内 Map，只打一条 warning：

- `apps/api/api/_middleware/rateLimit.js:65` 的 `[RateLimit] Redis error, falling back to memory:`
- 内存桶是模块级单例，见 `apps/api/api/_middleware/rateLimit.js:82` 的 `const memoryStore = new Map(); // ip -> { count, resetTime }`
- 模块自己的注释已写明后果，见 `apps/api/api/_middleware/rateLimit.js:201` 的 `内存降级仅单实例`

**在 Vercel serverless 下这条降级路径等于限流失效**：每个并发实例各有自己的 `memoryStore`，实例还会被冻结与回收。
于是实际全局配额变成「单实例配额 × 实例数」，攻击者把请求摊到多个实例即可绕过。
更糟的是重连策略——`apps/api/api/_middleware/rateLimit.js:53` 的 `if (times > 3) return null; // stop retrying after 3 attempts`：
一次冷启动连不上之后，该实例在**整个生命周期内**都不会再试 Redis，永久停留在内存模式。

## 79.4 对部署清单的修正

findings/74 §74.7 把 `REDIS_URL` 与其余 6 项环境变量并列。本轮结论是：**`REDIS_URL` 不是「建议项」而是「安全必需项」**——
因为它的缺失不会让部署失败，而是让限流在无声中退化为单实例配额。部署前必须确认该变量已设置且可达。

另注：`TRUST_PROXY` 在 Vercel 上会自动生效，见 `apps/api/api/_middleware/rateLimit.js:110` 的 `const TRUST_PROXY = process.env.TRUST_PROXY === 'true' || !!process.env.VERCEL;`——
Vercel 边缘会覆写代理头，客户端伪造的会被平台剥离，因此该自动信任是安全的。

## 79.5 P1 PARTIAL 的可复算边界

findings/77 §77.6 记「13 条 P1 PARTIAL 未复算」。本轮核实了可复算的部分：

- 各单元收口件确实逐个报告了本单元的处置，例如 findings/47 记「findings/10 汇总——4 P0 FIXED / 4 P1 FIXED / 10 P2 = 6 FIXED + 4 PARTIAL / 4 P3 = 3 FIXED + 1 PARTIAL」，即单元 10 的 4 条 P1 已全部 FIXED。
- 但归档**没有任何一条 post-§29 的 P1 聚合口径**，且各收口件的口径不统一（有的按 P2/P3 报、有的按 P1 报）。

因此这 13 条的**当前准确条数无法从归档可靠重建**。要得到确定值，需要回到 13 个单元的原始 findings 文件逐条重判。
本轮不给出数字，避免制造一个不可靠的聚合值。

## 79.6 本轮交付物

- 本文件（网关部署就绪度、限流静默降级风险与部署清单修正）
