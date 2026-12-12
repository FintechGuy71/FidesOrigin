# findings/49 —— 审查单元 07 收口（backend 接口层与数据模型）

- 归档日期：2026-12-10
- 原始报告：`AUDIT_2026-12-07/findings/07-backend-controllers-models.md`（717 行，24 条：5 P1 + 12 P2 + 7 P3）
- 审查范围：`backend/app/controllers/*`（8 个 router）、`schemas.py`、`models.py`、`validators.py`、
  `main.py`、`core/exceptions.py`
- 本批只处置 P2/P3（19 条）。5 条 P1 已计入全局 P0/P1 口径，本批不重复定性。
- 本批不做任何链上写操作、不做任何删除操作、不安装任何运行时依赖。

## 一、结论

**19 条 P2/P3：9 条已完全消除 / 2 条部分修复 / 7 条仍存在 / 1 条无需修改。**

- **已完全消除（9 条）**：P2-1、P2-2、P2-4、P2-5、P2-6、P2-12（均为 2026-12-08 批次已修，
  本批只重验）+ P3-1、P3-2（本批修复）+ P2-7（2026-12-11 补修）
- **部分修复（2 条）**：P2-8（items 1&2 已修，item 3 的 CORS 为残余）、P3-7（7 个子项中 3 个已修）
- **仍存在（7 条）**：P2-3、P2-9、P2-10、P2-11、P3-3、P3-4、P3-5
- **无需修改（1 条）**：P3-6（10 条链共用 EVM 正则，`validators.py:27-30` 注释已说明是有意为之）

## 二、逐条定性

| # | 级别 | 条目 | 定性 | 依据 |
|---|---|---|---|---|
| P2-1 | P2 | `ErrorResponse` schema 与实际错误信封形状不符 | **FIXED（2026-12-08）** | `backend/app/schemas.py:492-504` 改为 `code: str` / `message: str` / `error: Dict[str, Any]` |
| P2-2 | P2 | `contact.py` 把提交者邮箱明文写入结构化日志 | **FIXED（2026-12-08）** | `contact.py:204-208` 只记 `email_domain` |
| P2-3 | P2 | `AuditLog` 模型完整定义但全仓零写入点 | **STILL_PRESENT** | 对 `backend/app` grep `AuditLog` 只有 `backend/app/models.py:421`（类定义）与 `:450`（`__repr__`），零实例化 |
| P2-4 | P2 | blockscout 回退路径 `timestamp` 为 null 时抛 TypeError → 500 | **FIXED（2026-12-08）** | `transactions.py:157-159` 改 `tx_data.get("timestamp") or ...` |
| P2-5 | P2 | `list_transactions` 把 `analyzed_at` 填成 `block_timestamp` | **FIXED（2026-12-08）** | `transactions.py:271` `"analyzed_at": tx.analyzed_at` |
| P2-6 | P2 | `list_transactions` 的 `address` 过滤参数未经校验 | **FIXED（2026-12-08）** | `transactions.py:233-234` `if address is not None: address = validate_address(address)` |
| P2-7 | P2 | 通用异常处理只在 `APP_ENV == "production"` 时隐藏内部错误文本 | **FIXED（2026-12-11）** | `backend/app/main.py:216` 改为 `if not settings.DEBUG:`，默认隐藏、仅显式 DEBUG 回显；新增 `backend/tests/test_error_detail_policy.py` 2 个用例 |
| P2-8 | P2 | 中间件顺序导致 429/403 响应缺少安全头与 trace_id | **FIXED（本批，items 1&2）** | 见 §三；item 3（CORS）仍为残余 |
| P2-9 | P2 | `validators.py` 五个校验器为死代码，`validate_page` 本身还缺上限 | **STILL_PRESENT** | 对 `backend/` grep 五个函数只命中 `backend/app/validators.py:125/151/158/170/216` 定义处 |
| P2-10 | P2 | `FidesException.to_dict()` 与 `error_envelope()` 形状不兼容 | **STILL_PRESENT（死代码，无运行时影响）** | `backend/app/core/exceptions.py:85` 仍返回 `{"error": <str>, ...}`；但其唯一生产调用方是 `:94` 的 `to_http_exception`，而后者全仓零调用方 |
| P2-11 | P2 | 后端 `contact` / `public` 端点无端点级限流 | **STILL_PRESENT（需新功能）** | 全局 `rate_limit_middleware` 确实覆盖这两个端点（`backend/app/core/security.py:1027`），但只有每分钟 60 次的全局桶，无端点级更严限额 |
| P2-12 | P2 | `validate_email` 接受空本地部分等畸形地址 | **FIXED（2026-12-08）** | `backend/app/validators.py:194` `_EMAIL_RE = ^[^@\s]+@[^@\s]+\.[^@\s.]+$`，`:194` 长度检查在 `:194` 格式检查之前 |
| P3-1 | P3 | `controllers/__init__.py` 导出表与实际注册不一致 | **FIXED（本批）** | 见 §四 U1 |
| P3-2 | P3 | `rules.py` docstring 与已收紧的 schema 契约不符 | **FIXED（本批）** | 见 §四 U2 |
| P3-3 | P3 | `HealthCheckResponse` schema 与 `/health` 实际响应不符且未被使用 | **STILL_PRESENT** | `backend/app/schemas.py:482-489` 要求 `database`，`main.py:470` 只返回 `{status, version, timestamp}` 且无 `response_model` |
| P3-4 | P3 | `Address` 与 `AddressRisk` 两张表职责重叠且默认值不一致 | **STILL_PRESENT** | `backend/app/models.py:101` / `:175` 两表并存 |
| P3-5 | P3 | 进程级全局状态在多 worker 下按 worker 数放大 | **STILL_PRESENT（部分已文档化）** | `monitor.py:28` `_pending_auth_count`；`auth.py:42-43` 已注明「仅用于开发/单实例场景」 |
| P3-6 | P3 | `CHAIN_ADDRESS_PATTERNS` 的「链特定校验」名义化 | **无需修改** | `backend/app/validators.py:27-30` 注释已说明 10 条链共用 EVM 格式是有意为之 |
| P3-7 | P3 | 其余一致性 / 健壮性小问题（7 个子项） | **3 项 FIXED（本批）/ 4 项 STILL_PRESENT** | 见 §五 |
## 三、P2-8 中间件顺序 —— items 1&2 已修，item 3 为残余

### 3.1 修复前的实测顺序

`Starlette` 的 `add_middleware` 是 **prepend**（后添加者在外层）。用
`.verify/scratch/probe-f49-mw-order.py` 导入 `app.main` 并打印 `app.user_middleware`，
修复前外→内为：

    sql_query_timeout -> ContentSizeLimitMiddleware -> request_signature
      -> csrf_protection -> rate_limit -> request_tracing -> security_headers -> CORSMiddleware

即 `request_tracing` 与 `security_headers` 落在 `rate_limit` / `csrf_protection` /
`request_signature` 的**内层** —— 那三层返回的 429 / 401 / 403 不经过它们：

1. 缺少 `X-Content-Type-Options` / `X-Frame-Options` / `Strict-Transport-Security` 等
   11 个安全响应头（`security.py:1188-1210`）；
2. `request.state.trace_id` 未设置，`general_exception_handler` 里
   `getattr(request.state, "trace_id", "unknown")` 只能拿到 `"unknown"`，排障无法关联。

### 3.2 修复后的实测顺序

把这两个中间件的注册移到 `main.py` 末尾（`sql_query_timeout` 之后），实测外→内变为：

    request_tracing -> security_headers -> sql_query_timeout -> ContentSizeLimitMiddleware
      -> request_signature -> csrf_protection -> rate_limit -> CORSMiddleware

两者都是纯响应装饰器（`security.py:1096-1210`：前者设 `request.state.trace_id` 并加
`X-Request-ID` / `X-Response-Time`，后者只加响应头），外移不改变任何正常路径的行为，
只是让 429 / 401 / 403 / 413 / 504 也带上安全头与 trace_id。

改动前已确认 `backend/tests` 内**没有任何用例断言中间件顺序或安全响应头**
（`trace_id` 的 2 处命中都是 `error_envelope` 的单元测试，与中间件无关）。

### 3.3 残余：CORS 仍在内层

`CORSMiddleware` 仍是最内层，因此 `sql_query_timeout` 的 504 与
`ContentSizeLimitMiddleware` 的 413 依旧**不经过 CORS** —— 浏览器端表现为 CORS 错误而非
504 / 413。把 CORS 也移到最外层会改变 preflight 与 `TrustedHostMiddleware` 400 的处理
顺序，属独立决策，本批未做。

## 四、本批改动

| 编号 | 文件 | 改动 |
|---|---|---|
| U1 | `backend/app/controllers/__init__.py` | 补 `contact_router` / `dashboard_router` / `public_router` 的导入与 `__all__`（P3-1）。`main.py` 本就按模块直接导入并 `include_router` 全部 8 个，故功能此前不受影响 |
| U2 | `backend/app/controllers/rules.py` | `create_rule` docstring 的 `risk_weight (0-10)` → `(0-1，与 schemas.RiskRuleBase 的 ge=0/le=1 一致)`（P3-2）。schema 侧 `backend/app/schemas.py:334` / `:376` 已是 `ge=0, le=1`，按旧文档构造请求会得到 422 |
| U3 | `backend/app/controllers/rules.py` | 4 处 `rule_id: int` → `Annotated[int, Path(le=9223372036854775807)]`（= PG BIGINT 上限），并给 `typing` 补 `Annotated`、给 `fastapi` 补 `Path`（P3-7）。超范围现在返回 422，而不是 Postgres `DataError` 导致的 500 |
| U4 | `backend/app/controllers/auth.py` | `login_success` 日志的 `username=body.username` → `body.username[:16]`，与同文件其余 5 个日志点（`:110` / `:161` / `:182` / `:220` / `:351` / `:362`）一致（P3-7） |
| U5 | `backend/app/controllers/contact.py` | 蜜罐字段 `website` 补 `max_length=255`（P3-7） |
| U6 | `backend/app/main.py` | `security_headers` / `request_tracing` 的注册从中间件块（`:135-147`）移到文件末尾（`sql_query_timeout` 之后），成为最外层（P2-8 items 1&2）；原位置留说明注释 |

## 五、P3-7 的 7 个子项

| 子项 | 定性 | 依据 |
|---|---|---|
| `auth.py` `login_success` 记录完整用户名 | **FIXED（本批 U4）** | `backend/app/controllers/auth.py:468` → `username=body.username[:16]` |
| `schemas.py` `redact_principal` 会把 32 位以上合法用户名误遮蔽为 `***` | **STILL_PRESENT（刻意不改）** | `backend/app/schemas.py:386` `_OPAQUE_TOKEN_PRINCIPAL = ^[A-Za-z0-9_\-]{32,}$`。`:383-385` 已注释这是「宁可误遮蔽用户名也不漏出修复前写入的历史明文 API Key」的取舍；放宽会把历史脏数据重新暴露 |
| `rules.py` `rule_id: int` 无上限 | **FIXED（本批 U3）** | 4 处（`:137` / `:220` / `:268` / `:292`）改 `Annotated[int, Path(le=9223372036854775807)]` |
| `address_repository.py` `get_events` 先 `order_by/limit` 再 `where` | **STILL_PRESENT（仅可读性）** | `address_repository.py:445-447` 主 `where` 已在 `order_by/limit` **之前**；`:452` 的 `severity` 分支追加 `where` 属 SQLAlchemy 合法用法，结果正确 |
| `contact.py` 蜜罐 `website` 无 `max_length` | **FIXED（本批 U5）** | `contact.py:35` → `Field(default="", max_length=255, ...)` |
| `models.py` partial index 用裸字符串 | **STILL_PRESENT** | `backend/app/models.py:158` `postgresql_where="deleted_at IS NULL"`（可运行，非类型安全） |
| `contact.py` `client_ip = request.client.host` | **STILL_PRESENT** | `contact.py:190`；反向代理后拿到的是代理 IP，入库 `ip` 字段无取证价值 |
## 六、验证

| 项 | 结果 |
|---|---|
| backend 全量 pytest（pgserver 临时 PostgreSQL） | **222 passed, 3 skipped, 1 warning in 171.24s**，`PYTEST_EXIT=0`（与 findings/47 / 48 终值一致；6 处改动后无回归） |
| 中间件顺序（修复后实测） | `request_tracing -> security_headers -> sql_query_timeout -> ContentSizeLimitMiddleware -> request_signature -> csrf_protection -> rate_limit -> CORSMiddleware` |
| controller 导出表（修复后实测） | `address_router, auth_router, contact_router, dashboard_router, monitor_router, public_router, rules_router, transaction_router`（8 个） |
| 5 个改动文件行尾 | 全部纯 LF / 无 BOM / 无孤立 CR / 以换行结尾 |

文件尺寸：`controllers/__init__.py` 1,060 B / 26 LF；`rules.py` 10,536 B / 304 LF；
`auth.py` 21,596 B / 553 LF；`contact.py` 10,632 B / 256 LF；`main.py` 18,812 B / 516 LF。

**未验证**：`rule_id` 超范围现在返回 422 这一行为未做端到端断言（现有用例未覆盖超范围 ID）；
CORS 仍在内层，504 / 413 的浏览器端表现未实测。

## 七、需用户知悉

1. **中间件顺序已调整** —— `request_tracing` / `security_headers` 现在是最外层。429 / 401 /
   403 / 413 / 504 响应现在会带上 11 个安全响应头与 `X-Request-ID`。若前端或网关此前依赖
   「错误响应没有这些头」，需要复核。
2. **`rule_id` 超范围现在返回 422**（原为 Postgres `DataError` 导致的 500）。任何依赖 500 的
   客户端需要复核。
3. **`controllers/__init__.py` 现在导入全部 8 个 router** —— 包导入时会把 `contact` /
   `dashboard` / `public` 一并加载（`main.py` 本就全部导入，无新增成本）。

## 八、新增待决策（10 项）

1. **P2-3 `AuditLog` 是否落库** —— 规则增删改与管理员登录/登出目前只有结构化日志，没有
   数据库级审计轨迹；`AuditAction` 枚举（CREATE/UPDATE/DELETE/LOGIN/LOGOUT/EXPORT）从未使用。
   属新增功能。
2. **P2-7 非生产环境的异常详情策略** —— **已闭环（2026-12-11）**。原按 `not is_production` 判定，而 `APP_ENV` 默认就是 `development`，因此未设置 `APP_ENV` 的 staging / preview / 灰度环境默认回显 `str(exc)`。改为显式 opt-in：`backend/app/main.py:216` 的 `if not settings.DEBUG:`，默认隐藏，只有 `DEBUG=true` 才回显。复用已有 `DEBUG` 开关（默认 `False`）而不新增配置项，避免给 `config.py` 加行导致 20 余条归档引用位移。新增 2 个用例，backend 全量 260 passed。
3. **P2-8 item 3：CORS 是否也移到最外层** —— 否则 504 / 413 在浏览器端表现为 CORS 错误。
4. **P2-9 五个死校验器**（`validate_risk_score` / `validate_page` / `validate_page_size` /
   `sanitize_string` / `validate_api_key`）—— 删除（本机安全策略禁止删除命令）/ 在控制器中
   真正调用 / 标注为未使用。
5. **P2-10 `to_dict()` 形状** —— **已定性为死代码，2026-12-11 决定不动**。核实结果：`FidesException.to_dict()` 的唯一生产调用方是 `to_http_exception()`，而后者全仓零调用方（只有 `exceptions.py:94` 的定义），因此形状不兼容在运行时没有任何影响。

   **原报告有误**：它称改成 `error_envelope` 形状会影响 `tests/test_lock_and_queue.py:191`，但那一处调的是消息信封类的 `to_dict()`，与 `FidesException` 无关；真正会被影响的只有 `tests/test_p2p3_fixes.py:136`。

   唯一正确的修法是删除这对死代码，而删除被本机安全策略禁止。为死代码改动既有测试语义不值得，故保留现状并在此记录。
6. **P2-11 `contact` / `public` 端点级限流** —— **2026-12-11 决定：本轮不实现，需新功能**。

   先更正范围：全局 `rate_limit_middleware` **确实覆盖**这两个端点（按客户端 IP，每分钟 60 次），并非「无限流」。真正的缺口是它比网关的 5 次/小时宽松得多，而 `api.fidesorigin.com` 在 `TrustedHostMiddleware` 白名单里可被直连。

   实现障碍：`RateLimiter.is_allowed` 的 `limit` 参数是**每分钟**限额（`backend/app/core/security.py:725` 的注释明确写「可选的自定义每分钟限额」），无法表达小时级窗口。用每分钟近似会两头不讨好——设太严会挡掉正常联系表单提交，设太松又闭不上缺口。

   正确做法是给限流器加窗口化支持（按端点配置窗口长度与配额），属新功能而非缺陷修复，需产品确认配额值。
7. **P3-3 `HealthCheckResponse`** —— 删除（本机禁止）/ 让 `/health` 真正返回 `database` 与
   `services`。
8. **P3-4 `Address` 与 `AddressRisk` 合并** —— 长期应合并为单表；短期至少统一 `risk_level`
   的类型与默认值。
9. **P3-5 `_pending_auth_count` 是否改用 Redis 计数** —— 多 worker 下待认证 WebSocket 上限
   实际为 `100 x N`。
10. **P3-7 剩余 4 项**：`redact_principal` 的误遮蔽取舍、partial index 裸字符串、
    `contact.py` 的 `client_ip` 未解析 `X-Forwarded-For`、`get_events` 的 `where` 追加顺序
    （仅可读性）。

## 九、全局计数

`findings/06-25` 的 P2/P3 共 **319 条**。本批前累计逐条核实 **182 条**（§32）。本批补上
findings/07 的 **19 条**（12 P2 + 7 P3）：

- 累计逐条核实：**182 + 19 = 201 条**
- 剩余未逐条核实：**319 - 201 = 118 条**
- 剩余未核实单元：**8 个** —— 08(18) / 11(15) / 12(9) / 15(13) / 16(17) / 17(16) / 18(14) /
  23(16)
