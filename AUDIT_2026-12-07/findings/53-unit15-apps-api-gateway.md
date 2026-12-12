# 审查单元 15 收口：apps/api 网关

本文件是 `AUDIT_2026-12-07/findings/15-apps-api-gateway.md` 的收口归档。原报告列出 15 条（2 P1 + 7 P2 + 6 P3）。本轮逐条对当前代码重新取证，不采信原报告的基线声明。

## 1. 结论

- 15 条中 **14 条已确认修复**，全部为「本轮之前已落地」，本轮不冒充为本轮修复。
- 剩余 1 条（P2-5 残余）经全仓取证确认为**死代码**，本轮补上 DEPRECATED 横幅。
- 本轮另做 1 项 P3 补强：把 `test/**/*` 纳入 `tsconfig.json` 的 `include`。
- **本轮改动 2 个文件**，均无运行时行为变更。
- 验证：`tsc --noEmit` EXIT=0（23 个文件受检）、`node --test` 16/16 通过、`npm run lint` EXIT=0（0 error / 1 warning）、1 轮变异验证双向命中。
- **发现原报告 1 处事实错误**（P1-1 的「后端发小写」子命题），见 §3.1.3。

## 2. 基线核验

原报告自述「all 34 files, complete line-by-line」并给出各文件行数。逐项核对当前仓库：

- 文件总数：原报告 34，当前实测 **32**（23 个 `.js` + 9 个非 JS，含嵌套的 `api/package.json`）。
- `api/_lib/utils.js`：原报告 772 行，当前 **1054** 行。
- `api/_middleware/rateLimit.js`：原报告 198 行，当前 **252** 行。
- `api/risk-sync.js`：原报告 367 行，当前 **300** 行。
- `openapi.yaml`：原报告 753 行，当前 **1788** 行。
- `api/_lib/proxy.js`：原报告 163 行，改动前实测 **163** 行（一致）。
- `api/v1/dashboard/events.js`：当前 **37** 行；`lib/public/stats.js`：当前 **47** 行。

说明：此前基线扫描记为 30 个文件，与本次 32 相差 2 个 —— `.gitignore`（`tools.glob` 默认跳过点文件）与 `eslint.config.mjs`（漏扫）。本轮改用 `fs.readdirSync` 递归枚举（排除 `node_modules` / `.turbo`）后重算。

快照比对（`.audit-backup-20261207`，覆盖全部 32 个文件）：**20/32 与快照不同**，**0 个快照缺失**（无新增模块）。未变的 12 个为 `.gitignore`、`BOUNDARY.md`、`api/package.json`、`eslint.config.mjs`、`package.json`、`turbo.json`、`api/_lib/cookies.js`、`api/_lib/jwt.js`、`api/v1/public/[action].js`、`test/proxy-retry.test.js`、`test/public.test.js`、`test/remediation.test.js`。

因此原报告的行号与结论一律按当前代码重新取证，不沿用。

## 3. 逐条定性（15 条）

### 3.1 [P1] OpenAPI 规格与路由实际产出的响应形状不符，且缺 8 条线上路由

**判定：已修复（本轮之前）。**

#### 3.1.1 响应形状

原报告指规格用 `overallScore` / `overallLevel` / `scores` / `flags` / `addressType`，而这三个字段只由 `utils.js` 里零调用方的 `buildRiskCheckResult` / `buildAddressRisk` 产出。

当前 `openapi.yaml` 中这三个字段**全仓零命中**（grep `overallScore` / `overallLevel` / `addressType` 各 0 次）。规格已改为后端真实形状：

- `openapi.yaml:1083` 新建 `AddressRiskDetail`，`required`（`:1089-1101`）为 `id / address / chain / risk_score / risk_level / risk_factors / known_address / status / tags / report_count / transactions_count / recent_events`，`properties` 起于 `:1102`。
- `openapi.yaml:1197` 新建 `BatchRiskCheckItem`（对应后端 `BatchRiskCheckResultItem`），`required`（`:1203-1209`）为 `address / chain / risk_score / risk_level / risk_factors / known_address`，`properties` 起于 `:1210`。
- `openapi.yaml:1279` 新建 `BatchRiskCheckResult`，`required`（`:1284`）为 `results`，`properties`（`:1286` 起）另有 `summary` / `errors` / `failed`。

与后端逐字段核对（只读取证）：

- `backend/app/schemas.py:80-98` `AddressRiskResponse` + `:101-107` `AddressRiskDetailResponse` 的字段集合与上述 `required` 完全覆盖（`first_seen_at` / `last_updated_at` / `created_at` 为 Optional，规格未列入 required，正确）。
- `backend/app/schemas.py:121-131` `BatchRiskCheckResultItem` 字段为 `address / chain / risk_score / risk_level / risk_factors / known_address / confidence / timestamp`，与 `BatchRiskCheckItem` 一致。
- `backend/app/controllers/addresses.py:220-239` 构造 `AddressRiskDetailResponse` 时逐字段传参，与规格一致。

规格新增的两条声明也已对**网关代码**核实（不只对后端）：

- `AddressRiskDetail` 描述称三条风险路由都代理到同一个后端端点 `GET /api/v1/address/{address}/risk` —— 核实：`api/v1/risk/check.js:39-41`、`api/v1/risk/address/[address].js:36-38`、`lib/public/risk-check.js:49-52` 三处均为 `proxyToBackend(\`/api/v1/address/${address}/risk?chain=${resolved.chain}\`)`（第三条额外带 `timeoutMs: 25000, retries: 1`）。声明成立。
- `BatchRiskCheckResult` 描述称网关把 `errors` / `failed` 合并进上游响应 —— 核实：`api/v1/risk/batch-check.js:67-70` 为 `return res.status(response.status).json({ ...(data || { results: [] }), ...(errors.length ? { errors } : {}), ...(failed.length ? { failed } : {}) });`；另有 `:47` 的全无效早退 `res.status(200).json({ results: [], errors, failed })`。声明成立。

#### 3.1.2 路径数量

原报告指规格只文档化 7 条路径，缺 `/v1/public/stats`、`/v1/auth/*`、`/v1/contact`、`/v1/contact/{id}/receipt`、`/v1/dashboard/events`。

当前规格共 **12 条路径**（原报告的 7 条 + 补齐的 5 条）：

- `:53` `/v1/risk/check`
- `:87` `/v1/risk/batch-check`
- `:131` `/v1/public/risk-check`
- `:167` `/v1/risk/address/{address}`
- `:201` `/v1/dashboard/stats`
- `:232` `/v1/dashboard/events`
- `:265` `/v1/public/stats`
- `:296` `/v1/rules`
- `:416` `/v1/rules/{id}`
- `:556` `/v1/auth/{action}`
- `:657` `/v1/contact`
- `:699` `/v1/contact/{id}/receipt`

#### 3.1.3 原报告的事实错误（重要）

原报告称：`RiskLevel` 声明为大写 `enum: [LOW, MEDIUM, HIGH, CRITICAL, UNKNOWN]`，而「后端发小写（`backend/app/schemas.py:64`）」，并建议「change `RiskLevel` to lowercase」。

**该子命题不成立。** 后端实际发大写：

- `backend/app/models.py:35-41`：`class RiskLevel(str, Enum)` 的成员值为 `LOW = "LOW"` / `MEDIUM = "MEDIUM"` / `HIGH = "HIGH"` / `CRITICAL = "CRITICAL"` / `UNKNOWN = "UNKNOWN"` —— 全部大写。
- `backend/app/controllers/addresses.py:225`：`risk_level=risk_level.value` —— 线上序列化取枚举值，即大写。
- `backend/app/controllers/addresses.py:121` 与 `:159`：降级占位直接写字面量 `risk_level="UNKNOWN"` —— 大写。
- `backend/app/controllers/addresses.py:132`：`level = risk_level.value if hasattr(risk_level, "value") else str(risk_level)` —— 批量路径同样取枚举值。

原报告引用的 `backend/app/schemas.py:87` 是 Pydantic 的 `Field(..., description="风险等级: low/medium/high/critical/unknown")` —— **那是一句过时的字段描述文本，不是线上取值**。原报告把它当成了 wire value。

因此当前规格 `openapi.yaml:998-1004` 的大写枚举是**正确的**，其新增描述也已写明依据：

```yaml
    RiskLevel:
      type: string
      enum: [LOW, MEDIUM, HIGH, CRITICAL, UNKNOWN]
      description: |
        Uppercase, matching app.models.RiskLevel. The risk endpoints serialise
        risk_level.value, and the address_risks.risk_level column stores the same
        uppercase strings.
```

若按原报告的建议把枚举改成小写，会把一个正确的规格改错。本条按「已修复」归档，但原报告的该子命题与对应修复建议记为**误判**。

残余：`backend/app/schemas.py:87` 的 description 仍写小写，与实际取值不符 —— 属 backend 单元，本轮不动。

### 3.2 [P1] 网关 rewrite 表未覆盖 SDK 的 batch-check 路径，`api/v1/risk/batch-check.js` 经发布 URL 不可达

**判定：已修复（本轮之前）。**

原报告指 `vercel.json` 只有 3 条 rewrite，`/api/v1/address/batch-check` 与 `/api/v1/monitor/stats` 均落到不存在的函数上。

当前 `apps/api/vercel.json` 共 7 条 rewrite，4 条新增规则位于 `/v1/:path*` catch-all **之前**：

```json
  { "source": "/api/v1/address/batch-check", "destination": "/api/v1/risk/batch-check" },
  { "source": "/v1/address/batch-check", "destination": "/api/v1/risk/batch-check" },
  { "source": "/api/v1/monitor/stats", "destination": "/api/v1/dashboard/stats" },
  { "source": "/v1/monitor/stats", "destination": "/api/v1/dashboard/stats" },
  { "source": "/v1/:path*", "destination": "/api/v1/:path*" }
```

证据行号：`vercel.json:5`、`:6`、`:7`、`:8`，catch-all 在 `:9`。

回归覆盖：`test/contact-receipt.test.js` 的用例 2「legacy SDK and monitor routes are rewritten before the general API dispatcher」在本轮实测中通过（见 §5）。

### 3.3 [P2] `apps/api` 全仓无 CSRF 防护

**判定：已修复（本轮之前）。**

原报告指 `grep -i csrf apps/api` 零命中，写路径只靠静态 API Key + Origin 白名单，而 admin 通道已是 cookie 鉴权。

当前已实现双提交 CSRF 令牌：

- `api/_lib/utils.js:337` `const CSRF_COOKIE = 'csrf_token';`
- `api/_lib/utils.js:338` `const CSRF_HEADER = 'x-csrf-token';`
- `api/_lib/utils.js:339` `const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);`
- `api/_lib/utils.js:359-368` `issueCsrfToken()`：32 字节 `crypto.randomBytes(...).toString('base64url')`，已存在则复用（避免多标签页拿到不同值），`Path=/; Secure; SameSite=Lax`（`:366`）。
- `api/_lib/utils.js:370-376` `verifyCsrfToken()`：cookie（`:372`）与请求头（`:373`）都必须存在，且经 `_timingSafeEqualStr` 常数时间比较（`:375`）。
- `api/_lib/utils.js:931-935` `withAdminAuth` 中 cookie 鉴权通道的状态变更请求强制校验，失败回 `sendError(res, 403, 'CSRF_TOKEN_INVALID', 'Missing or invalid CSRF token')`（`:933`）。
- `api/_lib/utils.js:937` `if (cookieToken) issueCsrfToken(req, res);` —— 签发可读 cookie 供客户端回显。

设计说明（代码自述，`utils.js:330-336` 与 `:928-930`）：当前 `withAdminAuth` 下的路由全是 GET-only，故该检查对现状为空操作；作用是让将来新增的 cookie 鉴权写路由默认 fail-closed。

**本轮已核实该前提**（不只复述代码注释）：`withAdminAuth` 全仓只有 3 个使用点（定义在 `utils.js:903`），逐个确认方法守卫：

- `api/v1/dashboard/stats.js:35` 导出，handler `:14-16` `if (req.method !== 'GET') return sendError(res, 405, ...)`
- `api/v1/dashboard/events.js:36` 导出，handler `:12-14` 同样的 GET-only 守卫
- `api/v1/contact/[id]/receipt.js:26` 导出，handler `:6` `if (req.method !== 'GET') return sendError(res, 405, ...)`

三条全部 GET-only，P2-1 的判定成立。

### 3.4 [P2] 限速键取自未校验、客户端可控的代理头

**判定：已修复（本轮之前）。**

原报告指 `TRUST_PROXY` 被 `!!process.env.VERCEL` 强制打开，取值无 `net.isIP()` 校验，`x-forwarded-for` 取**第一跳**（客户端可伪造）。

当前 `api/_middleware/rateLimit.js`：

- `:110` `const TRUST_PROXY = process.env.TRUST_PROXY === 'true' || !!process.env.VERCEL;` —— **该行未改**，在 Vercel 上仍强制信任代理头。
- `:123` `if (net.isIP(bare) === 0) return null;` —— 新增 IP 合法性校验，非法值丢弃。
- `:128-129` 默认仅取 `req.socket.remoteAddress`；`!TRUST_PROXY` 时直接返回对端地址。
- `:131-132` `x-real-ip` 优先，注释写明「Vercel 边缘会覆写 x-real-ip（客户端伪造的会被平台剥离）」。
- `:135-138` `x-forwarded-for` 取**最后一跳**（`[P2-2 FIX]` 注释：最靠近服务器的一跳由受信代理写入）。

缓解链条完整：校验 + 优先级 + 最后一跳。**残余**：`:110` 的 `!!process.env.VERCEL` 使 `TRUST_PROXY` 的 opt-in 语义在 Vercel 上失效 —— 依赖「Vercel 必然覆写 `x-real-ip`」这一平台行为，本轮无法在本机实测（无 Vercel 运行时）。

### 3.5 [P2] `lib/public/stats.js` 对上游错误响应也下发 public CDN 缓存头

**判定：已修复（本轮之前）。**

原报告指 `Cache-Control: public, max-age=60, stale-while-revalidate=300` 无条件设置，上游 500/502/503 的错误体会被边缘缓存最多 5 分钟。

当前 `lib/public/stats.js:29-38`：

```js
    /* [P2-3 FIX] 只在上游成功时才允许边缘缓存：原实现无条件设置
       public, max-age=60, stale-while-revalidate=300 → 上游 500/502/503 的
       JSON 错误体会被 CDN 缓存最多 5 分钟并分发给所有访客。 */
    if (response.ok) {
      // 聚合指标允许短暂 CDN 缓存（60s），降低源站压力
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    } else {
      res.setHeader('Cache-Control', 'no-store');
      return sendUpstreamError(res, response, data, 'PUBLIC_STATS_FAILED', 'Statistics unavailable');
    }
```

原报告同时指出该处 `await response.json()` 缺 `.catch(() => null)`（与所有兄弟 handler 不一致）—— 当前 `:28` 为 `const data = await response.json().catch(() => null);`，已一致。

### 3.6 [P2] 网关 contact 校验比后端模型宽松，`use_case` 完全不校验

**判定：已修复（本轮之前）。**

原报告指网关用 200/320/200/5000 且不校验 `use_case`，后端模型是 100/255/100/50。

当前 `api/v1/contact.js:30-46` 已把限额抽成带 JSDoc 类型的常量表，并把 `use_case` 纳入：

```js
  /* [AUDIT FIX 2026-09-18 R3] 原只验存在性：1MB 内任意长度字符串/对象原样
     转发后端入库（存储型垃圾填充）。补类型+长度上限。
     [P2-4 FIX] 上限对齐后端模型（backend/app/controllers/contact.py:29-32）：
     name<=100、email<=255、company<=100、use_case<=50、message<=5000。
     此前网关用更宽松的 200/320/200/5000 且完全不校验 use_case → 超限值
     穿透网关、由后端抛裸 FastAPI 422（前端不解析）。website 是蜜罐字段，
     后端未设上限，网关保留 500 的额外收紧。 */
  /** @type {[string, number][]} */
  const FIELD_LIMITS = [
    ['name', 100],
    ['email', 255],
    ['company', 100],
    ['use_case', 50],
    ['message', 5000],
    ['website', 500],
  ];
  for (const [field, max] of FIELD_LIMITS) {
```

逐项行号：`name` `:39`、`email` `:40`、`company` `:41`、`use_case` `:42`、`message` `:43`、蜜罐字段 `website` `:44`；校验循环 `:46-49`；`use_case` 转发在 `:61`。

注：`/** @type {[string, number][]} */` 这一行是 `checkJs: true` 能对该表产生实际类型约束的原因（见 §3.15.1）。

### 3.7 [P2] 全 API 存在四套互不兼容的错误信封，无一匹配 OpenAPI 的 `ApiError`

**判定：已修复（线上路径）；残余 1 处死代码已在本轮标注。**

#### 3.7.1 统一信封

- `api/_lib/utils.js:262-267` 注释确立唯一出口：`sendError 是网关自身的唯一错误出口；后端透传的错误（FastAPI 的 {detail: ...}、限流器的 {error, retryAfter, ...}）统一经 normalizeErrorBody 归一化后再返回`。
- `api/_lib/utils.js:268-272` `sendError(res, status, code, message, details)` 产出 `{ code, message, details? }`。
- `api/_lib/utils.js:321-326` `sendUpstreamError()` 保持上游状态码、归一化响应体。
- `api/_middleware/rateLimit.js:221` 改用 `sendError(res, 429, 'RATE_LIMITED', 'Rate limit exceeded. Try again later.', {...})`。
- `api/_lib/utils.js:926` `withAdminAuth` 无凭证时改用 `sendError(res, 401, 'UNAUTHORIZED', 'Not authenticated')`（原为 `{error:{code:'UNAUTHORIZED'}}`）。
- `openapi.yaml:974-996` `ApiError` 声明为 `{code, message, details?}`，`required` 在 `:981-983`，`properties` 在 `:984-996`。

#### 3.7.2 残余：`createProxyHandler` 的第四套信封（本轮处理）

原报告修复后仍剩一处不符。**原位置 `api/_lib/proxy.js:152`；本轮插入 DEPRECATED 横幅后最终位于 `:169`**：

```js
      res.status(500).json({ error: 'Internal proxy error' });
```

本轮全仓取证（`grep createProxyHandler`，范围为整个仓库根）：

- `apps/api/api/_lib/proxy.js` 的定义（最终 `:135`）、内部日志（最终 `:168`）与 `module.exports` 导出（最终 `:174`）。
- `AUDIT_2026-12-07/findings/15-apps-api-gateway.md:288`（原报告自身）。
- `FIDES_AUDIT_STATE.md:24` 与 `:56`（历史审计记录）。
- `.audit-backup-20261207/` 下的同名副本。

**无任何导入方。** 12 个路由模块（`api/v1/rules.js`、`api/v1/rules/[id].js`、`api/v1/contact.js`、`api/v1/contact/[id]/receipt.js`、`api/v1/auth/[action].js`、`api/v1/dashboard/stats.js`、`api/v1/dashboard/events.js`、`api/v1/risk/check.js`、`api/v1/risk/batch-check.js`、`api/v1/risk/address/[address].js`、`lib/public/stats.js`、`lib/public/risk-check.js`）全部只 `require` `proxyToBackend`。

结论：该信封**不可达**，线上不存在第四套信封。本轮按本机禁止删除的约束补上 DEPRECATED 横幅（见 §4.1）。

### 3.8 [P2] `risk-sync.js` 仍用 `NODE_ENV` 嗅探鉴权，并保留修复前的 CORS 白名单

**判定：已修复（本轮之前）。**

原报告指 `risk-sync.js` 有自己的 `ALLOWED_ORIGINS`（缺备用生产域 `repo-opal-mu.vercel.app`）、自己的 `checkOrigin`（精确匹配，不接受 `startsWith`）、自己的 `checkApiKey`（按 `NODE_ENV === 'development'` 切换）。

当前 `api/risk-sync.js:21`：

```js
const { checkOrigin, checkApiKey, SCOPE, sendError } = require('./_lib/utils');
```

本地重复实现已删除（`:14-20` 注释说明「此前本地重复实现 checkOrigin/checkApiKey，导致备用生产域被 CORS 拒绝……并用 NODE_ENV 嗅探切换鉴权」）。

`grep ALLOWED_ORIGINS api/risk-sync.js` → **0 命中**；`grep NODE_ENV api/risk-sync.js` → 仅 `:15` 与 `:20` 两处注释，无代码引用。

鉴权开关统一到 `api/_lib/utils.js:27` `const AUTH_REQUIRED = process.env.AUTH_REQUIRED !== 'false';`。

回归覆盖：`test/public.test.js` 用例 16「backup production origin is explicit without opening preview or lookalike origins」实测通过。

### 3.9 [P2] 1 MB body 上限只守网关手动解析路径，运行时已解析 body 时被跳过

**判定：已修复（本轮之前）。**

原报告指 `parseBody` 是 `MAX_BODY_SIZE` 的唯一执行点，且仅在 `req.body === undefined` 时调用；在 Vercel Node 运行时上 body 已被预先解析，条件为假，上限形同虚设。原报告标注 confidence: suspicious（`@vercel/node` 行为未能验证）。

当前实现把判定**前置**，不再依赖运行时是否已解析：

- `api/_lib/utils.js:379` `const MAX_BODY_SIZE = 1024 * 1024; // 1 MB`（提到模块级）。
- `api/_lib/utils.js:388-402` `isBodyTooLarge(req)`：先查 `content-length`（`:392`），再按已解析 body 的序列化长度兜底（`:397`），无法序列化时不据此判定。
- `api/_lib/utils.js:865-867` 在 `withMiddleware` 中**先于** body 解析执行：

```js
    if (STATE_CHANGING_METHODS.has(req.method) && isBodyTooLarge(req)) {
      return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    }
```

- `api/_lib/utils.js:974-986` `parseBody` 内部另加 `Content-Length` 预检，超限直接 `reject`（`error.statusCode = 413`），不先读进内存。
- `api/_lib/utils.js:877-884` `parseBody` 的 reject 移入 `try`，避免未捕获 rejection 导致客户端拿不到 413。

**原报告的 suspicious 已消解**：修复不再依赖 `@vercel/node` 是否预解析 body —— 两条路径（已解析 / 未解析）都被覆盖。但 `@vercel/node` v3 的实际解析行为本身**仍未在本机实测**（无 Vercel 运行时），见 §7。

### 3.10 [P3] H-08「rules 写锁 + 所有权令牌」守护的是没有任何路由使用的存储

**判定：已修复（标注 DEPRECATED；删除被本机策略禁止）。**

原报告指 `getRules` / `addRule` / `updateRule` / `deleteRule` / `initDefaultRules` 导出但零外部引用，`api/v1/rules.js` 与 `api/v1/rules/[id].js` 全部代理到后端 PostgreSQL；且 `generateRuleId()` 产出 `rule_<uuid>`，与线上整数 id 模型不同。

当前 `api/_lib/utils.js:660-676` 已加显式 DEPRECATED 横幅：

```js
// DEPRECATED — 下面这一整块 KV 规则存储（memoryRulesStore / _loadRules /
// _persistRules / _withRulesLock / getRules / addRule / updateRule / deleteRule /
// initDefaultRules / generateRuleId）不在任何请求路径上。
// ...
// 正确做法是删除本块（连同 RULES_* 常量与导出），或者把 rules 路由改接过来。
// 本机的删除命令被策略拒绝，因此按要求标注 DEPRECATED。
// 注意：新增路由时【不要】调用这里的 getRules/addRule/updateRule/deleteRule ——
// 那会引入第二套与线上不一致的规则存储。
```

死代码本体仍在：`generateRuleId` 在 `:693`，6 个导出项在 `module.exports` 的 `:1044-1049`。**残余**：删除需用户授权或换环境执行。

### 3.11 [P3] `dashboard/events.js` 转发后端忽略的查询参数，记录在案的修复是空操作

**判定：已修复（本轮之前）。**

原报告指转发块被后端丢弃（`backend/app/controllers/dashboard.py` 硬编码 `limit(20)`），且无参数白名单。

当前 `api/v1/dashboard/events.js:17-18`：

```js
    /* [P3-1 FIX] 删除查询参数转发：后端 /api/v1/dashboard/events 硬编码 limit(20)
```

`grep req.query api/v1/dashboard/events.js` → **0 命中**，转发块已删。错误路径改用 `sendUpstreamError`（`:28`）。

### 3.12 [P3] SDK 的 `chain` 参数被静默丢弃，`getAddressRisk()` 请求主网却拿到 Sepolia 数据

**判定：已修复（本轮之前）。**

原报告指该路由只读 `chainId`（默认 `11155111` = Sepolia），而 SDK 发 `?chain=<name>`，导致静默的跨链错配。

当前 `api/v1/risk/address/[address].js`：

- `:16` `const { address, chain, chainId } = req.query || {};`
- `:25-29` `[P3-2 FIX]` 注释说明「此前只读 chainId，忽略 SDK 发送的链名 ?chain=ethereum」。
- `:30` `const resolved = resolveChain({ chain, chainId });`

统一解析器 `api/_lib/utils.js:219-258` `resolveChain()`：

- 先归一化（空串视为未提供），再校验。
- `:236` `if (chainIdRaw !== '') {` —— 空串不校验。
- `:244` 两者同时出现且指向不同链时返回 `{ error: 'CHAIN_MISMATCH', message: 'chain and chainId refer to different chains' }`。
- 未知链名回 `UNSUPPORTED_CHAIN`，非法 chainId 回 `INVALID_CHAIN_ID`。

回归覆盖：`test/public.test.js` 用例 11 / 12 / 13 实测通过（「batch risk uses backend and preserves Sepolia chain」「single address maps chain and never falls back to Ethereum mainnet」「unsupported chain is rejected before backend call」）。

**残余**：原报告还提到 `amount` 参数被同样丢弃。`openapi.yaml:1193-1195` 现声明 `amount` 为「Reserved. Forwarded to the backend but not used by the risk engine.」—— 规格已把「未使用」写成契约，不再是隐性丢弃。

### 3.13 [P3] 空串 `chainId` 在一条路由被拒、在另一条被默认

**判定：已修复（本轮之前）。**

原报告指 `api/v1/risk/check.js` 先校验后默认，`?chainId=` 是 400；而 `lib/public/risk-check.js` 视为「用默认值」。

当前两条路由都改走 `resolveChain()`，归一化在 `utils.js:224-236` 内统一完成：

- `api/v1/risk/check.js:26-33` `[P3-2 / P3-3 FIX]` 注释：「① 先归一化（空串 chainId 视为未提供）再校验——此前空串在此路由是 400」；`resolveChain` 调用在 `:33`。
- `lib/public/risk-check.js:40-43` 同样注释：「先归一化（空串 chainId 视为未提供 → 默认 Sepolia）再校验」；`resolveChain` 调用在 `:43`。

`grep effectiveChainId` 在两个文件中均 **0 命中** —— 局部默认逻辑已移除，只剩 `utils.js:247-252` 一处。

### 3.14 [P3] `ALLOWED_ORIGINS` 在生产白名单里带 `http://localhost` 来源

**判定：已修复（本轮之前）。**

当前 `api/_lib/utils.js:58-63`：

```js
  // 环境（或显式 ALLOW_LOCAL_ORIGINS=true）时放行。 */
  const LOCAL_DEV_ORIGINS = ['http://localhost:3000', 'http://localhost:5173'];
  const ALLOW_LOCAL_ORIGINS =
    process.env.ALLOW_LOCAL_ORIGINS === 'true' || process.env.NODE_ENV === 'development';
  if (ALLOW_LOCAL_ORIGINS) {
    ALLOWED_ORIGINS.push(...LOCAL_DEV_ORIGINS);
```

localhost 条目改为按环境条件 push，不再无条件存在于生产白名单。

### 3.15 [P3] `apps/api` 的 build / typecheck 是空转，且规格的 `id` 类型与路由矛盾

**判定：已修复（本轮之前）；本轮补强 1 项。**

#### 3.15.1 `checkJs`

原报告指 `tsconfig.json` 的 `checkJs: false` 让全部 JS 被排除在类型检查外，`npm run build` / `npm run typecheck` / CI 的 `turbo run typecheck` 都是空转。

当前 `tsconfig.json:23` `"checkJs": true`，`:7-14` 有详细注释说明为何保持 `strict: false` / `noImplicitAny: false`（这些 JS 无类型标注，开 strict 会产生 200+ 条无信息量噪音）。

**本轮实测证明它真的生效**（不是又一个空转）：

- `tsc --noEmit --listFiles` 的 project 文件数：改动前 **19**，改动后 **23**（见 §4.2）。
- `@types/node@20.19.43` 已从工作区根 pnpm store 解析（`node_modules/.pnpm/@types+node@20.19.43/...`）。
- 变异验证双向命中（见 §6）。
- `api/v1/contact.js:37` 的 `/** @type {[string, number][]} */` 说明仓库已在利用 JSDoc 类型标注配合 `checkJs`。

#### 3.15.2 规格 `id` 类型

当前 `openapi.yaml:863-875` `RuleIdPath` 已改为整数：

```yaml
    RuleIdPath:
      name: id
      in: path
      required: true
      schema:
        # [Audit 2026-12-07 #15 P3] 路由要求正整数 id
        # (api/v1/rules/[id].js:28 — /^\d+$/ 且 > 0)，
        # 规格此前声明为 string → 客户端会按 UUID 之类的字符串发送，
        # 然后被路由以 400 拒绝。
        type: integer
        format: int64
        minimum: 1
```

#### 3.15.3 本轮补强：`test/` 纳入 typecheck

原报告的措辞是「all 20 route/lib files」，修复覆盖了全部路由与库文件。但 `tsconfig.json` 的 `include` 是 `["api/**/*", "lib/**/*", "middleware/**/*"]`，**不含 `test/`** —— 4 个测试文件仍在类型检查范围外。

本轮先做只读探测：把 23 个 `.js`（19 源 + 4 测试）全部用命令行喂给 `tsc --noEmit --checkJs`，结果 `TSC_WITH_TESTS_EXIT=0`（零错误）。据此把 `test/**/*` 加入 `include`（见 §4.2）。

注：`middleware/**/*` 匹配的目录在仓库中不存在 —— TypeScript 容忍不存在的 include 模式（只要至少有一个模式命中），实测无报错。

## 4. 本轮改动（2 个文件）

### 4.1 `apps/api/api/_lib/proxy.js` —— `createProxyHandler` 的 DEPRECATED 横幅

性质：**纯注释，无运行时行为变更**。

- 改动前：7,043 B / hash `9933f371be94`
- 改动后（最终）：8,435 B / 179 行 / hash `06f343b1`（横幅初版为 8,137 B / `d7325151cce7`，审阅复核后补正了「11 个路由模块」的表述，见下）
- 快照 hash `2708b4ffceeb`（与当前不同，属本轮之前的历史差异）

在 `createProxyHandler` 的 JSDoc 上方插入横幅，说明：

- 全仓零导入方（2026-12-10 全仓 grep 确认，唯一出现处是本文件的定义、内部日志与 `module.exports` 导出）。
- 其 `:169`（原 `:152`）的 `{ error: 'Internal proxy error' }` 是网关唯一一处不符合统一信封的错误响应，但因不可达，线上不存在第四套信封。
- 正确做法是删除本函数（连同 `module.exports` 里的 `createProxyHandler` 导出）；本机删除命令被策略拒绝，故标注 DEPRECATED。
- 明确警告：新增路由时不要调用 `createProxyHandler`，应改用 `proxyToBackend` + `sendUpstreamError` —— 现有 12 个模块都是这个写法（`api/v1/` 下 10 个 + `lib/public/` 下 2 个）。**注**：横幅初版写的是「`api/v1/` 下全部 11 个路由模块」，经审阅复核发现 `api/v1/public/[action].js` 是不碰 proxy 的分发器（只 `require` `_lib/utils` 的 `sendError` 与两个 `lib/public` handler），不在此列，已在最终版更正。

### 4.2 `apps/api/tsconfig.json` —— `include` 增加 `test/**/*`

性质：**只加固开发/CI 闸门**。`tsc` 是 `noEmit: true`，不产出任何文件，不改变任何运行时行为。

- 改动前：1,189 B / hash `86aa98cc1199`
- 改动后：1,583 B / hash `9ed664027092`
- 快照 hash `445d2a8b0393`

```jsonc
  // [Audit 2026-12-07 #15 P3 补强] 此前 include 不含 test/ —— 4 个测试文件
  // （remediation / public / proxy-retry / contact-receipt）不在类型检查范围内。
  // 2026-12-10 实测：把 test/**/* 纳入后 tsc 零错误通过（23 个 JS 文件全部受检）。
  // tsc 是 noEmit，本项只加固开发/CI 闸门，不改变任何运行时行为。
  "include": ["api/**/*", "lib/**/*", "middleware/**/*", "test/**/*"],
```

## 5. 验证（全部实测）

驱动脚本：`.verify/scratch/run-api-verify.cjs`（`spawnSync(NODE, [NPM, 'run', <script>], { cwd: apps/api })`，用 `cwd` 而非 PowerShell `Set-Location`）。

### 5.1 基线（改动前）

```
TYPECHECK  tsc --noEmit                 EXIT=0
TEST       node --test test/*.test.js   EXIT=0   16 tests / 16 pass / 0 fail / 835.9 ms
```

### 5.2 改动后

```
BUILD      tsc                          EXIT=0
TYPECHECK  tsc --noEmit                 EXIT=0
TEST       node --test test/*.test.js   EXIT=0   16 tests / 16 pass / 0 fail / 804.1 ms
LINT       eslint . --ext .ts,.js       EXIT=0   0 errors / 1 warning
```

上表是横幅最终修正后的复验结果（`run-api-final.cjs` 一次跑完 4 个闸门）。`npm run build` 是本轮补跑的 —— 此前只跑了 typecheck / test / lint。

16 个用例清单（4 个测试文件）：

1. contact receipt route loads and rejects unauthenticated reads
2. legacy SDK and monitor routes are rewritten before the general API dispatcher
3. proxy retries an explicitly enabled GET after a network failure
4. proxy preserves the default no-retry behavior
5. proxy never retries a write even when retries are configured
6. proxy does not retry a successful or backend HTTP error response
7. public dispatcher preserves the statistics URL and response
8. public dispatcher preserves strict risk-check validation
9. public dispatcher does not expose implementation helpers or other actions
10. serverless function count stays within the Hobby deployment budget
11. batch risk uses backend and preserves Sepolia chain
12. single address maps chain and never falls back to Ethereum mainnet
13. unsupported chain is rejected before backend call
14. legacy non-executable rules are rejected without a backend write
15. executable rules use the PostgreSQL backend and HMAC
16. backup production origin is explicit without opening preview or lookalike origins

用例 2 直接钉住 §3.2 的 rewrite 顺序；用例 16 直接钉住 §3.8 的备用生产域；用例 11/12/13 钉住 §3.12 / §3.13 的链解析。

### 5.3 `tsc` 覆盖范围（`--listFiles`）

```
改动前  PROJECT_FILES=19   NODE_MODULES_FILES=185   HAS_TYPES_NODE=yes
改动后  PROJECT_FILES=23   NODE_MODULES_FILES=185   HAS_TYPES_NODE=yes
```

`@types/node` 解析自 `node_modules/.pnpm/@types+node@20.19.43/node_modules/@types/node/`。

### 5.4 原报告「Not covered」项的消解

原报告因 `node_modules` 缺失而未能验证的两项，本轮已实测：

- **ESLint `--ext` 标志**：`npm run lint`（`eslint . --ext .ts,.js`）`EXIT=0`，标志被接受。**但实测环境是 ESLint 9.39.5**（workspace 根 `node_modules/eslint/package.json`，pnpm store 为 `eslint@9.39.5_jiti@2.7.0`），**不是原报告假设的 ESLint 10** —— 故原报告「could not be validated against the installed ESLint 10」**并未消解**，只是从「完全未验证」变成「9.39.5 下已验证，10 下仍未验证」。另注：`apps/api/package.json` 声明 `@eslint/js ^10.0.1`（实装 10.0.1）、`globals ^17.3.0`（实装 17.9.0）、`typescript-eslint ^8.65.0`（实装 8.65.0），其中 `@eslint/js` 的主版本与实装的 `eslint 9.39.5` 错配；当前 lint 通过，但该组合的长期稳定性未验证。
- **`@vercel/node` body 解析行为**：仍未实测（无 Vercel 运行时），但 §3.9 的修复已不再依赖该行为 —— 两条路径都被 `isBodyTooLarge` 覆盖。

## 6. 变异验证

目的：证明 `checkJs: true` 不是又一个空转 —— `tsc` 必须真的能捕获类型错误。

### 6.1 施加变异

文件：`apps/api/lib/public/stats.js`（线上路径，非死代码）。

```js
-    return res.status(response.status).json(data);
+    return res.status(response.statusXyz).json(data);
```

`response` 由 `proxyToBackend()` 返回，类型为 `Response`；`statusXyz` 不存在。

### 6.2 变异后实测

```
TYPECHECK_EXIT=2
lib/public/stats.js(39,32): error TS2551: Property 'statusXyz' does not exist on type 'Response'. Did you mean 'status'?

TEST_EXIT=1   16 tests / 15 pass / 1 fail
  TestContext.<anonymous> (apps/api/test/public.test.js:45:10)
  Expected values to be strictly equal:  undefined !== 200
```

**双向命中**：`tsc` 与运行时测试同时捕获。这是本轮最强的证据 —— 若 `checkJs` 仍是空转，`tsc` 会返回 0。

### 6.3 还原与哈希核验

逐字节还原后重算哈希：

```
apps/api/lib/public/stats.js   size 2203   cur 7c9e808f9273
```

与变异前记录的 `7c9e808f9273` **完全一致**。

### 6.4 第二轮变异：证明 `include` 让测试文件**被检查**（不只是被列出）

第一轮变异（§6.1）打在源文件 `lib/public/stats.js` 上。第二轮打在**测试文件**上，专门验证本轮新增的 `include: test/**/*` 真的生效 —— 因为 `--listFiles` 从 19 变 23 只证明文件被**列出**，不证明被**检查**。

施加变异（`apps/api/test/public.test.js`）：

```js
-  const api = path.join(__dirname, '..', 'api');
+  const api = path.join(__dirname, '..', 'api').toUpperCaseXyz();
```

`path.join()` 返回 `string`，`toUpperCaseXyz` 不存在。

变异后实测：

```
TYPECHECK_EXIT=2
test/public.test.js(70,49): error TS2551: Property 'toUpperCaseXyz' does not exist on type 'string'. Did you mean 'toUpperCase'?
```

还原后重算哈希：`17b5cb5635d3` / 3,074 B —— 与变异前**完全一致**（该文件同时也是 12 个未变文件之一，快照 hash 同为 `17b5cb5635d3`）。

## 7. 残余与未验证

### 7.1 残余（本轮未修，需用户决策或换环境）

1. **`api/_lib/proxy.js:135-172` `createProxyHandler` 死代码** —— 已标注 DEPRECATED（横幅 `:114-134`），删除被本机安全策略禁止。
2. **`api/_lib/utils.js:660-1049` KV 规则存储死代码** —— 已标注 DEPRECATED，删除被本机安全策略禁止。
3. **`api/_middleware/rateLimit.js:110` `!!process.env.VERCEL` 强制信任代理头** —— 使 `TRUST_PROXY` 的 opt-in 语义在 Vercel 上失效。缓解链条（`net.isIP()` 校验 + `x-real-ip` 优先 + `x-forwarded-for` 最后一跳）完整，但依赖「Vercel 必然覆写 `x-real-ip`」这一平台行为，本机无法实测。
4. **`api/_lib/utils.js:371` `verifyCsrfToken(req, res)` 的 `res` 未使用** —— `npm run lint` 报 1 条 warning（`no-unused-vars`，`utils.js:371:31`），0 error，lint 仍 EXIT=0。该参数与 `issueCsrfToken(req, res)` 保持签名对称，且为将来轮换令牌留位；本轮**刻意不改**，以保持 diff 最小。若要消除，按仓库自身 ESLint 配置（允许 `/^_/u`）改名为 `_res` 即可，零行为变更。
5. **`backend/app/schemas.py:87` 的 description 仍写小写** —— 与 `models.py:35-41` 的实际大写取值不符。属 backend 单元，本轮不动。
6. **`apps/api/api/package.json` 是未被 workspace 收录的重复清单（本轮新发现，未修）** —— 该文件 `name` 为 `fidesorigin-risk-sync`，声明 `scripts: { dev: vercel dev, deploy: vercel --prod }` 与 `deps: { @vercel/kv ^3.0.0, @vercel/node ^3.0.0, ioredis ^5.4.0 }`、`devDeps: { typescript ^5.0.0, vercel ^33.0.0 }`。`pnpm-workspace.yaml` 的 `packages` 只有 `apps/*` 与 `packages/*`（单层 glob），**不匹配 `apps/api/api`**，故 pnpm 从不安装它；其依赖已在父级 `apps/api/package.json`（`@fidesorigin/api`）重复声明。风险：若部署根目录被误指向 `apps/api/api`，会装出另一套依赖集且缺失父级的 `build` / `typecheck` / `test` / `lint` 脚本。该文件在快照中未变（属本轮之前的历史状态），本轮不动。

### 7.2 未验证（本机能力边界）

1. **`@vercel/node` v3 的 body 预解析行为** —— 无 Vercel 运行时，未实测。§3.9 的修复已不依赖它。
2. **Vercel 边缘是否必然覆写 `x-real-ip`** —— 同上。
3. **`openapi.yaml:28-30` 的 `servers: - url: https://fidesorigin.com/api`** —— 实际部署域名未确认（待用户确认）。
4. **生产环境变量实际取值** —— `BACKEND_API_URL` / `BACKEND_API_KEY` / `HMAC_SECRET` / `JWT_SECRET_KEY` / `AUTH_REQUIRED` / `TRUST_PROXY` / `REDIS_URL` / `KV_REST_API_URL` 均不可观测。
5. **浏览器实测 CORS / cookie 行为、Redis / Vercel KV 可用性** —— 未执行。
6. **部署 / 上线后验证** —— 本轮只跑了 build / typecheck / test / lint 四个本地闸门，全部 EXIT=0。

## 8. 需用户知悉

1. **`tsconfig.json` 的 `include` 新增 `test/**/*`** —— 4 个测试文件现在进入 `npm run typecheck` / `npm run build` / CI `turbo run typecheck` 的检查范围。本轮实测零错误，但**将来新增的测试文件若含类型错误会打断 CI**。这是加固闸门的预期效果；若不接受，删掉 `include` 里的 `"test/**/*"` 一项即可完全还原（改动仅 1 行 + 4 行注释）。

   **CI 链路已核实**：`pnpm-workspace.yaml` 的 `packages` 含 `apps/*` → `apps/api`（`@fidesorigin/api`）是 workspace 成员；根 `turbo.json` 定义 `typecheck`（`dependsOn: ["^build"]`），`apps/api/turbo.json` 以 `"extends": ["//"]` 继承它（只覆写 `build.outputs`）；`.github/workflows/ci.yml:39` 在 `lint-and-typecheck` job 里跑 `pnpm turbo run typecheck` → 命中 `apps/api` 的 `"typecheck": "tsc --noEmit"`。故 `test/**/*` 确实进入 CI。第二轮变异（§6.4）已证明测试文件真的被类型检查。
2. **`createProxyHandler` 与 KV 规则存储仍留在源码里** —— 本机禁止删除命令，两处均已加 DEPRECATED 横幅并写明「新增路由时不要调用」。
3. **`npm run lint` 现有 1 条 warning**（`utils.js:371:31` `no-unused-vars`）—— 0 error，不影响 CI。

## 9. 需用户决策

1. **两处死代码是否删除**（`proxy.js:118-161` `createProxyHandler`；`utils.js:659-1050` KV 规则存储）—— 本机禁止删除，需授权或换环境。
2. **`rateLimit.js:110` 是否去掉 `|| !!process.env.VERCEL`** —— 去掉后 Vercel 部署将只认 `req.socket.remoteAddress`（在 Vercel 上是边缘 IP，会把所有用户并入同一桶），需先确认平台的 `x-real-ip` 语义。
3. **`verifyCsrfToken` 的未使用 `res` 参数** —— 改名 `_res` 消除唯一 lint warning（零行为变更）/ 保持现状 / 删除参数（会改变导出签名）。
4. **`openapi.yaml` 的 `servers` 域名** —— 需确认 `apps/api` 的实际部署域名，以核实 `https://fidesorigin.com/api` 是否正确。

## 10. 复现命令

```powershell
$root='C:\Users\wesleyyang\Documents\MiniMax\FidesOrigin'
$node="$root\.tools\node-v22.23.5-win-x64\node.exe"

# build + typecheck + test + lint（一次跑完，最终复验用）
& $node "$root\.verify\scratch\run-api-final.cjs"

# typecheck + test（一次跑完）
& $node "$root\.verify\scratch\run-api-verify.cjs"

# tsc 实际受检文件清单
& $node "$root\.verify\scratch\run-api-listfiles.cjs"

# lint
& $node "$root\.verify\scratch\run-api-lint.cjs"

# 探测：把 23 个 .js 全部喂给 tsc（只读，不改 tsconfig）
& $node "$root\.verify\scratch\probe-f15-test-typecheck.cjs"

# 15 条修复的当前行号证据
& $node "$root\.verify\scratch\probe-f15-evidence.cjs"
```

预期：`TYPECHECK_EXIT=0` / `TEST_EXIT=0` / `PROJECT_FILES=23` / `LINT_EXIT=0`。

## 11. 全局计数更新

- P2/P3 总量 319 条；本单元 13 条 P2/P3 已全部逐条核实。
- 累计逐条核实：243 → **256**。
- 剩余：76 → **63**。
- 剩余单元：16(17) / 17(16) / 18(14) / 23(16)，合计 63。
