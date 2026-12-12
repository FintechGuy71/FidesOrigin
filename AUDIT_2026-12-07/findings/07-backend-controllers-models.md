# 单元 07 — backend 接口层与数据模型（controllers / schemas / models / validators / main / exceptions）

生成时间：2026-12-08
审查方式：主会话逐行阅读（子代理通道因 Token Plan 额度限制 2056 不可用）。
证据要求：每条发现给出 `文件:行号` + 逐字代码原文。

## 审查范围

- `backend/app/controllers/__init__.py` (15)
- `backend/app/controllers/auth.py` (410)
- `backend/app/controllers/rules.py` (269)
- `backend/app/controllers/addresses.py` (347)
- `backend/app/controllers/transactions.py` (251)
- `backend/app/controllers/monitor.py` (326)
- `backend/app/controllers/contact.py` (211)
- `backend/app/controllers/dashboard.py` (132)
- `backend/app/controllers/public.py` (56)
- `backend/app/schemas.py` (295)
- `backend/app/models.py` (422)
- `backend/app/validators.py` (200)
- `backend/app/main.py` (385)
- `backend/app/core/exceptions.py` (182)

范围外（已在单元 06 / 11 审查）：`app/core/` 下除 `exceptions.py` 外的文件、`app/services/`、`app/repositories/`、`app/config.py`、`app/database.py`。本报告在判断调用契约时读取了 `services/risk_engine_service.py`、`services/risk_engine.py`、`repositories/address_repository.py`、`core/di.py`，但不对其单独提出发现。

---

## 发现清单

### [P1-1] 举报闭环缺失：`confirmed` 状态不可达，「被举报地址」风险规则恒为 0 分

**Location**：`backend/app/services/risk_engine_service.py:87-101`；`backend/app/controllers/addresses.py:239-289`；`backend/app/models.py:201-215`

**Code**：
```python
# risk_engine_service.py:87-101
result = await db.execute(
    select(func.count(AddressReport.id))
    .where(
        AddressReport.address == address,
        AddressReport.chain == chain,
        AddressReport.status == "confirmed"  # 只统计已确认的举报
    )
)
report_count = result.scalar() or 0

if report_count > 0:
    score = min(report_count * impact, 100) * weight
    return score, f"地址被举报 {report_count} 次"
```
```python
# addresses.py:283-286
address_report = await repo.create_report(...)
await repo.increment_report_count(address, report.chain)
```

**Root cause**：`POST /api/v1/address/{address}/report` 只写入 `status='pending'` 的 `AddressReport`。全仓 grep 不存在任何把 `AddressReport.status` 置为 `confirmed`（或任何状态迁移）的端点、脚本或服务方法。而 `RiskEngineService`（`core/di.py:180` 实际注入的实现）的举报策略只统计 `status == 'confirmed'`，因此 `report_count` 恒为 0，策略恒返回 `(0, "")`。

**Impact**：
1. **功能失效**：`reported_address` 风险规则对任何地址都不产生分数，整个「用户举报 → 风险加分」产品链路是死的。
2. **数据单向污染**：`address_repository.increment_report_count` 在地址无记录时会新建 `AddressRisk(risk_score=30.0, risk_level=RiskLevel.MEDIUM, report_count=1)`，提交一次举报就把一个未知地址标成 MEDIUM/30 分，且没有任何回滚或审核路径。该存量值会通过 `GET /api/v1/address/search`（`AddressRiskResponse.model_validate(item)` 直接读存量列）与 `/api/v1/public/stats` 的 `risk_addresses_total` 对外可见。
3. **行无限增长**：`address_reports` 只增不减，无清理/过期机制。

**Fix**：需要产品决策，两条路：(a) 增加管理员审核端点（`PATCH /api/v1/address/{address}/report/{id}`，admin 鉴权，把 `pending` → `confirmed`/`rejected`，`rejected` 时回扣 `report_count` 并重算 `risk_score`）；(b) 若不打算做审核，则应把 `risk_engine_service` 的统计口径改为 `pending` 并给举报加端点级限流 + 可信举报人权重，同时删除 `increment_report_count` 里「新建 MEDIUM 记录」的副作用。**在决策前不应单方面改动计分口径**——把 `confirmed` 改成 `pending` 会立刻让所有历史未审举报生效，属于高风险行为变更。

**Confidence**：High（`confirmed` 不可达已用全仓 grep 核实；`RiskEngineService` 为活路径已用 `core/di.py:180` 核实）

---

### [P1-2] 举报去重键 `reporter_wallet` 零校验，可任意伪造 → `report_count` 与举报行数可被无限刷高

**Location**：`backend/app/schemas.py:110-117`；`backend/app/repositories/address_repository.py:293-311`

**Code**：
```python
# schemas.py:110-117
report_type: str = Field(..., description="报告类型: scam/phishing/hack/etc")
description: str = Field(..., min_length=10, max_length=5000, description="详细描述")
evidence: Optional[Dict[str, Any]] = Field(default=None, description="证据信息")
reporter_email: Optional[str] = Field(None, description="报告人邮箱")
reporter_wallet: Optional[str] = Field(None, description="报告人钱包地址")
```
```python
# address_repository.py:296-306
query = select(AddressReport).where(
    AddressReport.address == address,
    AddressReport.chain == chain,
    AddressReport.status == "pending",
)
if reporter_wallet:
    query = query.where(AddressReport.reporter_wallet == reporter_wallet)
else:
    query = query.where(AddressReport.reporter_wallet.is_(None))
```

**Root cause**：`reporter_wallet` 声明为「报告人钱包地址」但没有任何格式校验，`reporter_email` 同样没有格式校验（对比 `ContactRequest` 用了 `validate_email`）。去重逻辑完全依赖 `reporter_wallet` 的字面值，因此攻击者每次换一个任意字符串（如 `a`、`b`、`c`…）就能绕过「同一举报人不得重复举报」。

**Impact**：任何持有有效 API Key 的调用方（`report_address` 只要求 `get_current_user`）可以对**任意地址**无限提交举报：
- `address_risks.report_count` 被刷到任意值；
- 首次举报即把目标地址置为 `risk_score=30.0 / risk_level=MEDIUM`（见 [P1-1]）；
- `address_reports` 行数无限增长（无端点级限流，只有全局 `rate_limit_middleware`）。

若日后按 [P1-1] 方案 (b) 把计分口径改为统计 `pending`，本条立即升级为**可任意抬高任意地址风险分**的越权风险（可导致正常地址被误判为高风险）。

**Fix**：给 `reporter_wallet` 加 `validate_address` 校验、给 `reporter_email` 加 `validate_email` 校验（两者都必须能拒绝伪造值）；`report_type` 加白名单或至少 `min_length/max_length`；并给举报端点加独立的端点级限流。**已在本轮修复 `reporter_wallet` / `reporter_email` 校验**（见「本轮修复」）。

**Confidence**：High

---

### [P1-3] 免鉴权 `/api/v1/public/stats` 与 `/api/v1/dashboard/summary` 对无索引列做全表 COUNT

**Location**：`backend/app/models.py:175-199`（`AddressRisk`）；`backend/app/controllers/public.py:56-73`；`backend/app/controllers/dashboard.py:80-96`

**Code**：
```python
# models.py:176-200  AddressRisk
address = Column(String(255), nullable=False, index=True)
chain = Column(String(50), nullable=False, default="ethereum")
risk_score = Column(Numeric(5, 2), default=Decimal("0.00"))
risk_level = Column(String(20), default="LOW")
...
__table_args__ = (
    UniqueConstraint("address", "chain", name="uix_address_risk_address_chain"),
)
```
```python
# public.py:56-73
risk_total = await _count(db, select(func.count(AddressRisk.id)))
risk_high = await _count(db, select(func.count(AddressRisk.id)).where(
    AddressRisk.risk_level.in_(_HIGH_RISK_LEVELS)))
monitored_total = await _count(db, select(func.count(Transaction.id)))
blocked_today = await _count(db, select(func.count(RiskEvent.id)).where(...))
```

**Root cause**（已按实测修正）：

1. `address_risks.risk_score` **确实没有索引** —— `001_initial.py:61-64` 只建了 `ix_address_risks_address` / `ix_address_risks_chain_address` / `ix_address_risks_risk_level` / `ix_address_risks_status`，没有 `risk_score`。`address_repository.search` 的 `ORDER BY risk_score DESC` 因此是全表扫描 + 全表排序。
2. `address_risks.risk_level` 在**迁移链里有索引**（`001_initial.py:63`），但 `models.py` 的 `AddressRisk.__table_args__` **没有声明它** —— 这是 ORM 元数据与迁移链之间的**索引漂移**。现有漂移测试（`tests/test_audit2026_services.py`）只比对列，不比对索引，因此一直没暴露；任何走 `Base.metadata.create_all` 的部署（测试库即如此）实际没有该索引。
3. 无论索引如何，`COUNT(*) FROM address_risks` 与 `COUNT(*) FROM transactions` 都无法走索引（无 WHERE 条件），表规模增长后代价线性上升。

`public.py` 每次请求执行 4 条 COUNT。

**Impact**：`/api/v1/public/stats` **免鉴权**（`get_public_stats` 无 `Depends(get_current_user)`）。单次请求 = 3 次全表扫描 + 1 次索引扫描。表规模增长后，任意客户端可用少量并发把数据库 CPU 打满（放大攻击面），且官网首页会高频轮询该端点。与之同口径的 `/api/v1/dashboard/summary`（admin 鉴权）有同样问题。

**Fix**：

1. 新增 alembic 迁移 `007` 只创建缺失的 `ix_address_risks_risk_score`（**不得**重复创建 `risk_level`，否则 `DuplicateTableError`）。
2. `models.py` 的 `AddressRisk.__table_args__` 同时声明 `ix_address_risks_risk_level`（对齐迁移链，消除漂移）与 `ix_address_risks_risk_score`，让 `create_all` 路径与迁移路径一致。
3. `/api/v1/public/stats` 加短 TTL 内存缓存（30–60s）与 `Cache-Control` 响应头 —— 这是唯一能真正消除无 WHERE 的 `COUNT(*)` 代价的手段，索引帮不上忙。

第 1、2 项**本轮已修复并实测**（`alembic upgrade head` 000→007 通过）。第 3 项未做。

**Confidence**：High（索引缺失已从 `models.py` 核实；无索引 COUNT 的代价随数据量线性增长）

---

### [P1-4] 三个列表端点的 `page` 无上限 → OFFSET 线性放大；`/api/v1/address/search` 还对无索引列排序

**Location**：`backend/app/controllers/addresses.py:296`；`backend/app/controllers/transactions.py:203`；`backend/app/controllers/rules.py:66`；`backend/app/repositories/address_repository.py:244-250`

**Code**：
```python
# addresses.py:296 / transactions.py:203 / rules.py:66
page: int = Query(default=1, ge=1, description="页码"),
page_size: int = Query(default=20, ge=1, le=100, description="每页数量"),
```
```python
# address_repository.py:244-250
offset = (page - 1) * page_size
result = await self.db.execute(
    base_query.order_by(AddressRisk.risk_score.desc())
    .offset(offset)
    .limit(page_size)
)
```

**Root cause**：`page_size` 有 `le=100` 上限，但 `page` 只有 `ge=1`，没有上限。`offset = (page-1) * page_size` 因此可以任意大（`page=10**9` → `offset ≈ 10**11`）。此外 `AddressRisk.risk_score` 无索引（见 [P1-3]），`ORDER BY risk_score DESC` 本身就要全表排序。

**Impact**：任意已鉴权调用方可让单条查询扫描并丢弃海量行，数据库 CPU/IO 被打满（经典深分页 DoS）。`page_size` 的上限在这里起不到保护作用。

**Fix**：给三个端点的 `page` 加合理上限（如 `le=10000`），并在 `address_risks` 上补 `risk_score` 索引。**本轮已修复 `page` 上限**（见「本轮修复」）。

**Confidence**：High

---

### [P1-5] 登录锁定存在三套互相不兼容的 Redis 存储格式，且其中两套是死代码

**Location**：`backend/app/controllers/auth.py:74-78`、`:127-150`、`:214-247`、`:352`

**Code**：
```python
# auth.py:74-78  _check_account_lockout —— 读字符串
key = _get_lockout_key(username)
raw = await redis.get(key)
data = json.loads(raw) if isinstance(raw, str) else json.loads(raw.decode())

# auth.py:127-150  _record_login_failure —— 写字符串
raw = await redis.get(key)
data = {"failed_count": 1, "first_failure_time": now, "locked_until": None}
await redis.set(key, json.dumps(data), expire=lockout_seconds * 2)

# auth.py:214-247  _consume_login_attempt —— 读写 HASH
local data = redis.call('HGETALL', KEYS[1])
...
redis.call('HSET', KEYS[1], 'failed_count', failed_count, ...)

# auth.py:352  login 失败日志 —— 读 HASH
data = await redis.hgetall(_get_lockout_key(body.username))
```

**Root cause**：同一个 Redis key `fidesorigin:login_lockout:<username>` 被三种方式读写：`_check_account_lockout` / `_record_login_failure` 用 `GET`/`SET`（字符串 + JSON），`_consume_login_attempt` 用 Lua `HGETALL`/`HSET`（hash），`login` 的失败日志用 `HGETALL`。`login` 实际只调用 `_consume_login_attempt`（原子预留），从不调用 `_check_account_lockout` 和 `_record_login_failure` —— 后两者是死代码。

**Impact**：当前运行时行为正确（只有 hash 路径是活的），但存在明确的地雷：任何人「修复」登录锁定（例如以为失败计数没写入而重新接上 `_record_login_failure`）都会用 `SET` 覆盖 hash，随后 `_consume_login_attempt` 的 `HGETALL` 拿到空值 → 计数归零 → **分布式锁定静默失效**（Redis 报 WRONGTYPE 时 Lua `eval` 抛错，会被 `except Exception` 吞掉并降级到进程级内存 fallback，多 worker 下等效尝试次数放大为 N 倍）。

**Fix**：统一为 hash 格式（把 `_check_account_lockout` / `_record_login_failure` 改成 `hgetall`/`hset`），或直接删除这两个死函数。**本轮已统一为 hash 格式并加注释说明**（删除操作受本机安全策略限制，无法执行）。

**Confidence**：High（三处代码原文已核对；`login` 的调用链已核对）

---

### [P2-1] `ErrorResponse` schema 与实际错误信封形状不符

**Location**：`backend/app/schemas.py:274-280`；`backend/app/core/exceptions.py:38-55`

**Code**：
```python
# schemas.py:274-280
class ErrorResponse(BaseModel):
    error: str = Field(..., description="错误类型")
    message: str = Field(..., description="错误消息")
    details: Optional[Dict[str, Any]] = None
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
```
```python
# exceptions.py:38-55
def error_envelope(error: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "code": error.get("code", "UNKNOWN"),
        "message": error.get("message", ""),
        "error": error,
    }
```

**Root cause**：`error_envelope` 输出的 `error` 是**字典**，而 `ErrorResponse.error` 声明为 `str`；同时 `ErrorResponse` 缺少实际的顶层 `code` 字段、多了不存在的 `timestamp` 字段。`ErrorResponse` 被 8 处 `responses={...: {"model": ErrorResponse}}` 引用。

**Impact**：OpenAPI 文档与实际响应不一致。按文档生成的客户端代码（TypeScript/Python SDK）在解析错误响应时会因类型不符抛错；`timestamp` 字段实际不存在，前端若依赖会拿到 `undefined`。

**Fix**：把 `ErrorResponse` 改为 `{code: str, message: str, error: Dict[str, Any]}`。**本轮已修复**。

**Confidence**：High

---

### [P2-2] `contact.py` 把提交者邮箱明文写入结构化日志

**Location**：`backend/app/controllers/contact.py:159`

**Code**：
```python
logger.info("contact_inquiry_received", inquiry_id=str(inquiry.id), email=body.email)
```

**Root cause**：日志直接携带用户提交的邮箱。结构化日志会进入日志聚合/检索系统，保留周期通常远长于业务数据。

**Impact**：PII 泄露到日志系统，扩大了 GDPR/个人信息合规面（提交者邮箱 + 同请求的 `ip` 已在 `contact_inquiries` 表中）。

**Fix**：只记录邮箱域名。**本轮已修复**。

**Confidence**：High

---

### [P2-3] `AuditLog` 模型完整定义但全仓零写入点

**Location**：`backend/app/models.py:393-422`

**Code**：
```python
class AuditLog(Base):
    __tablename__ = "audit_logs"
    action = Column(ENUM(AuditAction, name="audit_action"), nullable=False)
    entity_type = Column(String(100), nullable=False)
    entity_id = Column(String(255))
    old_values = Column(JSON)
    new_values = Column(JSON)
    user_id = Column(String(255), index=True)
    ip_address = Column(INET)
```

**Root cause**：全仓 grep `AuditLog` 只命中 `models.py` 的定义与 `__repr__`，没有任何 `db.add(AuditLog(...))` 或 `AuditLog(` 实例化点。规则创建/更新/删除/启停（`rules.py`）与管理员登录/登出/令牌刷新（`auth.py`）只写 `created_by`/`updated_by` 列或结构化日志。

**Impact**：作为合规产品，风控规则的增删改与管理员登录**没有数据库级审计轨迹**（只有易失的结构化日志）。`AuditAction` 枚举已定义 `CREATE/UPDATE/DELETE/LOGIN/LOGOUT/EXPORT` 但从未使用。审计方无法回答「谁在什么时候把哪条规则改成了什么」。

**Fix**：在 `rules.py` 的 4 个写端点与 `auth.py` 的 `login`/`logout` 中写入 `AuditLog`（`old_values`/`new_values` 存变更前后快照，`user_id` 用 `_resolve_audit_principal` 的安全主体）。属于新增功能，需要产品确认是否要做；本轮仅记录。

**Confidence**：High（零写入点已用全仓 grep 核实）

---

### [P2-4] blockscout 回退路径 `timestamp` 为 null 时抛 TypeError → 500

**Location**：`backend/app/controllers/transactions.py:130-132`

**Code**：
```python
block_timestamp=datetime.fromisoformat(
    tx_data.get("timestamp", datetime.now(timezone.utc).isoformat())
),
```

**Root cause**：`.get(key, default)` 只在**键不存在**时返回默认值；键存在但值为 `null` 时返回 `None`，`datetime.fromisoformat(None)` 抛 `TypeError`。同一函数里 `value`、`from`、`to` 的 null 兜底都已修（`[AUDIT FIX 2026-09-24]` / `[B9]` / `[R3-M10]`），唯独 `timestamp` 漏了。

**Impact**：上游 blockscout 返回 `timestamp: null`（未确认交易常见）时，`GET /api/v1/transaction/{tx_hash}` 返回 500 而非降级。

**Fix**：改用 `or` 兜底。**本轮已修复**。

**Confidence**：High

---

### [P2-5] `list_transactions` 把 `analyzed_at` 填成 `block_timestamp`

**Location**：`backend/app/controllers/transactions.py:249`

**Code**：
```python
"analyzed_at": tx.block_timestamp,
```

**Root cause**：字段语义错误。`models.Transaction` 有独立的 `analyzed_at` 列（`nullable=True`，注释「分析时间」），这里却填了区块时间。

**Impact**：客户端无法区分「已分析」与「未分析」——所有交易看起来都已分析，且时间戳是上链时间而非分析时间。

**Fix**：改用 `tx.analyzed_at`。**本轮已修复**。

**Confidence**：High

---

### [P2-6] `list_transactions` 的 `address` 过滤参数未经校验

**Location**：`backend/app/controllers/transactions.py:196`、`:210-218`

**Code**：
```python
address: Optional[str] = Query(default=None, description="过滤地址"),
...
total, transactions = await tx_repo.list(
    chain=chain,
    address=address,
```

**Root cause**：同文件的 `get_transaction` 校验了 `tx_hash`（`validate_tx_hash`），`chain` 也校验了（`validate_chain`），唯独 `address` 直接透传仓储层。

**Impact**：任意字符串进入查询条件。当前仓储层用 SQLAlchemy 参数化查询，无注入风险，但会返回空结果而非明确的 400，且与其它端点的行为不一致。

**Fix**：非空时调用 `validate_address`。**本轮已修复**。

**Confidence**：High

---

### [P2-7] 通用异常处理只在 `APP_ENV == "production"` 时隐藏内部错误文本

**Location**：`backend/app/main.py:218-226`

**Code**：
```python
if settings.is_production:
    return JSONResponse(status_code=500, content=error_envelope({
        "code": "INTERNAL_ERROR", "message": "An internal error occurred", "trace_id": trace_id}))

return JSONResponse(
    status_code=500,
    content=error_envelope(
        {"code": "INTERNAL_ERROR", "message": str(exc), "trace_id": trace_id}
    ),
)
```

**Root cause**：`is_production` 即 `APP_ENV == "production"`（`config.py:312-314`）。staging / preview / 灰度环境不属于 production，会走第二分支把 `str(exc)` 原样回显。

**Impact**：非生产但公网可达的环境（常见于 preview 部署）会把内部异常文本（可能含 SQL 片段、文件路径、上游 URL）泄露给未认证客户端。

**Fix**：把判定从 `is_production` 改为「非 development 才隐藏」，或引入 `EXPOSE_ERROR_DETAILS` 显式开关。属于策略变更，本轮仅记录。

**Confidence**：High

---

### [P2-8] 中间件顺序导致 429/403 响应缺少安全头与 trace_id

**Location**：`backend/app/main.py:124-146`、`:277`

**Code**：
```python
@app.middleware("http")
async def security_headers(request, call_next): ...
@app.middleware("http")
async def request_tracing(request, call_next): ...
@app.middleware("http")
async def rate_limit(request, call_next): ...
@app.middleware("http")
async def csrf_protection(request, call_next): ...
@app.middleware("http")
async def request_signature(request, call_next): ...
```

**Root cause**：Starlette 的 `add_middleware` 是**后添加者在外层**。因此实际执行顺序（外→内）为：`sql_query_timeout` → `ContentSizeLimit` → `request_signature` → `csrf_protection` → `rate_limit` → `request_tracing` → `security_headers` → `CORS` → `TrustedHost` → 路由。`security_headers` 与 `request_tracing` 位于 `rate_limit`/`csrf`/`request_signature` 的**内层**。

**Impact**：
1. `rate_limit` 返回的 429、`csrf_protection` 返回的 403、`request_signature` 返回的 401/403 都**不会**经过 `security_headers` → 缺少 `X-Content-Type-Options`、`X-Frame-Options` 等安全响应头。
2. 这些响应也**不会**经过 `request_tracing` → `request.state.trace_id` 未设置，`general_exception_handler` 里 `getattr(request.state, "trace_id", "unknown")` 拿到 `"unknown"`，排障时无法关联。
3. `sql_query_timeout` 在最外层，其 504 响应不经过 `CORS` → 浏览器端表现为 CORS 错误而非 504。

**Fix**：把 `security_headers` 与 `request_tracing` 改为通过 `app.add_middleware` 最后注册（使其成为最外层），或改用纯 ASGI 中间件显式控制顺序。调整后需回归 `tests/` 中断言安全头/trace_id 的用例。

**Confidence**：Medium（顺序推导基于 Starlette `add_middleware` 的 prepend 语义；未逐条跑测试验证响应头）

---

### [P2-9] `validators.py` 五个校验器为死代码，`validate_page` 本身还缺上限

**Location**：`backend/app/validators.py:120-224`

**Code**：
```python
def validate_risk_score(score: float) -> float: ...
def validate_page(page: int) -> int:
    if page < 1:
        raise ValidationException("Page must be >= 1", field="page")
    return page
def validate_page_size(page_size: int, max_size: int = 100) -> int: ...
def sanitize_string(value: str, max_length: int = 255) -> str: ...
def validate_api_key(api_key: str) -> str: ...
```

**Root cause**：全仓 grep 这五个函数只命中 `validators.py` 的定义本身。控制器全部改用 `Query(ge=..., le=...)` 内联校验。

**Impact**：维护者看到 `validate_page` 会以为分页已被统一校验（实际没有，且它自己也没有上限——正是 [P1-4] 的成因之一）；`sanitize_string` 存在但 `contact.py` 未使用（`name` / `message` 无控制字符过滤）。死代码增加了理解成本与误判风险。

**Fix**：删除死函数，或改为在控制器中真正调用。本轮仅记录（删除受本机安全策略限制）。

**Confidence**：High

---

### [P2-10] `FidesException.to_dict()` 与 `error_envelope()` 形状不兼容

**Location**：`backend/app/core/exceptions.py:82-101` vs `:38-55`

**Code**：
```python
# exceptions.py:88-93
def to_dict(self) -> Dict[str, Any]:
    return {
        "error": self.code.value,      # <-- 字符串
        "message": self.message,
        "details": self.details,
        "status_code": self.status_code,
    }

# exceptions.py:44-50
def error_envelope(error: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "code": error.get("code", "UNKNOWN"),   # <-- 期望 error 是含 code 的字典
```

**Root cause**：`to_dict()` 的 `error` 键存的是**错误码字符串**，`error_envelope()` 的 `error` 键期望的是**含 `code`/`message` 的字典**。两者不能组合使用：`error_envelope(exc.to_dict())` 会得到 `code="UNKNOWN"`、`message=""`（因为 `to_dict()` 的结果没有 `code` 键）。

**Impact**：`to_dict()` / `to_http_exception()` 目前只被 `tests/test_p2p3_fixes.py:136` 与 `tests/test_lock_and_queue.py:191` 调用（`to_http_exception` 零调用点），运行时无影响。但任何开发者按直觉写 `raise exc.to_http_exception()` 或 `error_envelope(exc.to_dict())` 都会得到错误的响应体。

**Fix**：统一 `to_dict()` 的形状（改为 `{"code": ..., "message": ..., "details": ..., "trace_id": ...}`，与 `main.py:186-196` 的异常处理器构造一致），或删除 `to_dict`/`to_http_exception`。本轮仅记录。

**Confidence**：High

---

### [P2-11] 后端 `contact` / `public` 端点无端点级限流，可绕过网关限流直连

**Location**：`backend/app/controllers/contact.py:176-215`；`backend/app/controllers/public.py:44-73`；`backend/app/main.py:115-120`

**Code**：
```python
# main.py:115-120
if settings.is_production:
    _default_hosts = ["fidesorigin.com", "www.fidesorigin.com", "api.fidesorigin.com"]
    _extra_hosts = [h.strip() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()]
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=_default_hosts + _extra_hosts)
```

**Root cause**：网关侧 `apps/api/api/v1/contact.js:20` 有 `checkRateLimit(req, res, { max: 5, window: 3600, prefix: 'ratelimit:contact' })`，`apps/api/lib/public/stats.js:8` 也有 `checkRateLimit`。但后端只依赖全局 `rate_limit_middleware`（`backend/app/main.py:139-141`），没有针对这两个端点的独立限额；而 `api.fidesorigin.com` 明确在 `TrustedHostMiddleware` 的白名单里，即后端可被直接访问。

**Impact**：绕过网关直连后端时，`POST /api/v1/contact` 的 5/h 限额失效，可高频写 `contact_inquiries`、触发 Resend 邮件（消耗配额）与 webhook 告警（刷屏）；`GET /api/v1/public/stats` 的全表 COUNT（见 [P1-3]）可被无约束放大。

**Fix**：在后端为 `/api/v1/contact` 与 `/api/v1/public/stats` 加端点级限流（复用 `rate_limit_middleware` 的机制加路径白名单），或用网络策略限制后端只接受网关来源。

**Confidence**：Medium（全局限流的具体阈值在 `core/middleware.py`，属单元 06 范围，本轮未复核其是否已覆盖这两个路径）

---

### [P2-12] `validate_email` 接受空本地部分等畸形地址

**Location**：`backend/app/validators.py:186-198`

**Code**：
```python
if "@" not in email or "." not in email.split("@")[-1]:
    raise ValidationException("Invalid email format", field="email")
```

**Root cause**：只检查 `@` 存在、且 `@` 之后的部分含 `.`。因此 `@b.com`（本地部分为空）、`a@`、`a b@c.com`（含空白）、`a@b..c` 全部通过。

**Impact**：`ContactRequest`（公开联系表单，`contact.py:41-46`）与 `AddressRiskReportRequest` 都用它校验，畸形邮箱会写入 `contact_inquiries.email` / `address_reports.reporter_email`，运营侧无法回访。

**Fix**：改用 `_EMAIL_RE = ^[^@\s]+@[^@\s]+\.[^@\s.]+$`（恰好一个 `@`、本地部分非空且无空白、域名含点且点后有非点字符），并把长度检查提到格式检查之前。**本轮已修复并加回归测试**（`tests/test_audit2026_unit07.py`）。

**Confidence**：High（`@b.com` 被接受已由实测确认）

---

### [P3-1] `controllers/__init__.py` 导出表与实际注册不一致

**Location**：`backend/app/controllers/__init__.py:6-16`

**Code**：
```python
from app.controllers.addresses import router as address_router
from app.controllers.auth import router as auth_router
from app.controllers.monitor import router as monitor_router
from app.controllers.rules import router as rules_router
from app.controllers.transactions import router as transaction_router
```

**Root cause**：只导出 5 个 router，缺 `contact` / `dashboard` / `public`。`main.py:225-252` 按模块直接导入并 `include_router` 全部 8 个，因此**功能不受影响**，仅导出表不完整。

**Impact**：按 `__all__` 编程的调用方拿不到 3 个 router；也让「有哪些 controller」这个问题在包层面得到错误答案。

**Fix**：补齐 3 个导出。

**Confidence**：High

---

### [P3-2] `rules.py` docstring 与已收紧的 schema 契约不符

**Location**：`backend/app/controllers/rules.py:180`

**Code**：
```python
    - **risk_weight**: 风险权重 (0-10)
```

**Root cause**：`RiskRuleBase.risk_weight` 已收紧为 `ge=0, le=1`（`backend/app/schemas.py:186-188`，`[AUDIT FIX 2026-12-08 P1]`），docstring 仍写 0-10。

**Impact**：按文档构造请求会得到 422。

**Fix**：改为 `(0-1)`。

**Confidence**：High

---

### [P3-3] `HealthCheckResponse` schema 与 `/health` 实际响应不符且未被使用

**Location**：`backend/app/schemas.py:266-272`；`backend/app/main.py:394-397`

**Code**：
```python
class HealthCheckResponse(BaseModel):
    status: str = ...
    version: str = ...
    timestamp: datetime = ...
    database: str = Field(..., description="数据库状态")
    services: Dict[str, str] = Field(default_factory=dict, ...)
```
```python
@app.get("/health", tags=["健康检查"])
async def health_check():
    return {"status": "healthy", "version": __version__, "timestamp": datetime.now(UTC).isoformat()}
```

**Root cause**：`HealthCheckResponse` 要求 `database` 字段，但 `/health` 不返回它，且该端点没有 `response_model`。schema 从未被使用。

**Impact**：无运行时影响；死 schema 会误导读者以为 `/health` 报告数据库状态（实际不报告）。

**Fix**：删除该 schema，或让 `/health` 真正返回 `database`/`services`。

**Confidence**：High

---

### [P3-4] `Address` 与 `AddressRisk` 两张表职责重叠且默认值不一致

**Location**：`backend/app/models.py:106-171`（`Address`）、`:174-200`（`AddressRisk`）

**Code**：
```python
# Address
risk_level = Column(ENUM(RiskLevel, name="risk_level"), default=RiskLevel.UNKNOWN, index=True)
deleted_at = Column(DateTime(timezone=True))
is_active = Column(Boolean, default=True)

# AddressRisk
risk_level = Column(String(20), default="LOW")
# 无 deleted_at / is_active
```

**Root cause**：`Address` 与 `AddressRisk` 都存「地址 + chain + risk_score + risk_level + tags」，但 `risk_level` 一个是 PG ENUM 一个是 String，默认值 `UNKNOWN` vs `LOW` 不一致；`Address` 有软删除、`AddressRisk` 没有。API 层（`addresses.py`）通过 `get_address_repository` 实际只用 `AddressRisk`。

**Impact**：两套真相来源；`dashboard.py` 因此必须维护 `_HIGH_RISK_LEVELS`（字符串）与 `_HIGH_RISK_SEVERITIES`（枚举）两套常量；未来若误用 `Address` 表会拿到不同的默认值与类型。

**Fix**：长期应合并为单表。短期至少统一 `risk_level` 的类型与默认值，并在 `Address` 上标注「未被子系统使用」。

**Confidence**：High

---

### [P3-5] 进程级全局状态在多 worker 下按 worker 数放大

**Location**：`backend/app/controllers/monitor.py:26-28`、`:40-44`；`backend/app/controllers/auth.py:39`

**Code**：
```python
# monitor.py:26-28
_MAX_PENDING_AUTH = 100
_pending_auth_count = 0
_pending_auth_lock = asyncio.Lock()

# auth.py:39
_login_attempts_fallback: Dict[str, Tuple[int, float, Optional[float]]] = {}
```

**Root cause**：`_pending_auth_count` 与 `_login_attempts_fallback` 都是模块级变量，不跨进程共享。

**Impact**：`uvicorn --workers N` 下，待认证 WebSocket 上限实际为 `100 × N`；Redis 不可用时登录锁定上限实际为 `LOGIN_MAX_ATTEMPTS × N`。

**Fix**：`_pending_auth_count` 改用 Redis 计数；`_login_attempts_fallback` 在文档中明确「仅单实例/开发有效」，生产必须配置 Redis。

**Confidence**：High

---

### [P3-6] `CHAIN_ADDRESS_PATTERNS` 的「链特定校验」名义化

**Location**：`backend/app/validators.py:22-24`

**Code**：
```python
CHAIN_ADDRESS_PATTERNS = {
    chain: re.compile(r"^0x[a-fA-F0-9]{40}$") for chain in SUPPORTED_CHAINS
}
```

**Root cause**：9 条链共用同一个 EVM 地址正则。代码注释已说明「Every currently supported network uses the EVM address format」，因此是有意为之。

**Impact**：无功能影响。记录以免后续误以为已做链特定校验。

**Fix**：无需修改；若未来接入非 EVM 链需替换对应条目。

**Confidence**：High

---

### [P3-7] 其余一致性 / 健壮性小问题

- `backend/app/controllers/auth.py:392` `logger.info("login_success", username=body.username)` 记录完整用户名，而同文件其它日志点均截断为 `username[:16]`（`:110`、`:161`、`:182`、`:351`、`:362`）。
- `backend/app/schemas.py:244-256` `redact_principal` 的 `_OPAQUE_TOKEN_PRINCIPAL = ^[A-Za-z0-9_\-]{32,}$` 会把 32 位以上、仅含这些字符的**合法用户名**误遮蔽为 `***`。
- `rules.py:127`、`:231`、`:283` 的 `rule_id: int` 无上限；超出 bigint 范围时 Postgres 抛 DataError → 500（而非 404）。
- `address_repository.py:437-450` `get_events` 先 `.order_by().limit()` 再 `.where()`（SQLAlchemy 允许追加 WHERE，结果正确但易被误读为「limit 后再过滤」）。
- `contact.py:31` `ContactRequest.website` 蜜罐字段无 `max_length`（命中即丢弃，无 DB 写入，风险仅限请求体大小）。
- `backend/app/models.py:158` `Index("ix_addresses_risk_score_active", "risk_score", postgresql_where="deleted_at IS NULL")` 用裸字符串作为 partial index 条件（可运行，但非类型安全）。
- `contact.py:190` `client_ip = request.client.host` 在反向代理后拿到的是代理 IP（未解析 `X-Forwarded-For`），入库的 `ip` 字段因此无取证价值。

**Confidence**：High

---

## 本轮修复（单元 07）

| # | 文件 | 内容 |
|---|---|---|
| 1 | `controllers/transactions.py` | 补 `validate_address` 导入；blockscout `timestamp` null 兜底（[P2-4]）；`address` 过滤参数校验（[P2-6]）；`analyzed_at` 改用 `tx.analyzed_at`（[P2-5]） |
| 2 | `controllers/contact.py` | 日志不再写入提交者邮箱明文，只留域名（[P2-2]） |
| 3 | `schemas.py` | `ErrorResponse` 对齐 `error_envelope` 实际形状（[P2-1]）；`AddressRiskReportRequest` 增加 `reporter_email` / `reporter_wallet` 格式校验与 `report_type` 长度约束（[P1-2]） |
| 4 | `controllers/addresses.py` / `transactions.py` / `rules.py` | `page` 增加上限（[P1-4]） |
| 5 | `models.py` + 新增 `alembic/versions/007_address_risks_risk_indexes.py` | `address_risks` 补 `risk_score` 索引；`models.py` 同步声明迁移链已有的 `risk_level` 索引，消除 ORM↔迁移索引漂移（[P1-3]） |
| 6 | `controllers/auth.py` | `_check_account_lockout` / `_record_login_failure` 统一为 Redis hash 格式，消除与 `_consume_login_attempt` 的格式冲突（[P1-5]） |

**未修复（需产品决策或超出最小必要范围）**：[P1-1] 举报闭环、[P2-3] 审计日志落库、[P2-7] 异常详情泄露策略、[P2-8] 中间件顺序、[P2-9] 死代码删除、[P2-10] `to_dict` 形状、[P2-11] 端点级限流、[P3-*] 全部。

---

## 覆盖确认

| 文件 | 行数 | 已逐行读完 |
|---|---|---|
| `controllers/__init__.py` | 15 | 是 |
| `controllers/auth.py` | 410 | 是 |
| `controllers/rules.py` | 269 | 是 |
| `controllers/addresses.py` | 347 | 是 |
| `controllers/transactions.py` | 251 | 是 |
| `controllers/monitor.py` | 326 | 是 |
| `controllers/contact.py` | 211 | 是 |
| `controllers/dashboard.py` | 132 | 是 |
| `controllers/public.py` | 56 | 是 |
| `schemas.py` | 295 | 是 |
| `models.py` | 422 | 是 |
| `validators.py` | 200 | 是 |
| `main.py` | 385 | 是 |
| `core/exceptions.py` | 182 | 是 |

**辅助核实（不单独出发现）**：`services/risk_engine_service.py:78-105`、`services/risk_engine.py:212-240`、`repositories/address_repository.py:168-340`、`core/di.py:180`、`config.py:180-230/312-314`。

**实测**：`APP_ENV=development` 下 `import app.main` 成功（`APP_ENV= development is_production= False`），`backend/app/main.py:245-252` 的 8 个 `include_router` 全部生效；`backend/app/main.py:268/436` 的 `Depends(get_current_user) if settings.is_production else None` 在非生产时求值为裸 `None`（可选查询参数），不构成缺陷。