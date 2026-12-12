# findings/74 — 部署形态约束（backend 非 Vercel serverless 形态）与 319 条口径终态更正

（2026-12-12，主会话串行；承接 findings/73 与 SUMMARY §61）

## 74.1 背景

「后端/API 未上线」长期被表述为一句笼统结论。本轮用只读预检把它拆成可核对的项，并同时更正一条已被反复引用的过期口径。
本轮未执行任何部署、未执行任何链上写操作。

## 74.2 预检实测结果

新增只读预检 `.verify/scratch/vercel-api-preflight.cjs`，实测输出：

| 项 | 结果 |
|---|---|
| apps/api 具备 Vercel serverless 形态 | 是（有 vercel.json、有 api/ 目录、依赖 @vercel/kv 与 ioredis） |
| 全仓是否存在 .vercel 链接目录 | 否（从未 link、从未部署） |
| 根 vercel.json 的 git 自动部署 | 已显式关闭 |
| backend 是否具备 Vercel serverless 形态 | 否（无 vercel.json；有 Dockerfile、docker-compose.prod.yml、.render-autodeploy-probe） |
| apps/api 必需环境变量 | 7 项全部缺失 |

## 74.3 关键结论一：apps/api 是纯代理，单独上线必然全路由 503

`apps/api/BOUNDARY.md` 把架构边界写死——网关不得含业务逻辑、不得持有内存状态：

- `apps/api/BOUNDARY.md:13` 的 `* 1. apps/api/ MUST NOT contain business logic`
- `apps/api/BOUNDARY.md:14` 的 `* 2. apps/api/ MUST NOT maintain in-memory state`

代理目标与凭证全部来自环境变量，缺省值是本机回环地址：

- `apps/api/api/_lib/proxy.js:10` 的 `const BACKEND_API_URL = process.env.BACKEND_API_URL || 'http://localhost:8000';`
- `apps/api/api/_lib/proxy.js:12` 的 `const BACKEND_API_KEY = process.env.BACKEND_API_KEY || '';`
- `apps/api/api/_lib/proxy.js:14` 的 `const HMAC_SECRET = process.env.HMAC_SECRET || process.env.SECRET_KEY || '';`

因此**只把 apps/api 部署到 Vercel 而没有可达的 backend，线上每条代理路由都会返回 503**。
写操作更是 fail-closed——未配置代签密钥时代理直接拒绝发送未签名写请求并回 503。

## 74.4 关键结论二：backend 不是 Vercel serverless 形态，移植属产品级改造

源码取证确认六处与 serverless 生命周期直接冲突的构造：

- `backend/app/database.py:139` 的 `await conn.run_sync(Base.metadata.create_all)` —— lifespan 每次冷启动都建表并 seed。
- `backend/app/main.py:69` 的 `cleanup_task = asyncio.create_task(_websocket_cleanup_loop())` —— 常驻后台清理循环，响应返回即随实例冻结。
- `backend/app/core/message_queue.py:332` 的 `self._subscriber_task = asyncio.create_task(self._message_loop())` —— 进程内消息循环。
- `backend/app/core/lock_manager.py:197` 的 `task = asyncio.create_task(watchdog())` —— 分布式锁的进程内看门狗。
- `backend/app/core/security.py:703` 的 `class RateLimiter:` —— 进程内全局限流单例，多实例下配额会被放大。
- 另有 WebSocket 端点，Vercel serverless 运行时根本不支持。

结论：backend 的目标形态是容器（Docker / Render / VPS，仓库自带 `deploy.sh`、`nginx.conf`、`docker-compose.prod.yml` 与 `.render-autodeploy-probe`），
**把它改造成 Vercel serverless 需要移除 WebSocket、进程内消息队列、分布式锁看门狗与进程内限流**，属于产品级架构决策，不是「最小必要改进」。

## 74.5 关键结论三：根 vercel.json 关闭了 git 自动部署

`vercel.json:4` 的 `"deploymentEnabled": false` —— 任何上线都只能走手动 `vercel --prod`，必须有令牌。

## 74.6 319 条口径终态更正

SUMMARY §20–§24 的滚动口径一律写着「最新口径见 §25.2 = 237 条」，而 §25.2 本身是 2026-12-09 的快照。
归档自己的终态计数在 §41——`AUDIT_2026-12-07/SUMMARY.md:2919` 的 `累计逐条核实 **319 条**（303 + 本单元 16 条），剩余 **0 条**`。

因此：

- findings/06–25 的 P2/P3 共 319 条，**已全部逐条核实，剩余 0 条**。
- 「237 条未逐条核实」是**过期快照**，此后 §26–§41 已把 19 个单元逐个收口。
- 真正仍未闭环的只剩 findings/01 的 P0（线上缺口，需私钥签名）与部署缺口（需令牌与上游可达性）。

## 74.7 上线所需输入（均需用户提供，本会话无法自行取得）

| 输入 | 用途 |
|---|---|
| Vercel 令牌 | 手动部署 apps/api（根 vercel.json 已关闭 git 自动部署） |
| backend 的公网可达地址 | 作为 BACKEND_API_URL；否则网关全路由 503 |
| 7 项网关环境变量 | BACKEND_API_URL、BACKEND_API_KEY、HMAC_SECRET、JWT_SECRET_KEY、REDIS_URL、RULES_ADMIN_API_KEY、RISK_SYNC_API_KEY |
| 部署者私钥 | findings/01 的 P0 线上补救两笔交易 |

## 74.8 本轮交付物

- `.verify/scratch/vercel-api-preflight.cjs`（只读预检，可重复运行）
- 本文件（部署形态约束与 319 条口径终态更正）
