# 30. apps/api OpenAPI 契约重建 + 网关分页与批量降级两处缺陷（2026-12-09）

## 0. 本轮结论

| 项 | 结果 |
|---|---|
| `apps/api/openapi.yaml` 重建 | 7 条路径 → **13 条**；虚构 schema 全部移除 |
| 组件规模 | 33 schema / 11 复用响应 / 5 参数 / 4 安全方案 |
| `$ref` 解析 | 49 个，**缺失 0** |
| 未引用组件 | schema / responses / parameters / securitySchemes **均为 0** |
| operationId | 18 个，**无重复** |
| 行尾 | CRLF=0（LF，与原文件一致） |
| `apps/api` 测试 | **16 pass / 0 fail**（改动前基线同为 16/0） |
| `node --check`（rules.js） | exit 0 |
| `py_compile`（addresses.py） | exit 0 |
| offset 守卫差分探针 | 4/4 符合预期 |

## 1. 根因：spec 是照着死代码写的

旧 `apps/api/openapi.yaml` 里所有风险类响应 schema（`RiskCheckResult`、`AddressRisk`、
`RiskScore`、`RiskFlag`、`Entity`、`TransactionStats`、`AddressType`）都能在
`apps/api/api/_lib/utils.js` 里找到**逐字段对应**的构造函数：

- `apps/api/api/_lib/utils.js:581` — `function buildRiskCheckResult(address, chainId, riskData) {`
  产出 `{address, chain, overallScore, overallLevel, knownAddress, scores, flags, addressType, timestamp, relatedEntities, transactionStats}`
- `apps/api/api/_lib/utils.js:615` — `function buildAddressRisk(address, chainId, riskData) {`
  产出 `{address, chain, type, risk, flags, entities, stats, assessedAt}`
- `apps/api/api/_lib/utils.js:489` — `function computeRiskScore(address, riskData) {`
- `apps/api/api/_lib/utils.js:461` — `async function getRiskData(forceRefresh = false) {`
- `apps/api/api/_lib/utils.js:444` — `function getPresetAddresses() {`

**这五个函数零消费者。** 对 `apps/api/` 全目录 grep
`buildRiskCheckResult|buildAddressRisk|computeRiskScore|getRiskData|getPresetAddresses`
只命中 `utils.js` 自身的定义与 `module.exports`（`:1019-1023`），以及
`apps/api/api/risk-sync.js:121` —— 那是 risk-sync **自己另写的一份** `getPresetAddresses()`，
并未 import utils 的版本。

原因写在 `apps/api/BOUNDARY.md`：网关早已改为纯代理，风险计算全部下沉到 FastAPI。
spec 没有跟着迁移，于是继续描述一套**已下线**的网关内置风险引擎。

## 2. 三条风险路由其实是同一个响应

`/v1/risk/check`、`/v1/risk/address/{address}`、`/v1/public/risk-check` 三条路由
（`apps/api/api/v1/risk/check.js`、`apps/api/api/v1/risk/address/[address].js`、
`apps/api/lib/public/risk-check.js`）代理到**同一个**后端端点并**原样透传 JSON**：

```js
const response = await proxyToBackend(
  `/api/v1/address/${address}/risk?chain=${resolved.chain}`
);
const data = await response.json().catch(() => null);
if (!response.ok) return sendUpstreamError(res, response, data, 'RISK_CHECK_FAILED', 'Risk check failed');
return res.status(response.status).json(data);
```

后端该端点的响应模型是 `AddressRiskDetailResponse`
（`backend/app/controllers/addresses.py:169-171`）：

```python
@router.get(
    "/{address}/risk",
    response_model=AddressRiskDetailResponse,
```

旧 spec 却给这三条路由声明了**两种互不相同、且都不存在**的 schema
（`RiskCheckResult` 与 `AddressRisk`）。按旧 spec 生成的任何客户端都会解析失败。

### 2.1 真实响应体（`AddressRiskDetailResponse`）

`backend/app/schemas.py:80` `class AddressRiskResponse(BaseResponse):` 与
`backend/app/schemas.py:101` `class AddressRiskDetailResponse(AddressRiskResponse):` 合并后：

| 字段 | 类型 | 证据 |
|---|---|---|
| `id` | UUID | `schemas.py:82` |
| `address` | string | `backend/app/schemas.py:83` |
| `chain` | string（9 选 1） | `schemas.py:84` |
| `risk_score` | number 0..100 | `backend/app/schemas.py:85` |
| `risk_level` | **大写**枚举 | `backend/app/schemas.py:86` + `addresses.py:222` `risk_level=risk_level.value,` |
| `risk_factors` | `RiskFactor[]` | `backend/app/schemas.py:87` / `backend/app/schemas.py:39` |
| `known_address` | boolean | `backend/app/schemas.py:88` |
| `confidence` | number 0..1 \| null | `backend/app/schemas.py:89-91` |
| `status` | string | `backend/app/schemas.py:92` |
| `tags` | string[] | `schemas.py:93` |
| `report_count` | integer | `backend/app/schemas.py:94` |
| `first_seen_at` / `last_updated_at` / `created_at` | date-time \| null | `backend/app/schemas.py:95-97` |
| `transactions_count` | integer | `backend/app/schemas.py:104` |
| `recent_events` | `RiskEvent[]` | `backend/app/schemas.py:105` / `backend/app/schemas.py:105` |

### 2.2 `risk_level` 确为大写（已闭合验证缺口）

`backend/app/models.py:35` `class RiskLevel(str, Enum):` 的成员值为
`LOW / MEDIUM / HIGH / CRITICAL / UNKNOWN`（全大写）；`AddressRisk.risk_level` 是
`Column(String(20), default="LOW")`（`backend/app/models.py:184` 起）。响应取 `risk_level.value`，
而 `RiskEngineService.calculate_address_risk` 的**全部**返回路径都产出枚举实例：

- 空值缓存：`return 0, RiskLevel.UNKNOWN, []`
- 缓存命中：`return (float(cached["score"]), RiskLevel(cached["level"]), [...])`
  （`RiskLevel(...)` 非法值会抛 `ValueError` 被捕获并回退重算）
- 正常计算：`risk_level = RiskLevel.UNKNOWN if not risk_factors else self._calculate_risk_level(total_score)`
- 异常：`raise RiskCalculationException(...)`

因此 `addresses.py:222` 的 `.value` 安全，旧 spec 的 `RiskLevel` 大写枚举**正确**，予以保留。

注：`backend/app/services/risk_engine.py:390` 有一条 `return existing.risk_score, existing.risk_level, [`
返回的是 DB `String` 列的**裸字符串**（无 `.value`）。该类 `RiskEngine` 只被
`backend/tests/test_risk_engine.py:8` 与临时脚本 `backend/_r5_verify.py:63` 引用，
**不在任何请求路径上**（`get_risk_engine` 注入的是 `RiskEngineService`），故不构成线上 500。
## 3. 逐项契约修正

### 3.1 移除的虚构组件（8 个）

`RiskCheckResult`、`AddressRisk`、`RiskScore`、`RiskFlag`、`Entity`、`TransactionStats`、
`AddressType`、`RuleStatus`。前 7 个对应 §1 的死函数；`RuleStatus`（`[active, inactive]`）
在任何 schema 里都没有被 `$ref`，且真实 `Rule` 用的是 `is_active: boolean`。

### 3.2 `ApiError`：删除不存在的 `status` 字段

网关唯一错误出口是 `apps/api/api/_lib/utils.js` 的 `sendError` / `sendUpstreamError`：

```js
function sendError(res, status, code, message, details) {
  const body = { code, message };
  if (details) body.details = details;
  return res.status(status).json(body);
}
```

旧 spec 的 `ApiError` 额外声明了 `status`（HTTP 状态码）——**线上永不出现**。已删除。
429 的 `details.retryAfter` 与 `Retry-After` 响应头已按
`apps/api/api/_middleware/rateLimit.js:216-223` 补齐。

### 3.3 `Rule` / `CreateRuleRequest` / `UpdateRuleRequest`

| 问题 | 旧 spec | 真实 | 依据 |
|---|---|---|---|
| `risk_weight` 上界 | 0..**10** | 写请求 **0..1** | `backend/app/schemas.py:363` `RiskRuleCreate`（`RiskRuleBase.risk_weight: ge=0, le=1`，AUDIT FIX 2026-12-08 P1） |
| `risk_weight` 响应上界 | 0..10 | **无约束** | `backend/app/schemas.py:404` `RiskRuleResponse.risk_weight: Optional[float]`（不重校验，历史行可 >1） |
| `tags` | 必填数组 | `Optional[List[str]]` → 可空 | `backend/app/schemas.py:404` |
| `description` / `condition` / `created_by` / `updated_by` | 非空 | 可空 | 同上 |
| `UpdateRuleRequest.tags` | **缺失** | 存在 | `backend/app/schemas.py:369` `RiskRuleUpdate` |
| `UpdateRuleRequest.status` | **缺失** | 网关别名 `active`/`inactive` → `is_active` | `apps/api/api/v1/rules/[id].js` |
| 可执行规则闸门 | **完全未提** | `name` 必须是 6 个注册策略之一，或 `condition.always_apply=true`，否则 400 `NON_EXECUTABLE_RULE` | `apps/api/api/v1/rules.js` `validateExecutableRule` |
| `GET /v1/rules` 的 `category` / `rule_type` | **缺失** | 网关原样转发 | `apps/api/api/v1/rules.js` |
| `rule_type` 遗留别名 | **未提** | `custom`/`sanctions`/`threat_intelligence`→`PATTERN`，`transaction_monitoring`→`THRESHOLD` | `apps/api/api/v1/rules.js` |

其中「可执行规则闸门」是**最严重的漏项**：按旧 spec 构造的任意 `name`（如 `Block Critical`）
都会在网关被 400 拒绝，而 spec 从未提示这一约束。

### 3.4 参数与鉴权

| 路由 | 问题 | 修正 |
|---|---|---|
| `/v1/risk/check` | 声明了 `amount` 查询参数，但 handler **从不读取** | 删除 |
| `/v1/risk/check` | 缺 `chain`（链名）参数，SDK 实际发送 `?chain=ethereum` | 补 `chain` |
| `/v1/risk/address/{address}` | **完全没有** `chain` / `chainId` 参数，但 handler 两者都读 | 补齐 |
| `/v1/public/risk-check` | `chainId` 声明为 `string`，而 `/v1/risk/check` 声明为 `integer`（同一 `resolveChain`） | 统一为 `integer` + 9 个受支持链 ID 枚举 + `default: 11155111`（**规格变更，见 §7**） |
| `/v1/risk/batch-check` | `includeDetails` 被声明但网关**不转发** | 删除 |
| `/v1/risk/batch-check` | `addresses` 缺 `minItems: 1`（网关要求非空） | 补 `minItems: 1` |
| `/v1/dashboard/*` | 继承根 `security: [BearerAuth, ApiKeyAuth]`，但 `withAdminAuth` **只接受 JWT / cookie**，API Key 一律 401 | 改为 `security: [AdminSession, AccessCookie]` 并新增两个 securityScheme |
| `/v1/auth/{action}`、`/v1/contact` | 继承根 security，但实为 `SCOPE.PUBLIC`（免 key） | 加 `security: []` |
| 全部写操作 | 未声明 1 MiB 网关上限 | 补 413 `PAYLOAD_TOO_LARGE` |
| 全部路由 | 未声明 403 `FORBIDDEN`（CORS 白名单）与 405 | 补齐（405 复用 code `BAD_REQUEST`） |

### 3.5 `BatchRiskCheckResult`

旧 spec 声明 `results: [AddressRisk]`（不存在）且**漏掉 `summary`**。真实形状：

- `backend/app/schemas.py:133` `class BatchRiskCheckResponseModel(BaseResponse):` →
  `{results: List[BatchRiskCheckResultItem], summary: Dict[str, int]}`
- `backend/app/schemas.py:120` `class BatchRiskCheckResultItem(BaseResponse):` →
  `{address, chain, risk_score, risk_level, risk_factors: List[Dict], known_address, confidence, timestamp}`
- 网关 `apps/api/api/v1/risk/batch-check.js` 在全部地址非法时**短路返回**
  `{results: [], errors, failed}`（**无 `summary`**），故 `summary` 不可设为 required。

## 4. 补齐 6 个此前完全未文档化的真实端点

| 路径 | 网关文件 | 后端目标 | 鉴权 |
|---|---|---|---|
| `/v1/dashboard/events` | `api/v1/dashboard/events.js` | `GET /api/v1/dashboard/events` | `withAdminAuth` |
| `/v1/public/stats` | `lib/public/stats.js`（经 `api/v1/public/[action].js`） | `GET /api/v1/public/stats` | `SCOPE.PUBLIC` + 20/min/IP |
| `/v1/auth/{action}` | `api/v1/auth/[action].js` | login / refresh / me / logout | `SCOPE.PUBLIC` |
| `/v1/contact` | `api/v1/contact.js` | `POST /api/v1/contact` | `SCOPE.PUBLIC` + 5/hour/IP |
| `/v1/contact/{id}/receipt` | `api/v1/contact/[id]/receipt.js` | `GET /api/v1/contact/{id}/receipt` | `withAdminAuth` |
| `/risk-sync` | `api/risk-sync.js` | 无（网关本地） | `SCOPE.READ_SYNC`（仅 `RISK_SYNC_API_KEY`） |

六个控制器均已在 `backend/app/main.py` 挂载核实：

```python
app.include_router(auth.router)
app.include_router(addresses.router)
app.include_router(transactions.router)
app.include_router(rules.router)
app.include_router(monitor.router)
app.include_router(contact.router)
app.include_router(dashboard.router)
app.include_router(public.router)
```

其中 `/v1/auth/login` 的响应值得单独记录：网关把后端 `Token` 的
`access_token` / `refresh_token` **从响应体剔除**并改写为 httpOnly cookie，
因此客户端拿到的只有 `{token_type, expires_in}`。旧 spec 完全没有这一层，
任何按「登录返回 token」假设实现的客户端都会读不到 token。
## 5. 顺带修复的两处实证缺陷

### 5.1 P2 —— `GET /v1/rules` 的 `offset` 非 `limit` 整数倍时静默返回错误页

后端 `GET /api/v1/rules/` 只支持 `page` / `page_size`（`backend/app/controllers/rules.py:76-81`），
网关用 `page = floor(offset / limit) + 1` 换算。`offset=30, limit=50` → `page=1` →
**返回第 0..49 行，而调用方要的是第 30..79 行** —— 静默返回错误数据，无任何错误信号。

修复（`apps/api/api/v1/rules.js:53-66`）改为 fail-loud：

```js
const start = Math.max(0, parseInt(offset, 10) || 0);
/* [AUDIT FIX 2026-12-09 P2] offset 必须整除 limit。... */
if (start % count !== 0) {
  return sendError(
    res,
    400,
    'BAD_REQUEST',
    `offset must be a multiple of limit (offset=${start}, limit=${count})`
  );
}
const page = Math.floor(start / count) + 1;
```

### 5.2 P2 —— 批量风险接口降级占位的 `risk_level` 大小写与全站枚举不一致

`backend/app/controllers/addresses.py` 的两条降级路径（批次 deadline 超时、单地址计算失败）
写的是**小写** `"unknown"`，而成功路径走 `risk_level.value`（**大写** `UNKNOWN`）。
同一字段出现两种大小写，客户端按枚举 `switch` 时会漏掉全部降级条目。

修复：两处占位改为 `risk_level="UNKNOWN"`。`summary` 计数逻辑本就同时兼容两种写法
（`if level in ("high", "critical", "HIGH", "CRITICAL")` 等），因此**无行为回归**。

回归核查：`backend/tests/` 下唯一断言 `unknown` 的是
`test_security_remediation.py:92` `test_no_evidence_returns_unknown_not_low`，它断言的是
`level == RiskLevel.UNKNOWN`（引擎层枚举），**不涉及**本控制器字符串，故不受影响。

## 6. 验证（全部实测）

### 6.1 spec 结构校验（`PyYAML`）

```
YAML_OK
BYTES=57542
CRLF=0
REFS_TOTAL=49
REFS_MISSING=0
PATHS=13
SCHEMAS=33
RESPONSES=11
PARAMS=5
SECSCHEMES=4
SCHEMAS_UNUSED=
RESPONSES_UNUSED=
PARAMS_UNUSED=
SECSCHEMES_USED=AccessCookie,AdminSession,ApiKeyAuth,BearerAuth
SECSCHEMES_UNUSED=
OPS=18
OPERATIONID_DUPS=
```

### 6.2 offset 守卫差分探针（`.verify/scratch/probe-rules-offset.cjs`）

```
CASE1_offset30_limit50  status=400 body={"code":"BAD_REQUEST","message":"offset must be a multiple of limit (offset=30, limit=50)"}
CASE2_offset100_limit50 status=503 body={"code":"RULES_REQUEST_FAILED","message":"Gateway signing misconfigured"}
CASE3_offset0_limit50   status=503 body={"code":"RULES_REQUEST_FAILED","message":"Gateway signing misconfigured"}
CASE4_offset7_limit1    status=503 body={"code":"RULES_REQUEST_FAILED","message":"Gateway signing misconfigured"}
```

CASE1 命中新守卫（400）；CASE2/3/4 通过校验并进入代理（503 来自
`HMAC_SECRET` 未配置的 fail-closed 分支，证明校验已放行）。

### 6.3 语法与测试

| 检查 | 结果 |
|---|---|
| `node --check apps/api/api/v1/rules.js` | exit 0 |
| `py_compile backend/app/controllers/addresses.py` | exit 0 |
| `apps/api` 测试（改动前基线） | 16 pass / 0 fail |
| `apps/api` 测试（改动后） | **16 pass / 0 fail** |
| 残留 `risk_level="unknown"` 全仓 grep | **0 命中** |
| 改动文件行尾 | 均为 LF（CRLF=0） |

## 7. 本轮引入的规格变更（需知会）

1. **`/v1/public/risk-check` 的 `chainId` 由 `string` 改为 `integer`**（并加 9 链枚举 +
   `default: 11155111`）。运行时行为**不变**（查询参数在链路上本就是字符串，
   `isValidChainId` 同时接受整数与纯数字字符串），但按旧 spec 生成的强类型客户端
   会看到类型变化。统一为 `integer` 是为了与 `/v1/risk/check` 一致。
2. **`info.version` 由 `1.0.0` 升为 `1.1.0`** —— 契约发生实质性修正（移除 8 个虚构
   schema、新增 6 条路径、修正 3 组请求体），便于下游按版本识别。
3. **删除 `ApiError.status`** —— 该字段线上永不出现。
4. **`/v1/rules` 的 `offset` 现在会对非整数倍返回 400**（此前静默返回错误页）。
   传入整数倍的调用方（正常用法）不受影响。

## 8. 本轮未处理 / 刻意不修

1. **`GET /v1/rules` 的 `offset` 非数字被静默当作 0**（`parseInt(offset, 10) || 0`）。
   未修：属「垃圾输入按默认值处理」，不产生错误数据；本轮只修会产生**错误数据**的换算。
2. **各 handler 的 `catch → 502 PROXY_ERROR` 分支实际不可达**：`proxyToBackend` 在网络
   失败时**返回** 503 Response 而非抛错，因此网络故障一律走 503。spec 已按 503 记录；
   未删除死分支（删除被本机策略禁止，且改动面超出本轮范围）。
3. **`apps/api/api/_lib/utils.js` 的死代码块**（`getPresetAddresses` / `getRiskData` /
   `computeRiskScore` / `buildRiskCheckResult` / `buildAddressRisk` / `httpGet` /
   KV 规则存储）零消费者。删除命令被本机策略拒绝，仅在 spec 层面停止引用。
4. **`backend/app/services/risk_engine.py` 与 `risk_engine_service.py` 并存**：前者仅被
   测试与临时脚本引用，不在请求路径上；本轮不动。

## 9. 阻塞（未变）

1. **合约上线形态待用户决策**（原地升级线上代理 / 全新并行部署 / 先只做角色交接 /
   本轮不做链上写操作）。本轮**未发生任何链上写操作，未部署**。
2. **backend 部署到 Vercel 仍不可行**：Vercel CLI 68.9.0 在**本地预检**阶段再次拒绝
   （`Error: You defined "--token", but its contents are invalid. Must not contain: "-"`），
   未发起任何网络请求；且 `api.vercel.com` 可达性仍未验证。Vercel 令牌只允许字母数字，
   需在 vercel.com/account/tokens 重新签发一枚**不含连字符**的令牌。
3. **删除类 P2/P3 无法执行**：本机安全策略禁止删除命令。
4. **本机无 PostgreSQL** → backend pytest 无法运行，本轮 backend 改动仅做 `py_compile`。
5. **本机无 bash** → shell 脚本只能做结构化检查。

## 10. 本轮改动文件

| 文件 | 改动 |
|---|---|
| `apps/api/openapi.yaml` | 整体重写（20,827 → 57,542 bytes，806 → 1781 行，LF） |
| `apps/api/api/v1/rules.js` | 新增 offset 整数倍守卫（102 → 114 行） |
| `backend/app/controllers/addresses.py` | 两处 `risk_level` 占位改大写 + 注释（525 → 528 行） |

## 11. 顾问复核后的补证与补修（2026-12-09）

### 11.1 补修：`DashboardMetric` 的 `type: 'null'` 在 OpenAPI 3.0.3 中非法

旧 spec（以及本轮重建初版）沿用了：

```yaml
        value:
          oneOf:
            - type: number
            - type: 'null'
```

`type: 'null'` 属于 JSON Schema / OpenAPI **3.1** 语法，在 `openapi: 3.0.3` 下**非法**
（3.0 只支持 `nullable: true`）。已改为 `type: number` + `nullable: true`，
并把 `value` / `change` 何时为 `null` 写进 description。

复验：`YAML_OK / BYTES=58062 / CRLF=0 / REFS_TOTAL=49 / REFS_MISSING=0 / OPS=18`。

### 11.2 四处断言的补证

| 断言 | 结论 | 证据 |
|---|---|---|
| `AddressRiskDetail.status` 只会被写成 `PENDING` | **成立** | `address_repository.py:103-106` `updated_status = existing.status if existing is not None and status is None else status or RiskStatus.PENDING`；两个生产调用方 `risk_engine_service.py:561`（不传 `status`）与 `risk_sync_service.py:379-386`（显式 `status=None`）——创建恒为 `PENDING`，更新保持原值 |
| `DashboardEvent.status` 映射 `EventStatus` | **成立** | `backend/app/models.py:394` `status = Column(ENUM(EventStatus, name="event_status"), default=EventStatus.PENDING)`；`severity` 亦确为 `ENUM(RiskLevel)`（`backend/app/models.py:383`） |
| 批量接口不支持的 `chainId` 由后端返回 400 | **成立** | `backend/app/core/exceptions.py:103,112` `class ValidationException(FidesException)` → `status_code=status.HTTP_400_BAD_REQUEST` |
| 本轮可回滚 | **成立** | `.audit-backup-20261207/apps/api/openapi.yaml` 存在（本机无 git，为唯一回滚源） |

### 11.3 P1 剩余 2 条的精确编号

`findings/29` §3.1 列出 7 条 STILL_PRESENT P1，逐条去向：

| # | 发现 | 状态 |
|---|---|---|
| 1 | `apps/api/openapi.yaml` 契约不符 | **本轮修复** |
| 2 | `packages/sdk/on-chain` ABI 缺 `blockedTokens` / `whitelistedContracts` | 上一轮修复（hardhat 产物重新生成） |
| 3 | `packages/sdk/on-chain` 无法构建 | 上一轮修复（新增 `tsconfig.cjs.json` + `write-esm-pkg.cjs`） |
| 4 | `apps/web` 单测未被 CI 执行 | **仍存** —— 属排除范围（`apps/web` 不在审查范围内） |
| 5 | `apps/subgraph/deploy-sepolia.sh` 假成功 | 上一轮修复（重写并委托共享脚本） |
| 6 | `daily-sanctions-sync.yml` `--ignore-scripts` | 上一轮修复 |
| 7 | `ensureCacheDir` 吞掉 EROFS / ENOENT | **仍存** —— 未修 |

因此 P1 现为 **116 FIXED / 13 PARTIAL / 2 STILL_PRESENT / 1 INVALID**，
剩余 2 条为 **#4（范围外）** 与 **#7（data-sync `ensureCacheDir`）**。
