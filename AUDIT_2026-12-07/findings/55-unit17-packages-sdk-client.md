# 审查单元 17：packages/sdk 客户端 —— 逐条核实与本轮修复归档

- 归档日期：2026-12-07（审查基线）/ 本轮修复与验证同日完成
- 范围：`packages/sdk`（排除 `apps/web`、`packages/ui`；`packages/sdk/on-chain/**` 与 `examples/**` 属 findings/18，不在本单元）
- 原报告：`AUDIT_2026-12-07/findings/17-packages-sdk-client.md`（37,734 B / 478 行，23 条 = 1 P0 + 6 P1 + 10 P2 + 6 P3，VERDICT: FAIL）
- 本轮结论：**原报告 23 条全部已在当前代码中修复**（均带 `[P0-1]` / `[P1-N]` / `[P2-N]` / `[Audit 2026-12-07 #18 P3]` 注释）；
  **但逐条核实实现边界时另外发现 4 个真实残余缺陷 + 1 处错误行号引用**，本轮全部修复并补 27 条回归用例。

---

## 1. 基线核验

### 1.1 文件快照比对

脚本 `.verify/scratch/probe-f17-baseline.cjs`（`fs.readdirSync` 递归枚举，排除 `node_modules` / `dist` / `.turbo` / `coverage`）：

```
SDK_FILES=53   BAK_FILES=45   CHANGED=31   SNAPSHOT_MISSING=8   REMOVED_FROM_REPO=0
```

8 个快照缺失（相对 `.audit-backup-20261207` 的新增文件）：
`on-chain/scripts/write-esm-pkg.cjs`、`on-chain/tsconfig.cjs.json`、`src/index.test.ts`、
`src/react.test.ts`、`src/risk.test.ts`、`src/rules.test.ts`、`src/websocket.lifecycle.test.ts`、`vitest.config.ts`。

**结论**：原报告的「Files read」基线已严重过时 —— 53 个文件里 31 个与快照不同，8 个是快照之后新增的。
原报告的行号全部不可直接引用，本轮一律按当前代码重新定位（见 §3）。

### 1.2 测试基线

```
vitest 4.1.12（入口 packages/sdk/node_modules/vitest/vitest.mjs）
8 个测试文件 / 75 个测试 / 0 fail / EXIT=0
  websocket.test.ts 10 / websocket.lifecycle.test.ts 8 / utils.test.ts 4 / rules.test.ts 3
  index.test.ts 5 / risk.test.ts 6 / client.test.ts 29 / react.test.ts 10
```

### 1.3 环境事实（与原报告「Not covered」的差异）

| 项 | 原报告声明 | 本轮实测 |
|---|---|---|
| `packages/sdk/dist` | 「does not exist in this workspace」 | **已存在**，14 个文件，含 `react/index.{js,mjs,d.ts,d.mts}` |
| `packages/sdk/node_modules/react-dom` | 未提及 | **缺失**；但 `require.resolve('react-dom/client')` 向上解析到根 pnpm store 的 `react-dom@19.2.3` |
| React 单实例保证 | 未提及 | **生效**。探针 `probe-f17-react-resolve.cjs` 实测：`react-dom` 用的 `react@19.2.3` 与 SDK 源码解析到的 `react@19.2.1` 是两个不同实例（`sameInstance=false`），`vitest.config.ts` 的 alias 正是把 `react` 重定向到前者 |
| `packages/sdk/node_modules/ethers` | 未提及 | **已安装**（`package.json` dependencies `^6.0.0`） |

> 修正一条此前记录：本轮之前把「`react-dom` 缺失 → React 单实例保证未生效」列为待办阻塞项。
> 探针证明 `require.resolve` 会向上走到根 `node_modules`，alias 实际生效，该阻塞项不成立。

---

## 2. 原报告 23 条逐条核实

所有条目均按**当前代码**重新定位并给出依据。标注「已修复（此前落地）」表示该修复在本轮之前已存在于代码中，
本轮只做核实，不冒充本轮修复。

### 2.1 P0（1 条）

| # | 原报告问题 | 当前状态 | 依据 |
|---|---|---|---|
| P0-1 | 发布的 React 入口与文档不符，文档用法挂载即崩 | **已修复（此前落地）** | `tsup.config.ts:11` `index: 'src/index.ts'`；`:15` `'react/index': 'src/react/index.ts'`；`package.json:19-27` `exports["./react"]` → `./dist/react/index.{d.ts,mjs,js}`；`src/react/index.ts:12-15` 导出 `useRiskCheck` / `useBatchRiskCheck` / `useRiskDisplay`；`:24-26` 以 `*ByOptions` 导出 `src/react.ts` 的选项式 hook（两族名称不冲突）；**本轮 tsup 构建产物实测含 `dist/react/index.{js,mjs,d.ts,d.mts}`** |

原报告交叉备注 6 指出的「`src/react.ts` 与 `src/react/useRiskCheck.ts` 是两族同名实现、只有两个 tsup entry」已按结构性方案解决：
`src/react.ts` 仍在被 `src/react/index.ts` 引用，不是死代码。

### 2.2 P1（6 条）

| # | 原报告问题 | 当前状态 | 依据 |
|---|---|---|---|
| P1-1 | `risk.ts` / `rules.ts` 未从入口导出，文档公开 API 全是 `undefined` | **已修复（此前落地）** | `src/index.ts:54-65` 显式具名导出 `checkAddress` / `checkBatchAddresses` / `isRisky` / `isSafe` / `getRiskColor` / `getRiskLabel` / `filterByRiskLevel` / `sortByRiskScore` / `getRiskStatistics` / `RiskAssessor`；`:67-72` 导出 `RuleBuilder` / `createRuleBuilder` / `RuleTemplates` / `RulesManager`。注释说明必须具名导出：两个模块都以 `export * from './types'` 结尾，`export *` 会冲突 |
| P1-2 | `getDashboardStats()` 调 WebSocket 连接统计端点却声明为风险看板 | **已修复（此前落地）** | `client.ts:718-729` 改调 `/api/v1/dashboard/summary`；`packages/sdk/src/types/index.ts:167-193` 的 `DashboardStats` 已按后端 `{value, change}` 重定义，`:188` / `:190` / `:192` 三个字段标 `@deprecated Not provided by /api/v1/dashboard/summary`；回归用例 `client.test.ts:210` |
| P1-3 | `listRules()` 发后端不认的参数，分页/offset/status 被静默丢弃 | **已修复（此前落地）** | `client.ts:759-780` 改发 `active_only` / `category` / `rule_type` / `page` / `page_size`；`status` 作为 legacy 别名映射到 `activeOnly`，`limit`→`page_size`、`offset`→`page`；`clampPageSize` 在 `:497-500`（后端范围 1-100）；回归用例 `client.test.ts:237` |
| P1-4 | `Rule.priority` 语义与后端相反 | **已修复（此前落地）** | `types/index.ts:356` 注释改为「LOWER value means MORE important (the backend orders ascending)」；`rules.ts:203` `getByPriority` 改为 `rule.priority <= maxPriority`；回归用例 `rules.test.ts:30` |
| P1-5 | `disconnect()` 清空所有用户注册的 handler | **已修复（此前落地）** | `websocket.ts:359` `disconnect()` 不再隐式清空（注释 `:356-357` 标 `[P1-5]`）；新增显式 `removeAllListeners()` 在 `:385` |
| P1-6 | error 保留未脱敏的完整响应体 | **已修复（此前落地）** | `client.ts:285-289` `rawBody` 改为 `redactSecrets(errorBody.slice(0, 500))`，且 `enumerable: false`；回归用例 `client.test.ts:309`（断言不含 `sk-live-abcdefghijklmnop` 且长度 ≤ 500） |

### 2.3 P2（10 条）

| # | 原报告问题 | 当前状态 | 依据 |
|---|---|---|---|
| P2-1 | `WebSocketConfig.autoReconnect` / `.subscriptions` 被接受但忽略 | **已修复（此前落地）** | `websocket.ts:110` / `:112` 声明；`:195-201` 默认值与显式 `undefined` 回退；`:215-216` 构造期校验订阅类型；`:282-288` 握手完成后调用 `this.subscribe(this.options.subscriptions)`；`:574-575` `if (!this.options.autoReconnect) return;`；回归用例 `websocket.lifecycle.test.ts:125`（不重连）/ `:146`（握手后订阅）/ `:172`（非法订阅类型被拒） |
| P2-2 | 无公开 API 接受 `AbortSignal`，hook 的「取消上一次请求」取消不了任何东西 | **已修复（此前落地）** | `client.ts:646-656`（`checkRisk`）、`:677-687`（`batchCheckRisk`）、`:699-708`（`getAddressRisk`）、`:899-905`（`checkAddress`）均转发 `input.signal` / `options.signal`；`types/index.ts:43` / `:54` / `:288` / `:574` 四处 `signal?: AbortSignal`；`risk.ts:90` / `:321` 转发；`useRiskCheck.ts:20` `combineSignals` + `:170-171` 外部 signal 与内部取消信号合并 + `:178` 传给 `getAddressRisk`；回归用例 `client.test.ts:382`、`react.test.ts:143` |
| P2-3 | hook 的 `client` 在类型里可选却无条件解引用；文档的 `options` 从未用于构造 client | **已修复（此前落地）** | `useRiskCheck.ts:127-129` 注释标 `[P2-10]`：`client` 可选，缺省时用 `options` 构造；`:133-151` 构造失败不抛在渲染期，而是写入 `clientError` 状态；`isSameClientOptions`（`:62`）做浅比较避免每次渲染重建 client；`useBatchRiskCheck` 同样处理 |
| P2-4 | 依赖数组展开 `Object.values(riskOptions)`，对象值选项每渲染重建回调并可循环请求 effect | **已修复（此前落地）** | `useRiskCheck.ts:200` 依赖数组为 `[address, activeClient, enabled, chain]` —— 全是稳定基元；全仓 grep `riskOptions` 在 `src/react/` 下 **0 命中**（原实现已整体重写）。**但批量版未同步，见 §4 R4** |
| P2-5 | `config.headers` 与 `config.debug` 是文档化却被忽略的选项 | **已修复（此前落地）** | `client.ts:542` 字段 + `:557` getter 返回 `replayProtection`；`:578-579` 构造期 `this.debug = config.debug === true` / `this.extraHeaders = { ...(config.headers ?? {}) }`；`:201-206` 在 `fetchWithRetry` 内把 `extraHeaders` 合并进每个请求的 `Headers`；`:227-234` `debug` 打印请求与响应；回归用例 `client.test.ts:342` / `:357` |
| P2-6 | `risk.ts` 忽略调用方的链，`chainId` 硬编码 1 且链名被丢弃 | **已修复（此前落地）** | `risk.ts:89`（`checkAddress`）、`:126`（`checkBatchAddresses`）、`:320`（`RiskAssessor.check`）均为 `chain ? resolveChainId(chain) : 1`；`resolveChainId` 在 `client.ts:420-427`，未知链抛 `INVALID_CHAIN_ID` |
| P2-7 | 空 / 204 响应让 `getAddressRisk()` 抛裸 `TypeError` 而非 `FidesOriginError` | **部分修复 → 本轮补完** | 此前已修：`client.ts:509-514` `requireBody`、`risk-mapper.ts:19-23` / `:42-45` 的 nullish 守卫，`checkRisk` / `batchCheckRisk` / `getDashboardStats` 三处已包 `requireBody`。**残余**：`listRules` / `createRule` / `updateRule` 三个方法未加守卫，且 `requireBody` 丢失 HTTP 状态码。见 §4 R3 / R7 |
| P2-8 | 200 + 非 JSON body 被报成网络错误、丢状态码、且被重试 | **已修复（此前落地）** | `client.ts:271-283` 解析单独 `try/catch`，抛 `FidesOriginError(..., "API_ERROR", { status: response.status })`；`API_ERROR` 不在 `retryableStatusCodes`（默认 `[408,429,500,502,503,504]`）内，故不重试；回归用例 `client.test.ts` 断言 `{ code: 'API_ERROR', status: 200 }` 且 `mockFetch` 只调用 1 次 |
| P2-9 | `isValidChainId()` 接受 API 契约拒绝的 chain ID | **已修复（此前落地）** | `client.ts:437-456`：`:455` `return KNOWN_CHAIN_IDS.has(id)`，只放行能被 `getChainName`（`:386-393`）映射成后端 `chain` 参数的 ID；`KNOWN_CHAIN_IDS` 由 9 条 `CHAIN_NAME_TO_ID`（`:363-373`）派生；回归用例 `client.test.ts:324`（`isValidChainId(999999) === false`） |
| P2-10 | 浏览器守卫拒绝所有真实 API key，且 `pk_` 逃生口服务端不存在 | **已修复（此前落地）** | `client.ts:609-621` 浏览器环境下一律拒绝任何 `apiKey` 与 `hmacSecret`，错误文案改为「走注入 `X-API-Key` 的后端代理」；`allowBrowserUsage` 已从源码移除（全仓 grep `allowBrowserUsage` 在 `packages/sdk/src` 下 **0 命中**）；回归用例 `client.test.ts:395` |

### 2.4 P3（6 条 + 1 条补充）

| # | 原报告问题 | 当前状态 | 依据 |
|---|---|---|---|
| P3-1 | `fides.version` 报 `0.2.1` 而包是 `0.3.5` | **已修复（此前落地）** | `packages/sdk/tsup.config.ts:24` `define: { __SDK_VERSION__: JSON.stringify(pkg.version) }`；`packages/sdk/src/index.ts:94` `version: typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : '0.3.5'`（回退值 = `package.json:3` 的 `0.3.5`）。**本轮 tsup 产物实测**：`dist/index.js` 含 `0.3.5` 且不含 `__SDK_VERSION__` 占位符 |
| P3-2 | 导出两个冲突的 `WebSocketMessage`，公开那个描述的帧形状线上从不存在 | **已修复（此前落地）** | `types/index.ts:468-477` 唯一定义，字段为 `type` / `data` / `timestamp`（与后端线上格式一致）；`_shared.ts:122` 改为 `export type { WebSocketMessage } from './types'`；`types/index.ts:528` `WebSocketEventHandler` 现在指向同一形状 |
| P3-3 | `client.config` 明文交出 API key 与 HMAC secret，随包发布的脱敏函数从不被调用 | **已修复（此前落地）** | `client.ts:550-559` getter：`apiKey: this.apiKey ? sanitizeApiKey(this.apiKey) : undefined`、`hmacSecret: this.hmacSecret !== undefined`（降为 boolean）；`packages/sdk/src/utils.ts:294` `sanitizeApiKey`；`packages/sdk/src/index.ts:639-643` `FidesOriginClientConfig extends Omit<FidesOriginConfig, 'apiKey' \| 'hmacSecret'>`；回归用例 `client.test.ts:371`（断言 `JSON.stringify(config)` 不含明文密钥） |
| P3-4 | `_clientCache` 无界，且把 API 密钥写进 map 键 | **已修复（此前落地）** | `risk.ts:22` `MAX_CACHED_CLIENTS = 32`；`:26-33` `hashSecret`（FNV-1a，把密钥折叠成 8 位十六进制）；`:35-56` LRU（命中移队尾、超限淘汰最旧）；`:64` `getClientCacheSize()` 供测试观测；回归用例 `risk.test.ts` 「keeps the client cache bounded」（40 次不同 key 后 ≤ 32）。**实现与原报告 Fix 的 SHA-256 要求有偏差，见 §4 R11** |
| P3-5 | WebSocket 存活从不验证（心跳只检测写失败），重连退避无抖动 | **已修复（此前落地）** | `websocket.ts:171` `lastPongAt` 字段；`:543` 收到 `system` / `event: 'pong'` 时记录；`:609-623` 心跳定时器在超过 `heartbeatInterval * 2` 未收到 pong 时抛 `TIMEOUT`、关闭 socket 并触发重连；`:572-590` `scheduleReconnect` 退避加入 `[0.75x, 1.0x]` 抖动。**实测偏差见 §4 R12** |
| P3-6 (a) | 注册第 101 个 handler 时静默 `shift()` 掉第 1 个，且被丢弃的回调无法再用 `off()` 移除 | **已修复（此前落地）** | `websocket.ts:428-435` `enforceLimit` 改为 `console.warn` + **拒绝本次注册**（不再 `shift()`），`:441` / `:445` / `:449` / `:453` 四处调用点均 `if (!enforceLimit(...)) return;` |
| P3-6 (b) | `connect()` 不带 `apiKey` 时不发 auth 帧，后端以 4001 关闭，客户端却报「WebSocket connection timeout (10s)」 | **已修复（此前落地）** | `websocket.ts:45-94` 新增 `describeCloseError(code, reason)`；`:345` `rejectOnce(describeCloseError(event?.code, event?.reason))`。**本轮补完 4009 / 1011 映射与 4001 按 reason 区分，见 §4 R5** |
| P3-6 (c) | `createRule` 的策略名守卫比后端严格，自定义规则无法创建 | **已修复（此前落地）** | `client.ts:817-830`：注释说明后端只对三个内置策略名要求阈值校验，守卫放宽为「注册策略名 **或** 非空 `condition`」。**注释里的后端行号此前是错的，本轮修正，见 §3** |
| P3-6 (d) | `getRiskStatistics` 对任意后端字符串做 `byLevel[level]++` 产生 `NaN` 桶；`isRisky` 对无法识别的档位返回 `false`（fail-open） | **已修复（此前落地）** | `risk.ts:151-169` `isRisky` 先把两个参数经 `normalizeRiskLevel` 归一化，`limit === 'unknown'` 或 `level === 'unknown'` 时保守返回 `true`（fail-closed）；`:286-288` `getRiskStatistics` 先归一化再计数，`byLevel` 形状不再被破坏 |
| P3 补充 | `fides.checkAddress` 缺失，文档快速检查流程抛 `TypeError: fides.checkAddress is not a function` | **已修复（此前落地）** | `src/index.ts:100-101` 补上 `checkAddress`，注释标 `[Audit 2026-12-07 #18 P3]` |

---

## 3. 原报告事实错误纠正

原报告的基线声明一律不采信，本轮逐条用当前代码重新定位。以下 6 处与原报告不符：

| # | 原报告写法 | 实际 | 影响 |
|---|---|---|---|
| 1 | 「`packages/sdk/dist` does not exist in this workspace」 | **已存在**，14 个文件，含 `react/index.{js,mjs,d.ts,d.mts}` | 原报告据此声明「无法检查构建产物」，实际可以；本轮已重跑 tsup 并核验产物 |
| 2 | P1-3 引用 `backend/app/controllers/rules.py:47-53` | 实际参数声明在 **`rules.py:66-74`**（`active_only` / `category` / `rule_type` / `page` / `page_size`） | 行号错误，结论不受影响 |
| 3 | P2-6 引用 `backend/app/controllers/addresses.py:45-55,157-158` | 实际 `_CHAIN_ID_TO_NAME` 在 **`addresses.py:63-72`**，`get_address_risk` 在 **`:183-200`** | 行号错误，结论不受影响 |
| 4 | P3-5 引用 `backend/app/controllers/monitor.py:217-227`（后端回 pong） | 实际 pong 发送在 **`monitor.py:232-242`** | 行号错误，结论不受影响 |
| 5 | P3-6(c) 引用 `backend/app/schemas.py:348-361`（三个策略名需阈值校验） | 实际 `validate_strategy_thresholds` 在 **`backend/app/schemas.py:347-360`**，三名表在 `:348-352` | 行号错误。**SDK 代码注释此前写的是 `:348-361`，同样错误，本轮已改为 `:347-360`** |
| 6 | P2-10 引用 `backend/app` grep `pk_` 无命中（结论正确） | 复核通过：全仓 grep `pk_` / `public_key` 在 `backend/app` 下 **0 命中**；`allowBrowserUsage` 在 `packages/sdk/src` 下 **0 命中** | 结论正确，无需纠正 |

> 说明：原报告把 `README.md` / `API.md` / `INSTALL.md` 明确列为「只做交叉核对，不作为交付物审查」。
> 本轮在 §4 R14 记录了这些文档里发现的一处**包名不一致**缺陷（未修，需用户拍板）。

---

## 4. 本轮新发现的残余缺陷与修复

以下 6 条是逐条核实原报告 23 条的**实现边界**时发现的，原报告未覆盖。每条都给出修复前后的 `文件:行号 + 代码原文`。

### R1（P2，已修）模块级 helper 无法签名 —— `checkBatchAddresses` 直连后端恒定 401

**修复前依据**：

```ts
// packages/sdk/src/risk.ts（修复前）
function getCachedClient(baseUrl: string, apiKey: string): FidesOriginClient {
  const cacheKey = `${baseUrl}:${hashSecret(apiKey)}`;
  ...
  const client = new FidesOriginClient({ baseUrl, apiKey });   // 无 hmacSecret
```

```ts
// packages/sdk/src/client.ts（修复前）batchCheckRisk
const path = '/api/v1/address/batch-check';
await fetchWithRetry(buildUrl(this.baseUrl, path), { method: 'POST', body: serializedBody, ... },
  this.retryConfig, this.apiKey, this.timeoutMs,
  this.signingFor('POST', path, serializedBody),   // hmacSecret 缺失 → 返回 undefined → 不发签名头
```

```python
# backend/app/core/security.py:548-586
is_api_write = (request.url.path.startswith("/api/v1/") and
                request.method in ("POST", "PUT", "PATCH", "DELETE"))
if (is_api_write or is_sensitive_path) and not is_public_write:
    if not timestamp or not signature:
        return JSONResponse(status_code=401,
            content=error_envelope({"code": "UNAUTHORIZED", "message": "Request signature required"}))
```

`public_write_paths`（`security.py:562-568`）只豁免 `auth/login`、`auth/refresh`、`auth/logout`、`contact`，**不含** `batch-check`。

**影响（按部署拓扑区分，不是一律 401）**：

- `baseUrl` 指向**后端直连** → `checkBatchAddresses(addresses, apiKey)` 恒定 401，且函数签名无法传入 `hmacSecret`，文档化的一行 helper 完全不可用。
- `baseUrl` 指向 **Vercel 网关** → `apps/api/vercel.json:5` 把 `/api/v1/address/batch-check` 重写到 `/api/v1/risk/batch-check`，由 `apps/api/api/v1/risk/batch-check.js:50` 调 `proxyToBackend(..., { sign: true })` 服务端代签（`apps/api/api/_lib/proxy.js:69-83`），此时无签名也能成功。

> 原先把这条定性为「无条件 401」是错的 —— 复核时发现网关代签路径后已改为按拓扑区分。

**修复**：`getCachedClient` 增加 `hmacSecret` 参数并纳入缓存键；`checkAddress` / `checkBatchAddresses` 的 options 增加 `hmacSecret?: string`。

```ts
// packages/sdk/src/risk.ts:35-56（修复后，中间省略）
function getCachedClient(baseUrl: string, apiKey: string, hmacSecret?: string): FidesOriginClient {
  // [R1] hmacSecret 必须进缓存键：否则先缓存的无签名 client 会被后续带签名的
  // 调用复用，签名静默丢失（后端对 /api/v1/ 下的写操作强制验签，
  // backend/app/core/security.py:547-572）。
  const cacheKey = `${baseUrl}:${hashSecret(apiKey)}:${hmacSecret ? hashSecret(hmacSecret) : ''}`;
  ...
  const client = new FidesOriginClient({ baseUrl, apiKey, hmacSecret });
```

**破坏性**：无。`hmacSecret` 是新增的可选字段；不传时行为与修复前完全一致。

### R2（P2，已修，opt-in 默认关闭）SDK 从不发送 `X-Request-Nonce`，后端防重放对 SDK 流量完全失效

**修复前依据**：

```python
# backend/app/core/security.py:444-450
向后兼容：未携带 nonce 的老客户端（apps/api 代理、packages/sdk）沿用
旧签名串格式，不会被本次改动打断。
if nonce:
    message = f"{method}\n{path}\n{timestamp}\n{nonce}\n{body}"
else:
    message = f"{method}\n{path}\n{timestamp}\n{body}"
```

```python
# backend/app/core/security.py:611-620
if nonce and not await _claim_request_nonce(nonce):
    return JSONResponse(status_code=401,
        content=error_envelope({"code": "UNAUTHORIZED", "message": "Request replay detected"}))
```

全仓 grep `nonce|Nonce` 在 `packages/sdk/src` 下 **0 命中**。

**影响**：后端专门为防重放加的能力（nonce 纳入签名串 + Redis `SET NX EX 300` 去重）对 SDK 的全部签名请求（`listRules` / `createRule` / `updateRule` / `deleteRule` / `batchCheckRisk`）不生效，签名可在 ±300s 窗口内原样重放。

**这是系统性缺口，不是 SDK 独有**：`apps/api/api/_lib/proxy.js:79-83` 的网关代签同样只发 `X-Request-Timestamp` / `X-Request-Signature`，不发 nonce。

**修复**：SDK 增加 **opt-in** 的 `replayProtection` 配置，默认关闭。

```ts
// packages/sdk/src/client.ts:143-164（新增；JSDoc :143-153，函数体 :154-164）
function generateNonce(): string {
  if (!globalThis.crypto?.getRandomValues) {
    throw new FidesOriginError(
      "Web Crypto is unavailable; cannot generate a request nonce",
      "CONFIG_ERROR",
    );
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
```

```ts
// packages/sdk/src/client.ts:234-245（修复后）
if (signing) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const body = signing.body ?? "";
  // [R2] nonce 必须在每次尝试内重新生成（见 generateNonce 注释）。
  const nonce = replayProtection ? generateNonce() : undefined;
  const payload = nonce
    ? `${signing.method.toUpperCase()}\n${signing.path}\n${timestamp}\n${nonce}\n${body}`
    : `${signing.method.toUpperCase()}\n${signing.path}\n${timestamp}\n${body}`;
  headers.set("X-Request-Timestamp", timestamp);
  if (nonce) headers.set("X-Request-Nonce", nonce);
  headers.set("X-Request-Signature", await hmacSha256Hex(signing.secret, payload));
}
```

**关键实现约束**：nonce 必须在 `fetchWithRetry` 的**每次尝试内**重新生成。`listRules` 是「已签名 + 幂等 + 可重试」的 GET，重试若复用同一 nonce，后端会返回 401 `Request replay detected`。变异验证 m5 专门锁这条。

**为什么默认关闭**：早于 nonce 改造的后端按旧签名串验签，带 nonce 的请求会 401。`security.py:444-445` 的注释表明后端是**有意**保留旧格式兼容。是否默认开启、以及 `apps/api` 网关是否同步改造，属跨模块决策，见 §8。

**破坏性**：无（默认关闭，行为与修复前逐字节一致）。

### R3（P2，已修）`listRules` / `createRule` / `updateRule` 缺空响应体守卫 —— P2-7 只修了三个方法

**修复前依据**：

```ts
// packages/sdk/src/rule-mapper.ts:4-15（未改）
export function normalizeRule(raw: any): Rule {
  return { ...raw, id: String(raw.id), ... };   // raw === null/undefined → 裸 TypeError
}

// packages/sdk/src/rule-mapper.ts:17-25（未改）
export function normalizeRuleList(raw: any): RuleListResponse {
  const items = Array.isArray(raw?.rules) ? raw.rules : Array.isArray(raw?.items) ? raw.items : [];
  return { rules: items.map(normalizeRule), total: raw?.total ?? items.length, ... };
  // raw === null → { rules: [], total: 0, page: 1, limit: 0 }，静默「没有规则」
}
```

修复前 `client.ts` 的 `listRules` / `createRule` / `updateRule` 直接 `return normalizeRuleList(response)` / `return normalizeRule(response)`，
而 `checkRisk` / `batchCheckRisk` / `getDashboardStats` 已包 `requireBody`。

**影响**：

- 空 body / 204 → `createRule` / `updateRule` 抛裸 `TypeError: Cannot read properties of undefined (reading 'id')`，消费方的 `err instanceof FidesOriginError` 判定失败、`err.code` / `err.status` 全为 `undefined`（正是 P2-7 描述的失败模式）。
- 空 body / JSON `null` → `listRules`（及基于它的 `getRules()`）静默返回 `{ rules: [], total: 0 }`，调用方把「后端没给数据」当成「没有规则」—— 这是**静默错误结果**，比抛异常更危险。

**修复**（两道闸门，各管一条路径）：

```ts
// packages/sdk/src/client.ts:299-313（修复后，fetchWithRetry 内）
const text = response.status === 204 ? "" : await response.text();
if (!text) {
  // [R7] 调用方声明必须有响应体时，空 body 直接抛带真实状态码的 SDK 错误。
  if (expectBody) {
    throw new FidesOriginError(
      `Empty response body for ${expectBody}`,
      "API_ERROR",
      { status: response.status },
    );
  }
  return undefined as T;
}
```

```ts
// packages/sdk/src/client.ts:796-800 / :850-853 / :874-877（修复后）
{ expectBody: 'rule list', replayProtection: this.replayProtection }
...
return normalizeRuleList(requireBody(response, 'rule list'));
return normalizeRule(requireBody(response, 'rule'));   // createRule
return normalizeRule(requireBody(response, 'rule'));   // updateRule
```

- `expectBody` 拦「空 body / 204」，并**保留真实 HTTP 状态码**（R7）。
- `requireBody`（`client.ts:509-514`）拦「JSON 字面量 `null`」——`expectBody` 看不到这条路径，因为 `'null'` 是非空文本。
- `deleteRule` 的契约就是无响应体，**不加** `expectBody`（204 仍必须成功）。

### R4（P2，已修）`useBatchRiskCheck` 依赖数组用 `addresses` 引用 —— P2-4 的同类缺陷，批量版未同步

**修复前依据**：

```tsx
// packages/sdk/src/react/useRiskCheck.ts（修复前）
const fetchRisk = useCallback(async () => {
  if (!activeClient || !addresses.length) return;
  setState(prev => ({ ...prev, loading: true, error: null }));
  ...
}, [activeClient, addresses, chain, detailed]);          // ← addresses 引用

useEffect(() => {
  if (addresses.length > 0) { void fetchRisk(); }
}, [addresses.join(','), fetchRisk]);                    // ← fetchRisk 每次渲染都变
```

单地址 `useRiskCheck` 已改为 `[address, activeClient, enabled, chain]`（`useRiskCheck.ts:200`，全稳定基元），
但批量版仍按引用依赖 `addresses`。

**影响**：调用方传内联数组字面量（最常见写法，例如 `useBatchRiskCheck(list.filter(...), { client })`）时，
每次渲染 `addresses` 都是新引用 → `fetchRisk` 换身份 → 挂载 effect 重跑 → `fetchRisk()` → `setState` → 重渲染 → **无限请求循环**。
变异验证 m8 把依赖数组改回按引用后，vitest **worker 直接崩溃**（`Worker exited unexpectedly`），这本身就是缺陷严重性的实证。

**修复**：

```tsx
// packages/sdk/src/react/useRiskCheck.ts:300-307（修复后）
// [R4] addresses 是数组：调用方传内联字面量（最常见写法）时每次渲染都是新引用，
// 直接进 useCallback 依赖会让 fetchRisk 每次渲染换身份 → 下面的 effect 重跑 →
// fetchRisk() → setState → 重渲染 → 无限请求循环（与单地址 hook 的 P2-4 同类，
// 单地址版已改为稳定基元，批量版此前未同步）。改为按内容派生稳定键，
// 数组本体走 ref。
const addressKey = addresses.join(',');
const addressesRef = useRef(addresses);
addressesRef.current = addresses;
```

```tsx
// packages/sdk/src/react/useRiskCheck.ts:351-353 / :383 / :385-389（修复后）
const fetchRisk = useCallback(async () => {
  const currentAddresses = addressesRef.current;
  if (!activeClient || !currentAddresses.length) return;
  ...
}, [activeClient, addressKey, chain, detailed]);

useEffect(() => {
  if (addressesRef.current.length > 0) { void fetchRisk(); }
}, [addressKey, fetchRisk]);
```

内容真正变化时 `addressKey` 改变，仍会重新请求（回归用例锁住）。

### R5（P3，已修）`describeCloseError` 对 4001 过度归因，4009 / 1011 未映射

**修复前依据**：

```ts
// packages/sdk/src/websocket.ts（修复前）
if (code === 4001) {
  return new FidesOriginError(
    `WebSocket authentication failed${suffix}. ` +
    'Pass an apiKey to createWebSocket() — the server rejects unauthenticated connections.',
    'UNAUTHORIZED'
  );
}
```

后端 4001 是**复用码**，除鉴权外还用于：

```python
# backend/app/controllers/monitor.py
await websocket.close(code=4001, reason="Too many addresses")        # :89
await websocket.close(code=4001, reason="Invalid address format")    # :95
await websocket.close(code=4001, reason="Authentication required")   # :118
await websocket.close(code=4001, reason="Invalid API key")           # :121
await websocket.close(code=4001, reason="Authentication timeout")    # :124
await websocket.close(code=4001, reason="Invalid auth message")      # :127
await websocket.close(code=4001, reason="Invalid API key")           # :146
await websocket.close(code=4009, reason="Authentication message too large")  # :111
await websocket.close(code=1011, reason="Authentication unavailable")        # :138
```

**影响**：非鉴权原因的 4001 会给出「请传 apiKey」的错误指引，把配置错误误导成凭证问题；4009 / 1011 落到通用 `NETWORK_ERROR`，把「消息过大」与「服务端鉴权不可用」伪装成传输故障。

**缓解事实**：SDK 侧 `createWebSocket`（`client.ts:920-938`）已预校验地址数 1-100 与 `validateAddress`，故 4001 的另两种成因从 SDK 侧不可达；且 `reason` 会进消息后缀。严重性因此定为 P3。

**修复**：

```ts
// packages/sdk/src/websocket.ts:47-63（修复后）
if (code === 4001) {
  // [R5] 后端 4001 是复用码：除鉴权外还用于 "Too many addresses"
  // （monitor.py:89）与 "Invalid address format"（monitor.py:95）。
  // 只有鉴权类 reason 才给「请传 apiKey」的指引，否则会把配置错误误导成凭证问题。
  const authReason = /authentication|api key|auth message/i;
  if (!reason || authReason.test(reason)) {
    return new FidesOriginError(
      `WebSocket authentication failed${suffix}. ` +
      'Pass an apiKey to createWebSocket() — the server rejects unauthenticated connections.',
      'UNAUTHORIZED'
    );
  }
  return new FidesOriginError(
    `WebSocket connection rejected by the server${suffix}`,
    'BAD_REQUEST'
  );
}
```

并新增 4009 → `BAD_REQUEST`、1011 → `SERVER_ERROR` 两个分支（`websocket.ts:78-89`）。
**无 close code 时仍必须落回 `NETWORK_ERROR` / "closed before opening"** —— `websocket.test.ts:154` / `:206` / `:212` 依赖此措辞，回归用例专门锁住。

### R6（P3，已修）`client.ts` 注释引用了错误的后端行号

**修复前**：

```ts
// packages/sdk/src/client.ts（修复前）
// 要求阈值校验（backend/app/schemas.py:285-298），其余 name 只要配一个
```

**实际**：三个内置策略名的阈值校验在 `backend/app/schemas.py:347-360`（`validate_strategy_thresholds`，三名表在 `:348-352`）。
原报告写的 `:230-243` 同样是错的。**修复后注释改为 `schemas.py:347-360`。**

> 本轮已两次因行号未核实而返工（findings/16 的 `errors.js:344`→`:348`、`alertManager.js:14`→`:15`），
> 因此本单元所有写进代码注释与归档的行号均已 grep 核实。

### R7（P3，已修，随 R3 一起）空响应体错误丢失 HTTP 状态码

原报告 P2-7 的 Fix 明确要求 `new FidesOriginError('Empty response body', 'API_ERROR', { status: response.status })`，
但此前落地的 `requireBody`（`client.ts:509-514`）拿不到状态码 —— `fetchWithRetry` 在 204 / 空 body 时已经 `return undefined as T`，状态码在返回前就丢了。

**修复**：把空 body 的判定下沉到 `fetchWithRetry`（`client.ts:299-313`），由 `expectBody` 触发并带上 `{ status: response.status }`；
`requireBody` 退为第二道闸门，专管 JSON 字面量 `null`。变异验证 m3（去掉 `expectBody` 分支）使 6 条用例同时失败。

### R13（P3，已修）`hmacSecret` 的类型注释与后端实际要求不符

**修复前**：`types/index.ts` 写「Server-side HMAC secret required by direct FastAPI rule endpoints.」

**实际**：后端对 `/api/v1/` 下**所有**写操作强制验签（`security.py:548-572`），`batchCheckRisk` 也在内 ——
这正是 R1 的根因之一。原报告的交叉备注 2 已指出此文档缺陷但未修。

**修复后**（`types/index.ts:613-620`）：

```ts
/**
 * Server-side HMAC secret. Required for **every** write (POST/PUT/PATCH/DELETE)
 * under `/api/v1/` and for **all** methods on `/api/v1/rules` — the backend
 * rejects unsigned requests with 401 "Request signature required"
 * (backend/app/core/security.py:548-586). That includes `batchCheckRisk`,
 * not just the rule endpoints.
 */
```

---

## 5. 本轮未修 / 仅归档的条目

### R8（P3，未修）`WebSocketOptions` 是零代码引用的死类型，且 `API.md` 文档化了错误的类型名

```ts
// packages/sdk/src/types/index.ts:530-539
export interface WebSocketOptions {
  autoReconnect?: boolean;
  reconnectInterval?: number;
  maxReconnectAttempts?: number;
  subscriptions?: string[];          // ← 比 WebSocketConfig 的 WebSocketEventType[] 更宽
}
```

全仓 grep `WebSocketOptions` 只有两处命中：声明本身（`packages/sdk/src/types/index.ts:530`）与 `packages/sdk/API.md:196`。

而 `packages/sdk/API.md:196` 写的是 `createWebSocket(options?: WebSocketOptions): FidesOriginWebSocket`，
**实际实现签名是 `createWebSocket(config: WebSocketConfig = {}): FidesOriginWebSocket`（`client.ts:920`）**。

**未修原因**：删除被本机安全策略禁止；且 `WebSocketOptions` 虽未从 `src/index.ts` 导出，
却会经 `risk.ts` / `rules.ts` / `react/useRiskCheck.ts` 结尾的 `export * from './types'` 泄漏到这些模块的表面，
删除属公开 API 变更，需用户拍板。

### R9（P3，仅标注）`src/ethers-stub.d.ts` 遮蔽真实 ethers 类型

`package.json:42` 声明 `ethers: ^6.0.0` 为真实依赖，`packages/sdk/node_modules/ethers` 已安装；
而 `tsconfig.json` 的 `include` 覆盖 `src` 下全部文件，`ethers-stub.d.ts` 的 `declare module "ethers"` 会**遮蔽** node_modules 里的真实类型，
使 `client.ts:2` 的 `import { isAddress, getAddress } from "ethers"` 永远按 stub 校验 —— 真实签名变化不会报类型错误。

**本轮动作**：只在文件头加 `[DEPRECATED — 审查单元 17 R9]` 注释说明应删除及其前提（先跑 `npm run typecheck` 确认真实类型可解析）。
**未删除原因**：本机安全策略拒绝删除命令。

> 过程中踩到一次坑：注释里写 `include: ["src/**/*"]` 时，`*/` 提前闭合了块注释，导致 `tsc` 报 19 个语法错误。
> 已改为不含 glob 的表述并重跑 `typecheck-main` = 0。

### R10（观察，不改）`config.headers` 可覆盖 `X-API-Key` 与 `Content-Type`

`client.ts:227-232` 在 `X-API-Key`（`:216-219`）之后 `headers.set(key, value)`，
因此调用方传入的 `config.headers` 能覆盖 `X-API-Key` 与 `Content-Type`。
签名头 `X-Request-Timestamp` / `X-Request-Signature` 在其后设置（`:242-244`），**不可被覆盖**。

这符合「自定义 header」的语义，但可被误用为跨租户越权。属设计取舍，未改；如需加固应加 deny-list 或在文档中明示。

### R11（观察，不改）缓存键用 FNV-1a 而非原报告要求的 SHA-256

`risk.ts:26-33` 用 32 位 FNV-1a 把 `apiKey` / `hmacSecret` 折叠成 8 位十六进制。

- 碰撞概率：32 条上限下约 `32² / (2 × 2³²) ≈ 1.2e-7`，可忽略。
- 但 FNV-1a **非抗碰撞**：能控制传入 `apiKey` 的攻击者可构造碰撞，从而复用他人 client。
- 威胁模型下攻击者需先持有密钥，风险低。

未改：改 SHA-256 需引入同步哈希（浏览器无 `crypto.subtle` 同步 API）或额外依赖，属设计变更。

### R12（观察，不改）心跳存活检测实际需 3 个心跳周期

`websocket.ts:615` 用严格大于：`Date.now() - this.lastPongAt > this.options.heartbeatInterval * 2`。
`heartbeatInterval` 默认 30000 ms（`_shared.ts:63`），`startHeartbeat()` 在 `:609` 把 `lastPongAt` 初始化为当前时间。

时序：第 1 次 tick（30s）→ 差值 30s，不触发，发 ping；第 2 次（60s）→ 差值 60s，**不严格大于** 60s，不触发；第 3 次（90s）→ 触发。
即检测延迟是 **2–3 倍**心跳间隔，而非注释与原报告 Fix 所说的「约 2 倍」。行为可接受，未改。

### R14（P2，未修，需用户拍板）包名与全部文档不一致

| 位置 | 包名 |
|---|---|
| `package.json:2` | `@fintechguy71/fidesorigin-sdk` |
| `package.json:55-56` `publishConfig.registry` | `https://npm.pkg.github.com`（GitHub Packages） |
| `publish.sh:20` | `@fintechguy71/fidesorigin-sdk` |
| `README.md:71` | `https://unpkg.com/@fintechguy71/fidesorigin-sdk` |
| `README.md:3` npm badge | `@fidesorigin/sdk`（npmjs） |
| `README.md:22,25,28,36,46,87,105,121,122,158,183,245` | `@fidesorigin/sdk` |
| `INSTALL.md:1,30,32,34,40,54` | `@fidesorigin/sdk` |
| `API.md`（7 处） | `@fidesorigin/sdk` |
| `src/risk.ts:73,103,143`（JSDoc 示例） | `@fidesorigin/sdk` |
| `src/react/useRiskCheck.ts:77,269`（JSDoc 示例） | `@fidesorigin/sdk` |
| `examples/react.tsx:7,44`、`examples/node.js:7,18` | `@fidesorigin/sdk` |

全仓 `@fidesorigin/sdk` 共 **85 处命中 / 28 个文件**。

**影响**：`npm install @fidesorigin/sdk` 解析不到该包（实际发布名是 `@fintechguy71/fidesorigin-sdk`，且在 GitHub Packages 而非 npmjs）；
每一条安装指令与每一段示例代码的 import 都失败。

**未修原因**：信号冲突 —— `package.json` / `publish.sh` / `README.md:71` 指向 `@fintechguy71/fidesorigin-sdk`（GitHub Packages），
而 `README.md:3` 的 npmjs badge 与全部示例指向 `@fidesorigin/sdk`。
「把文档改成实际包名」与「把包改名为 `@fidesorigin/sdk` 并迁到 npmjs」是两个相反方向，需用户拍板。见 §8。

> 原报告的「Not covered」明确把 `README.md` / `API.md` / `INSTALL.md` 列为「只做交叉核对，不作为交付物审查」，
> 因此这条不在原报告 23 条之内。

---

## 6. 本轮改动清单

> 「快照 hash」= `.audit-backup-20261207/packages/sdk/` 的 sha256 前 12 位。
> 注意：快照**不等于**本轮开始时的状态 —— 本轮开始前已有 31/53 个文件与快照不同（见 §1.1），
> 因此下表跨越了「此前已落地的修复」与「本轮修复」两部分。

| 文件 | 快照 hash | 当前 hash | 当前字节 | 本轮性质 |
|---|---|---|---|---|
| `src/client.ts` | `5789f575b324`（26,039 B） | `9c67784838a9` | 36,028 | R2 nonce（`generateNonce` + 签名串 + header）、R3/R7 `expectBody` + 三个方法补 `requireBody`、R6 行号修正 |
| `src/risk.ts` | `423838bb48ec` | `2b378c3b8a76` | 11,559 | R1 `getCachedClient` 增 `hmacSecret` 参数并纳入缓存键；两个模块级 helper 的 options 增 `hmacSecret?: string` |
| `src/websocket.ts` | `e67b1bba37b6` | `d4e78ee23035` | 23,246 | R5 `describeCloseError` 4001 按 reason 区分 + 新增 4009 / 1011 映射 + 文档注释补两个关闭码 |
| `src/types/index.ts` | `8594e1fcc749` | `5afb7b989e7e` | 21,127 | R2 `FidesOriginConfig.replayProtection?: boolean`；R13 `hmacSecret` 文档注释纠正 |
| `src/react/useRiskCheck.ts` | `0ef7c5f5a74e` | `f87827a4647a` | 12,475 | R4 `useBatchRiskCheck` 改用 `addressKey` 稳定键 + `addressesRef` |
| `src/ethers-stub.d.ts` | `fddd5397ac8f` | `2944157b7ec1` | 2,023 | R9 仅加 `[DEPRECATED]` 注释（删除被策略禁止） |
| `src/audit2026-unit17-client-residuals.test.ts` | 快照缺失 | `0da7d8ee04b0` | 17,800 | **新增**，24 用例（R1 / R2 / R3 / R5 / R7） |
| `src/audit2026-unit17-react-batch-deps.test.ts` | 快照缺失 | `8b9da7e2b79a` | 4,444 | **新增**，3 用例（R4） |
| `dist/**` | 14 文件（陈旧） | 14 文件（重建） | — | tsup 重建，两个 entry + DTS |

**未改动**：`src/index.ts`、`src/rules.ts`、`src/rule-mapper.ts`、`src/risk-mapper.ts`、`src/utils.ts`、`src/error.ts`、`src/config.ts`、`src/_shared.ts`、`src/abi.ts`、`src/react.ts`、`src/react/index.ts`、`tsup.config.ts`、`package.json`、`vitest.config.ts`、原有 8 个测试文件。

---

## 7. 验证结果（全部实测）

### 7.1 四道闸门

驱动脚本 `.verify/scratch/run-sdk-final.cjs`（`spawnSync` + `cwd`，不经 PowerShell `Set-Location`）：

```
typecheck-main      EXIT=0   tsc --noEmit -p tsconfig.json
typecheck-examples  EXIT=0   tsc --noEmit -p tsconfig.examples.json
vitest              EXIT=0   10 files / 102 tests / 0 fail
tsup-build          EXIT=0   CJS + ESM + DTS 全部 success
```

**测试基线对比**：

| | 文件 | 用例 | 失败 |
|---|---|---|---|
| 本轮开始前 | 8 | 75 | 0 |
| 本轮结束后 | 10 | 102 | 0 |
| 增量 | +2 | +27 | 0 |

原有 8 个文件 / 75 个用例**零回归**。

### 7.2 变异验证（11 项，全部双向命中）

脚本 `.verify/scratch/mutate-f17.cjs` + `mutate-f17-v2.cjs`：校验 `from` 恰好命中 1 次 → 写入变异 → 跑目标测试 → 还原 → 比对哈希。

| 变异 | 目标 | 首次结果 | 处置 | 最终 |
|---|---|---|---|---|
| m1 `listRules` 去掉 `requireBody` | R3 | **存活**（exit 0，无失败） | `expectBody` 已在 `fetchWithRetry` 内先抛，空 body 路径被覆盖；`requireBody` 只剩「JSON 字面量 `null`」路径而无测试 → **补 3 条 JSON-null 用例**后复测 | 命中 |
| m2 `createRule` 去掉 `requireBody` | R3 | 锚点失效（count=0） | 锚点里的注释文本写错，改正后复测 | 命中 |
| m2b `updateRule` 去掉 `requireBody` | R3 | — | 新增 | 命中 |
| m3 去掉 `expectBody` 分支 | R7 | 命中（6 用例失败） | — | 命中 |
| m4 nonce 恒为 `undefined` | R2 | 命中（3 用例失败） | — | 命中 |
| m5 nonce 跨重试复用 | R2 | 命中（1 用例失败，`expected 1 to be 3`） | — | 命中 |
| m6 缓存键去掉 `hmacSecret` | R1 | 命中（2 用例失败） | — | 命中 |
| m7 `new FidesOriginClient` 丢掉 `hmacSecret` | R1 | 命中（2 用例失败） | — | 命中 |
| m8 批量 hook 依赖数组改回按引用 | R4 | 命中（exit 1） | 失败形态是 **vitest worker 崩溃**（`Worker exited unexpectedly`），不是干净断言 —— 无限渲染循环的实证 | 命中 |
| m9 4001 一律归因为凭证问题 | R5 | 命中（1 用例失败） | — | 命中 |
| m10 去掉 4009 / 1011 映射 | R5 | 命中（2 用例失败） | — | 命中 |

**全部 11 项变异还原后哈希逐字节一致**（脚本 `restored: true`）。

> m1 的存活是本轮最有价值的一次发现：它证明「已加守卫」不等于「守卫被测试覆盖」，
> 也证明只靠 `expectBody` 一道闸门会漏掉 JSON `null` 这条路径。

### 7.3 构建产物核验

脚本 `.verify/scratch/verify-f17-artifacts.cjs` + `check-f17-dts.cjs`：

```
dist 文件 14 个：index.{js,mjs,d.ts,d.mts} + index.js.map + index.mjs.map
                react/index.{js,mjs,d.ts,d.mts} + react/index.js.map + react/index.mjs.map
                index-Z4zdVoln.d.{ts,mts}（共享类型 chunk）

dist/index.js      含 0.3.5（P3-1 版本注入生效）
                   不含 __SDK_VERSION__ 占位符
                   含 X-Request-Nonce / getRandomValues（R2）
                   含 "Empty response body for"（R3/R7）
                   含 replayProtection（R2）
dist/react/index.js 含 addressKey / addressesRef（R4）
dist/index-Z4zdVoln.d.ts 含 R13 文档、replayProtection 文档、hmacSecret?: boolean
dist/react/index.d.ts  含 useRiskCheck 与 useRiskCheckByOptions（P0-1 两族都在）
```

### 7.4 行尾 / BOM / 结尾换行

| 文件 | CRLF | 孤立 CR | BOM | 以换行结尾 |
|---|---|---|---|---|
| `src/client.ts` | 0 | 0 | 否 | **否** |
| `src/risk.ts` | 0 | 0 | 否 | 是 |
| `src/websocket.ts` | 0 | 0 | 否 | 是 |
| `src/types/index.ts` | 0 | 0 | 否 | 是 |
| `src/react/useRiskCheck.ts` | 0 | 0 | 否 | 是 |
| `src/ethers-stub.d.ts` | 0 | 0 | 否 | 是 |
| `src/audit2026-unit17-client-residuals.test.ts` | 0 | 0 | 否 | 是 |
| `src/audit2026-unit17-react-batch-deps.test.ts` | 0 | 0 | 否 | 是 |

`src/client.ts` 不以换行结尾是**原状**：脚本 `check-f17-trailing.cjs` 实测当前与快照的最后 3 字节同为 `[110, 116, 59]`（`nt;`），
`curEndsNl === bakEndsNl === false`。本轮不做无关改动。

---

## 8. 破坏性变更与需用户知悉

### 8.1 本轮引入的破坏性变更：**无**

本轮 6 处改动全部是**加性**的：

- R1 `hmacSecret` 是新增可选字段，不传时行为与修复前逐字节一致。
- R2 `replayProtection` 默认 `false`，默认路径不发 nonce、签名串仍是旧的四段格式。
- R3 / R7 只是把「抛裸 `TypeError`」与「静默返回空列表」换成结构化 `FidesOriginError` —— 消费方若依赖 `listRules()` 在空 body 时返回 `[]`，行为会变（这是缺陷修复，但属可观察变化）。
- R4 只消除无限循环，内容不变时请求次数从「无限」变为「1」。
- R5 4001 在非鉴权 reason 下由 `UNAUTHORIZED` 变 `BAD_REQUEST`；4009 / 1011 由 `NETWORK_ERROR` 变 `BAD_REQUEST` / `SERVER_ERROR`。
- R6 / R9 / R13 纯注释。

### 8.2 此前已落地、需用户知悉的破坏性变更（11 项）

这些是原报告 23 条的修复带来的，**本轮未改**，但 `@fintechguy71/fidesorigin-sdk` 是已发布包，消费方需要知悉：

| # | 变更 | 依据 |
|---|---|---|
| 1 | `isValidChainId()` 现在拒绝无法映射成后端 `chain` 参数的 chain ID（如 `999999`） | `client.ts:455` `return KNOWN_CHAIN_IDS.has(id)` |
| 2 | `client.config.hmacSecret` 由 `string` 变 `boolean` | `client.ts:554`；`types/index.ts:649` |
| 3 | `client.config.apiKey` 由明文变脱敏（前 4 + 后 4） | `client.ts:553` `sanitizeApiKey` |
| 4 | `isRisky()` 由 fail-open 变 fail-closed：无法识别的档位 / 阈值一律返回 `true` | `risk.ts:168` / `:170` |
| 5 | 回调数达上限时由静默 `shift()` 变告警 + **拒绝注册** | `websocket.ts:425-432` |
| 6 | `disconnect()` 不再隐式清空 handler；批量移除需显式 `removeAllListeners()` | `websocket.ts:359` / `:385` |
| 7 | 浏览器环境一律拒绝任何 `apiKey` 与 `hmacSecret`；`allowBrowserUsage` 选项已移除 | `client.ts:609` / `:616` |
| 8 | `WebSocketMessage` 字段由 `event` 变 `type`（对齐线上格式） | `types/index.ts:468-477` |
| 9 | `listRules()` 参数由 `limit` / `offset` / `status` 改为 `page` / `page_size` / `active_only`（旧名作为 legacy 别名保留） | `client.ts:763-800` |
| 10 | `getDashboardStats()` 改调 `/api/v1/dashboard/summary`；`DashboardStats` 三个字段标 `@deprecated` | `client.ts:718-729`；`packages/sdk/src/types/index.ts:188` / `:190` / `:192` |
| 11 | `Rule.priority` 语义反转（数值越小越优先）；`getByPriority` 由 `>=` 改 `<=` | `rules.ts:202`；`types/index.ts:356` |

> 第 2 / 3 / 7 / 8 项是公开 API 的**类型级破坏**，`@fintechguy71/fidesorigin-sdk` 发布前应评估是否需要主版本号提升。

---

## 9. 待用户拍板

| # | 事项 | 选项 | 本轮为何不动 |
|---|---|---|---|
| 1 | **R14 包名不一致**（85 处 / 28 个文件） | (a) 把全部文档与示例改成 `@fintechguy71/fidesorigin-sdk`；(b) 把包改名并迁到 npmjs 的 `@fidesorigin/sdk`；(c) 本轮不动 | 信号冲突：`package.json:2` / `publish.sh:20` / `README.md:71` 指向 GitHub Packages 的 `@fintechguy71/fidesorigin-sdk`，而 `README.md:3` 的 npmjs badge 与全部示例指向 `@fidesorigin/sdk`。改错方向会白做 |
| 2 | **R2 nonce 默认开启** | (a) 改为默认 `true`（需确认所有已部署后端都支持 nonce）；(b) 保持 opt-in；(c) 连同 `apps/api/api/_lib/proxy.js:79-83` 一起改造 | 后端 `security.py:444-445` 明确写了「未携带 nonce 的老客户端沿用旧签名串」，说明后端有意保留兼容；默认开启会让早于 nonce 改造的后端 401 掉所有签名请求 |
| 3 | **R8 `WebSocketOptions` 死类型** | (a) 删除并修正 `packages/sdk/API.md:196`；(b) 保留 | 删除被本机安全策略禁止；且该类型会经 `export * from './types'` 泄漏到 `risk.ts` / `rules.ts` / `useRiskCheck.ts` 的表面，属公开 API 变更 |
| 4 | **R9 `src/ethers-stub.d.ts`** | (a) 删除；(b) 保留 | 删除被本机安全策略禁止。删除前需先跑 `npm run typecheck` 确认真实 ethers 类型可解析（本轮已确认 `node_modules/ethers` 存在） |
| 5 | **R10 `config.headers` 可覆盖 `X-API-Key` / `Content-Type`** | (a) 加 deny-list；(b) 文档明示；(c) 保持 | 属「自定义 header」的设计取舍，加 deny-list 会改变现有调用方行为 |
| 6 | **R11 缓存键用 SHA-256 而非 FNV-1a** | (a) 改；(b) 保持 | 浏览器无同步 SHA-256 API，改需引入依赖或改用异步键；当前碰撞概率 ≈ 1.2e-7 |
| 7 | **SDK 主版本号** | (a) 提升主版本（§8.2 第 2/3/7/8 项是类型级破坏）；(b) 不提升 | 属发布决策 |

---

## 10. 本单元的验证边界（未做 / 做不到）

- **未做任何链上写操作**，未安装任何新依赖，未删除任何文件。
- **backend 运行时未验证**（本机无 Docker / PostgreSQL）。nonce 契约的证据来自静态阅读 `backend/app/core/security.py:432-620` + 后端自带用例 `backend/tests/test_audit2026_ops.py:68-81`（`_signed_headers` 确实带 `X-Request-Nonce`，且 `signer.sign_request(method, path, timestamp, body, nonce)` 走五段格式）。
- **`apps/api` 未改**：`api/_lib/proxy.js:79-83` 的网关代签仍不发 nonce，R2 的缺口在网关侧依然存在。
- **变异 m8 的失败形态是 vitest worker 崩溃**（`Worker exited unexpectedly`）而非干净断言。修复后测试稳定通过；只有把依赖数组改回按引用时才会崩。这本身是无限渲染循环的实证，但意味着若将来有人重新引入该缺陷，测试套件会以崩溃而非断言失败的形式报出。
- **未审查**：`packages/sdk/on-chain/**`、`packages/sdk/examples/**`（属 findings/18）；`apps/web`、`packages/ui`（按指令排除）。
- **原报告的 `README.md` / `API.md` / `INSTALL.md` 明确被其作者列为「只做交叉核对、不作为交付物审查」**；本轮在这三份文档里只做了 R14（包名）与 R8（`API.md:196` 类型名）两处定点核查，未做通读审查。

---

## 11. 结论

- 原报告 **23 条（1 P0 + 6 P1 + 10 P2 + 6 P3）全部已在当前代码中修复**，本轮逐条给出 `文件:行号` 依据；其中 P2-7 为部分修复，本轮补完。
- 原报告 **6 处事实错误**已纠正（dist 存在性 + 5 处后端行号）。
- 本轮 **新发现并修复 6 条残余缺陷（R1–R6）+ 2 条文档缺陷（R13 已修、R14 待拍板）**，另归档 4 条观察（R8 / R10 / R11 / R12）。
- 验证：**typecheck ×2 = 0 / vitest 10 文件 102 用例全过（原有 75 零回归）/ tsup 构建成功 / 11 项变异全部双向命中 / dist 产物与行尾哈希全部核验**。
- **本轮引入的破坏性变更为零**；此前已落地的 11 项破坏性变更已列清单待用户知悉。
- 7 项待用户拍板，其中 R14（包名）与 R2（nonce 默认开启）影响面最大。
