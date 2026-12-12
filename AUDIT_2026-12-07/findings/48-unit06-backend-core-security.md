# findings/48 —— 审查单元 06 收口（backend 核心与安全）

- 归档日期：2026-12-10
- 原始报告：`AUDIT_2026-12-07/findings/06-backend-core-security.md`（596 行，19 条：2 P0 + 3 P1 + 10 P2 + 4 P3）
- 审查范围：`backend/app/core/{security,message_queue,lock_manager,di,logging,exceptions,middleware,__init__}.py`、
  `backend/app/{main,config,database,__init__}.py`（12 个文件）
- 本批只处置 P2/P3（14 条）。2 条 P0 与 3 条 P1 已计入全局 P0/P1 口径，本批不重复定性。
- 本批不做任何链上写操作、不做任何删除操作、不安装任何运行时依赖。

## 一、结论

**14 条 P2/P3：12 FIXED / 1 PARTIAL / 1 PARTIAL（其中「双 response-start」判定为不成立）。**

12 条 FIXED 全部是 2026-12-08 批次已修，本批只做重验、**未改动**。

## 二、逐条定性

| # | 级别 | 条目 | 定性 | 依据 |
|---|---|---|---|---|
| 1 | P2 | per-API-key 配额在 Redis 不可用时失效（每次请求 new `RateLimiter()`） | **FIXED** | `security.py:925-929` 改用共享单例 `get_rate_limiter()`，带 `[AUDIT FIX 2026-12-08 P2]` 注释 |
| 2 | P2 | DI shutdown 从不关闭模块级 lock / message-queue 单例 | **FIXED** | `di.py` shutdown 无条件 `await reset_lock_manager()` / `await reset_message_queue()` |
| 3 | P2 | `RATE_LIMIT_ENABLED` / `HMAC_ENABLED` 死配置 | **FIXED** | `security.py:545` 读 `get_settings().HMAC_ENABLED`；`:1041` 读 `_settings.RATE_LIMIT_ENABLED` |
| 4 | P2 | `DATABASE_URL_SYNC_VALUE` 被静默忽略 | **FIXED** | `config.py:104` 改 `AliasChoices("DATABASE_URL_SYNC", "DATABASE_URL_SYNC_VALUE")` + `populate_by_name=True`；`.env.example` 已无该变量（findings/10 的 T2） |
| 5 | P2 | 消息队列消费组永不重建（NOGROUP） | **FIXED** | `message_queue.py:490-503` 捕获 `redis.ResponseError` 且 `"NOGROUP" in str(exc)` 时调 `_ensure_consumer_group()` |
| 6 | P2 | 请求签名无 nonce，可重放 5 分钟 | **FIXED** | `security.py:438-448` nonce 纳入签名串；`:497-529` `_claim_request_nonce()` Redis 去重；`:611-613` 重放拒绝 |
| 7 | P2 | CSRF cookie 只在安全方法下发、恒 `Secure`、`rotate_csrf_token()` 从不调用 | **PARTIAL** | 见 §三 |
| 8 | P2 | 生产错误响应仍回显原始异常 message | **FIXED** | `backend/app/main.py:182-184` `message = exc.message if not is_production else "Request failed"` |
| 9 | P2 | 规则写端点只需「任意已认证主体」（权限倒挂） | **FIXED** | `rules.py` 4 个写端点（POST `/`、PATCH/DELETE `/{rule_id}`、POST `/{rule_id}/toggle`）全部改 `Depends(get_current_admin_user)`；`security.py:46` `TokenData.role` 去掉默认 `admin` |
| 10 | P2 | `sql_query_timeout` 取消请求后写 504，可能产生第二个 response-start | **PARTIAL（一部分不成立）** | 见 §四 |
| 11 | P3 | CORS 生产过滤读 `os.environ` 而非已解析设置 | **FIXED** | `config.py:217-228` 新增 `_apply_production_cors_rules` model_validator，改用 `self.APP_ENV` |
| 12 | P3 | `X-RateLimit-Remaining` 取 L1 缓存计数，陈旧 60s | **FIXED** | `security.py:835` `count = await cache.redis.get(cache_key)` 绕开 L1 |
| 13 | P3 | `ContentSizeLimitMiddleware` 靠子串匹配分类且不跟踪响应是否已开始 | **FIXED** | `backend/app/main.py:283` 专用异常 `_RequestBodyTooLarge`；`:344` `response_started` 标志；`:375-377` `except _RequestBodyTooLarge: if response_started: return` |
| 14 | P3 | `validate_security()` 在 `init_db()` / `init_container()` 之后才跑 | **FIXED** | `backend/app/main.py:48-53` `settings.validate_security()` 前置到 `init_db()` / `init_container()` 之前 |
## 三、第 7 条（CSRF）—— PARTIAL 的边界

已修部分（`security.py:338` 与 `:372`，两处 `set_cookie`）：

    secure=_settings.is_production or request.url.scheme == "https",

原实现恒 `secure=True`，浏览器在纯 HTTP 下根本不保存该 Cookie → 非 TLS 部署的 cookie
模式写请求恒 401。**该影响已消除。**

未修部分：

- `rotate_csrf_token()`（`security.py:322`）**全仓零调用方** —— 对整个 `backend/` grep
  只命中定义本身。登录处理器 `auth.py:383 async def login(body: LoginRequest)` 不接收
  `Request` / `Response`，因此无法旋转。
- CSRF cookie 的 `max_age=86400` 不会刷新（`security.py:340`、`:374`）。

**本批不改**，理由：`csrf_protection_middleware` 的 docstring（`security.py:345-347`）明确
写着 `[HIGH Fix #2] 使用会话级 CSRF Token，不在每个请求后旋转，避免并发请求导致的 Token
竞态失效` —— 「不旋转」是**已记录的设计决策**。在登录时旋转会改变所有现有客户端的行为
（客户端若已缓存旧 token，下一次写请求会 401），属产品行为变更，需用户拍板。

残余影响评估：token 由首个安全方法请求铸造、登录后不旋转，因此登录前铸造的 token 在
登录后继续有效；24h `max_age` 到期后，下一个 GET 会重新铸造（中间件
`if not request.cookies.get(CSRF_TOKEN_COOKIE)`），故不会永久失效。

## 四、第 10 条（sql_query_timeout）—— 一半不成立

### 4.1 「双 response-start」判定为不成立

原报告（Confidence: suspicious）称 `asyncio.wait_for` 取消 `call_next` 后再返回 504，会在
同一连接上产生第二个 `http.response.start`。已对当前依赖实测核实，**不成立**：

- `sql_query_timeout` 由 `@app.middleware("http")` 注册，即 Starlette 的 `BaseHTTPMiddleware`。
- Starlette **1.10.0**（`backend/.venv/Lib/site-packages/starlette/__init__.py:1`）
  `starlette/middleware/base.py`：
  - `:132-137` 下游 `send` 被包成 `send_no_error`，写入 `send_stream`
    （`anyio.create_memory_object_stream`，`:200`），**不直接写外层 send**；
  - `:112-198` `call_next` 从 `recv_stream` 读出 `http.response.start` 并构造
    `_StreamingResponse` 返回；
  - `:203-204` 真实 `send` 只在 `await self.dispatch_func(request, call_next)`
    **返回之后**才被调用（`await response(scope, wrapped_receive, send)`）。
- 因此 `wait_for` 取消 `call_next` 时，下游的 `http.response.start` 仍停在内存流里，随
  `call_next` 的 task group 一起被丢弃，**不会外发**；随后 504 的 `http.response.start`
  是本次连接上的第一个、也是唯一一个。

### 4.2 仍然成立的部分：超时覆盖整个请求，而非只覆盖 SQL

`main.py:429-432`：

    query_timeout = settings.QUERY_TIMEOUT_SECONDS
    ...
    response = await asyncio.wait_for(call_next(request), timeout=query_timeout)

覆盖的是整个下游请求（路由 + 仓储 + 出站 Blockscout 调用）。函数名 `sql_query_timeout`、
docstring 与配置项名 `QUERY_TIMEOUT_SECONDS` 都写「SQL 查询」，运维据此调小会连带截断
非 DB 的工作。

**本批只更正文档、不改行为**（改后 docstring 见 `main.py:408-425`）：整请求超时是更外层的
安全网；若真要只约束 SQL，应在仓储 / 会话层设 `statement_timeout`，而不是缩小这里的范围
（那会让请求失去整体上限）。函数名保持 `sql_query_timeout`（全仓仅定义处一处引用，
`@app.middleware("http")` 用函数对象注册），避免无谓改动。
## 五、本批改动

| 编号 | 文件 | 改动 |
|---|---|---|
| U1 | `backend/app/main.py` | `sql_query_timeout` 的 docstring 由 `"""SQL 查询超时中间件"""` 更正为说明真实作用域（整请求，覆盖路由 + 仓储 + 出站 Blockscout 调用），并记录「双 response-start 不成立」的 Starlette 1.10.0 源码依据。**行为零变更**（`backend/app/main.py:408-425`） |

## 六、验证

| 项 | 结果 |
|---|---|
| `rotate_csrf_token` 全仓引用 | `backend/` 内仅 `security.py:322` 定义处，**零调用方** |
| `sql_query_timeout` 全仓引用 | `backend/` 内仅 `main.py` 定义处，**无测试依赖**（故改文档不影响任何用例） |
| Starlette 版本 | `backend/.venv/Lib/site-packages/starlette/__init__.py:1` `__version__ = "1.10.0"` |
| 第 10 条的源码依据 | `starlette/middleware/base.py:112-198`（call_next 缓冲）+ `:200`（memory object stream）+ `:203-204`（dispatch_func 返回后才真实 send） |
| backend 全量 pytest（pgserver 临时 PostgreSQL） | **222 passed, 3 skipped, 1 warning in 171.16s**，`PYTEST_EXIT=0`（与 findings/47 终值一致；本批 U1 为纯 docstring 改动，行为零变更） |
| `backend/app/main.py` 行尾 | 17,700 B / 500 LF，无 BOM / 无 CRLF / 无孤立 CR / 以换行结尾 |

## 七、需用户知悉

1. **`sql_query_timeout` 的实际作用域是整请求** —— 若此前按「只约束 SQL」的理解调过
   `QUERY_TIMEOUT_SECONDS`，非 DB 的工作（尤其出站 Blockscout 调用）也会被截断。本批只更正
   文档，未改行为。
2. **CSRF token 登录后不旋转** —— 属已记录的设计决策（`[HIGH Fix #2]`），本批未改。

## 八、新增待决策

1. **`rotate_csrf_token()` 是否接线到登录** —— 接线会改变所有现有客户端行为（已缓存旧 token
   的客户端下一次写请求会 401），且与 `[HIGH Fix #2]` 的「会话级、不旋转」设计决策冲突。
   选项：接线并同步更新 SDK / 前端；保持现状并标注该函数未使用；删除该函数（本机安全策略
   禁止删除命令）。
2. **CSRF cookie 的 24h `max_age` 是否改为滑动续期** —— 当前到期后由下一个 GET 重新铸造，
   影响有限。

## 九、全局计数

`findings/06-25` 的 P2/P3 共 **319 条**。本批前累计逐条核实 **168 条**（§31）。本批补上
findings/06 的 **14 条**（10 P2 + 4 P3）：

- 累计逐条核实：**168 + 14 = 182 条**
- 剩余未逐条核实：**319 - 182 = 137 条**
- 剩余未核实单元：**9 个** —— 07(19) / 08(18) / 11(15) / 12(9) / 15(13) / 16(17) / 17(16) /
  18(14) / 23(16)
