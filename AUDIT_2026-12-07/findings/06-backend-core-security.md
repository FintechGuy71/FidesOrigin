# 审查单元 06：backend 核心与安全

I have read every in-scope file in full and traced each claim. Here is the audit.

## Files read

All 12 assigned files, read end-to-end (line counts are the on-disk sizes, which are larger than the counts in the brief — the brief's numbers appear to come from an older revision):

| File | Lines |
|---|---|
| `backend/app/core/security.py` | 1113 |
| `backend/app/core/message_queue.py` | 518 |
| `backend/app/core/lock_manager.py` | 268 |
| `backend/app/core/di.py` | 269 |
| `backend/app/core/logging.py` | 225 |
| `backend/app/core/exceptions.py` | 200 |
| `backend/app/core/middleware.py` | 40 |
| `backend/app/core/__init__.py` | 37 |
| `backend/app/main.py` | 448 |
| `backend/app/config.py` | 308 |
| `backend/app/database.py` | 177 |
| `backend/app/__init__.py` | 13 |

Interface cross-checks (read-only, outside assigned scope, used only to verify in-scope contracts): `backend/app/controllers/auth.py`, `controllers/rules.py`, `services/risk_sync_service.py`, `services/cache_service.py`, `services/blockscout_service.py`, `services/websocket_manager.py`, `app/models.py`, `app/schemas.py`; installed library sources `starlette/{applications,middleware/errors,middleware/base}.py`, `fastapi/applications.py`, `pydantic_settings/sources/{base,providers/env}.py`, `sqlalchemy-2.0.27.dist-info/METADATA`; `backend/Dockerfile`, `backend/requirements.txt`, `backend/requirements-dev.txt`, `backend/.env.example`, `backend/docker-compose.prod.yml`, `backend/nginx.conf`.

## Findings

### [P0] Production image cannot import `app.database`: `aiosqlite` engine built at import time, `aiosqlite` not in `requirements.txt`
- Location: `backend/app/database.py:47-55`; `backend/requirements.txt:11-13`; `backend/Dockerfile:22-24`
- Code:
```python
# backend/app/database.py:47-55
# 测试环境使用 NullPool（避免连接池问题）
test_engine = create_async_engine(
    "sqlite+aiosqlite:///:memory:",
    poolclass=NullPool,
    connect_args={"check_same_thread": False},
)
```
```dockerfile
# backend/Dockerfile:22-24
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt
```
- Root cause: `create_async_engine` resolves the dialect and imports its DBAPI at construction time, so the `sqlite+aiosqlite` engine raises `ModuleNotFoundError: No module named 'aiosqlite'` at module import. `app/main.py:31` (`from app.database import init_db`) imports `database.py` at startup, so the failure is at process boot, not at first use. `requirements.txt` installs `sqlalchemy[asyncio]==2.0.27` — SQLAlchemy's `asyncio` extra only pulls `greenlet` (verified in `sqlalchemy-2.0.27.dist-info/METADATA`: `extra == 'asyncio'` → `greenlet`; `extra == 'aiosqlite'` → `greenlet` + `aiosqlite`). `aiosqlite` appears only in `requirements-dev.txt:7` ("production installs requirements.txt only"), so the Docker production image never has it.
- Impact: the container built from `backend/Dockerfile` exits immediately with `ModuleNotFoundError` — the service never starts, `/health` never becomes reachable. The local venv happens to have `aiosqlite` installed (as a test dep), which masks the defect in every dev/CI run.
- Fix: make the test engine lazy and dev-only, e.g. in `backend/app/database.py` replace the module-level block with a `functools.cache`d factory used only by the test suite:
```python
@lru_cache(maxsize=1)
def get_test_engine():
    from sqlalchemy.ext.asyncio import create_async_engine
    return create_async_engine("sqlite+aiosqlite:///:memory:", poolclass=NullPool,
                               connect_args={"check_same_thread": False})
```
and move `aiosqlite` to `requirements-dev.txt` only (it already is). Alternative minimal fix: add `aiosqlite==0.20.0` to `requirements.txt`.
- Confidence: confirmed

### [P0] The repo's own `.env.example` format for `CORS_ORIGINS` crashes `Settings()` at import (comma strings are not valid JSON for `List[str]`)
- Location: `backend/app/config.py:105-109`, `backend/app/config.py:135-152`; `backend/.env.example:70`; `backend/docker-compose.prod.yml:80-81`
- Code:
```python
# backend/app/config.py:105-109
CORS_ORIGINS: List[str] = Field(
    default_factory=lambda: [
        "https://fidesorigin.com",
        ...
```
```ini
# backend/.env.example:70
CORS_ORIGINS=https://fidesorigin.com,https://www.fidesorigin.com,https://fidesorigin-demo.vercel.app
```
- Root cause: `List[str]` is a "complex" field for pydantic-settings 2.15, so `EnvSettingsSource.prepare_field_value` runs `decode_complex_value` → `json.loads(value)` (`pydantic_settings/sources/base.py:190-208`). `json.loads("https://fidesorigin.com,...")` raises `ValueError`, and `_field_is_complex` returns `allow_parse_failure=False` for this field, so the error propagates out of `Settings()`. The `mode="before"` validator that *does* support comma-separated strings (`config.py:137-140`) never runs — env values are decoded by the settings source before field validators execute, so its `isinstance(v, str)` branch is dead code. `docker-compose.prod.yml:80` loads `.env` via `env_file`, so the documented value reaches the process as an env var.
- Impact: any deployment that copies `.env.example` to `.env` (the documented procedure) dies at import with `SettingsError`/`ValueError` before the app starts. The same applies to every other `List[str]` field (`TRUSTED_PROXIES`, `CORS_ALLOW_METHODS`, `CORS_ALLOW_HEADERS`), which must be JSON arrays (`CORS_ORIGINS='["https://a"]'`) — undocumented and non-obvious.
- Fix: make the list fields accept both forms. Add `NoDecode` to the field metadata and normalise in the validator, e.g. in `backend/app/config.py`:
```python
from pydantic_settings import NoDecode
CORS_ORIGINS: Annotated[List[str], NoDecode] = Field(default_factory=list, ...)
```
and in the validator keep `if isinstance(v, str): origins = [o.strip() for o in v.split(",") if o.strip()]`; apply the same to `TRUSTED_PROXIES`, `CORS_ALLOW_METHODS`, `CORS_ALLOW_HEADERS`. (Alternatively, change `.env.example:70` to JSON — but that leaves the code path and the example inconsistent.)
- Confidence: confirmed

### [P1] `RateLimitException` and `AuthenticationException` raised in middleware bypass the `FidesException` handler → clients get 500 instead of 429/401
- Location: `backend/app/main.py:143-160` (middleware registration), `backend/app/main.py:163-187` (handler), `backend/app/core/security.py:946` (raise), `backend/app/core/security.py:389` (raise)
- Code:
```python
# backend/app/core/security.py:940-947
    if not await limiter.is_allowed(rate_key):
        remaining = await limiter.get_remaining(rate_key)
        ...
        raise RateLimitException(retry_after=60)
```
```python
# backend/app/main.py:163-166
@app.exception_handler(FidesException)
async def fides_exception_handler(request, exc: FidesException):
```
- Root cause: FastAPI 0.165's `build_middleware_stack` (`fastapi/applications.py:1061-1105`) builds `[ServerErrorMiddleware, ExceptionTelemetryMiddleware, AppBodyLimitMiddleware] + user_middleware + [ExceptionMiddleware, AsyncExitStackMiddleware]`. `ExceptionMiddleware` — the only place the `FidesException` handler is installed — sits **inside** all user middleware, so it only sees exceptions raised by the router/dependencies. `rate_limit` and `csrf_protection` are user middleware (registered at `main.py:143` and `:149`), and Starlette's `add_middleware` does `self.user_middleware.insert(0, ...)` (`starlette/applications.py:107`), so they are outside `ExceptionMiddleware`. Their exceptions reach `ServerErrorMiddleware`, whose handler is the one registered for `Exception` (`main.py:190-191`) → a 500 `INTERNAL_ERROR` body.
- Impact: rate limiting is invisible to clients — a throttled request returns **HTTP 500**, not 429, and loses the `Retry-After` header (`backend/app/core/exceptions.py:172-179`); the same happens for a CSRF mismatch, which should be 401. Every throttled request also produces a full traceback in `general_exception_handler` (`backend/app/main.py:191-224`) → log amplification and noisy 5xx metrics, and client retry logic keyed on 429 will misfire. The repo's own tests miss this because they call `security.rate_limit_middleware(request, call_next)` directly (`backend/tests/test_full_audit_regressions.py:58`) instead of going through the ASGI stack.
- Fix: handle these exceptions where they are raised, or move the handlers outward. Minimal fix in `backend/app/core/security.py:946`:
```python
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=429,
            content={"error": {"code": "RATE_LIMITED", "message": "Rate limit exceeded"}},
            headers={"Retry-After": "60"})
```
and at `security.py:389` return a 401 `JSONResponse` instead of raising. Alternatively register the handler as `app.add_exception_handler` on a middleware that wraps the user stack, or move rate-limit/CSRF into dependencies.
- Confidence: confirmed

### [P1] The raw API key is used as the authenticated identity, then persisted to the DB, returned by the API, and written to the logs
- Location: `backend/app/core/security.py:283-287`; `backend/app/controllers/rules.py:174, 224, 276`; `backend/app/schemas.py:279-280`; `backend/app/repositories/rule_repository.py:87`
- Code:
```python
# backend/app/core/security.py:283-287
    # 模式 2: API Key
    if api_key:
        if not await verify_api_key(api_key, db):
            raise AuthenticationException("Invalid or expired API key")
        return api_key
```
```python
# backend/app/controllers/rules.py:174
    created_by=current_user
```
- Root cause: `get_current_user` returns the **secret itself** as the caller's identity. `rules.py` passes that value straight into `RuleRepository.create(..., created_by=...)` / `update` / `toggle`, which write it to `RiskRule.created_by` / `updated_by` (`backend/app/models.py:134-135`); `RiskRuleResponse` exposes both fields (`backend/app/schemas.py:279-280`), so they are returned in every `GET /api/v1/rules` response; and `rule_repository.py:87` logs `created_by=created_by`. The logging sanitiser does not help: `_is_sensitive_key("created_by")` (`core/logging.py:41-43`) matches only keys containing `password/secret/token/api_key/...`, so `created_by` is emitted verbatim.
- Impact: a valid API key is written in cleartext into the database, returned to any authenticated caller over the API, and stored in the log stream — a credential disclosure that turns any read access to rules/logs/DB into full credential compromise, and makes rotation impossible without an audit trail of who used the old key.
- Fix: never return the secret as the principal. In `backend/app/core/security.py:283-287` return a stable, non-secret identifier:
```python
    if api_key:
        record = await verify_api_key_record(api_key, db)   # return the APIKey row
        if record is None:
            raise AuthenticationException("Invalid or expired API key")
        return f"apikey:{record.id}"
```
(have `verify_api_key` return the record instead of `bool`, or add a sibling function), and keep `X-RateLimit`/audit columns keyed on that id. The same applies to `rule_repository.py:87`'s log field, which then carries the id rather than the secret.
- Confidence: confirmed

### [P1] Per-IP rate limiting collapses to one global bucket in the documented deployment (nginx → backend, `TRUSTED_PROXIES` empty and undocumented)
- Location: `backend/app/core/security.py:993-1019`; `backend/app/config.py:159-163`; `backend/nginx.conf:131-136`; `backend/.env.example` (no `TRUSTED_PROXIES` entry)
- Code:
```python
# backend/app/core/security.py:886-895
    direct_ip = request.client.host if request.client else "unknown"
    forwarded_for = request.headers.get("X-Forwarded-For", "")
    if not forwarded_for:
        return direct_ip
    if not networks:
        logger.warning("client_ip_trusted_proxies_empty")
        return direct_ip
```
- Root cause: the CIDR-aware XFF resolution is correct, but `TRUSTED_PROXIES` defaults to `[]` (`backend/app/config.py:159-163`) and appears nowhere in `backend/.env.example` or `docker-compose.prod.yml`. nginx does forward `X-Forwarded-For` (`nginx.conf:133`), but because the direct peer (the nginx container IP) is not in any trusted network, `_get_client_ip` returns that peer IP for every request. The rate-limit key is `f"ip:{client_ip}"` (`security.py:937`).
- Impact: in the shipped Docker/nginx topology all users share a single 60-req/min bucket (`RATE_LIMIT_REQUESTS_PER_MINUTE=60`), so one client can exhaust the quota for everyone (trivial API-wide DoS) and legitimate traffic is throttled. This is the same defect class the prior report claimed fixed (`FULL_CODE_AUDIT_2026-12-06.md:22`, "H-03 … 已修复"): the code path is present, but the shipped configuration leaves it inert.
- Fix: document and set the proxy range for the deployed topology, e.g. in `backend/.env.example` and `docker-compose.prod.yml`:
```yaml
environment:
  TRUSTED_PROXIES: '["172.16.0.0/12"]'   # docker bridge network, or the exact nginx IP
```
(remember it must be a JSON list — see the P0 above) and add a startup check in `config.validate_security()` that refuses to start in production when `TRUSTED_PROXIES` is empty and the app is behind a proxy.
- Confidence: confirmed

### [P2] Per-API-key quota is unenforceable whenever Redis is unavailable (a fresh `RateLimiter` is built per request)
- Location: `backend/app/core/security.py:822-830`; `backend/app/core/security.py:688-712`
- Code:
```python
# backend/app/core/security.py:822-830
        if key_record.rate_limit > 0:
            limiter = RateLimiter()
            if not await limiter.is_allowed(f"apikey:{key_record.id}", limit=key_record.rate_limit):
                logger.warning(
                    "api_key_rate_limit_exceeded",
```
- Root cause: `RateLimiter()` is instantiated inline instead of using the shared `get_rate_limiter()` singleton (`security.py:762-765`). Each construction creates a fresh `self._local_cache = {}`, and the Redis-unavailable fallback path (`_local_check`, `security.py:688-712`) reads and writes only that per-instance dict — so the sliding window is always empty and `len(self._local_cache[key]) >= effective_limit` is never true.
- Impact: whenever Redis is down or not yet connected (the exact condition the fallback exists for), the per-key limit (`APIKey.rate_limit`, default 1000/min, `app/models.py:90`) is silently not enforced — a stolen API key gets unlimited request volume. The Redis path is fine, so this is a degradation-path defect only.
- Fix: use the shared limiter so the fallback window is shared per process:
```python
# backend/app/core/security.py:822-823
        if key_record.rate_limit > 0:
            limiter = get_rate_limiter()
```
- Confidence: confirmed

### [P2] DI shutdown never closes the module-level lock/message-queue singletons (the claimed "B15" shutdown fix is incomplete)
- Location: `backend/app/core/di.py:73-107`, `backend/app/core/di.py:145-156`; `backend/app/services/risk_sync_service.py:61-62`
- Code:
```python
# backend/app/core/di.py:94-106
        if self._lock_manager:
            try:
                await self._lock_manager.close()
            except Exception as e:
                logger.warning("lock_manager_close_error", error=str(e))
            self._lock_manager = None

        if self._message_queue:
            try:
                await self._message_queue.close()
```
```python
# backend/app/services/risk_sync_service.py:61-62
        self.lock_manager = lock_manager or get_lock_manager()
        self.message_queue = message_queue or get_message_queue()
```
- Root cause: `RiskSyncService` (created per request by `di.py:186-193` → `create_risk_sync_service`, which does **not** pass `lock_manager`/`message_queue`) calls the module-level `get_lock_manager()` / `get_message_queue()`, creating the module singletons directly. The container's own `_lock_manager` / `_message_queue` stay `None` unless the `container.lock_manager` / `container.message_queue` properties are touched, so `di.py:94` and `:101` are False and `close()` is never called. `reset_lock_manager()` / `reset_message_queue()` (`lock_manager.py:263`, `message_queue.py:513`) are defined but never called anywhere in `app/`, and `RiskSyncService.close()` (`risk_sync_service.py:362-363`) is never called either.
- Impact: on graceful shutdown the two Redis connection pools (`lock_manager.py:36-49`, `message_queue.py:106-121`) are never closed → "Task was destroyed but it is pending" / connection leak warnings at exit, and under a restart-loop or `--reload` deployment the sockets are only reclaimed when the process dies. The claimed fix ("B15 … 原 shutdown 从不关闭它们 → 优雅停机时连接泄漏", `di.py:87-91`) is therefore only half-implemented.
- Fix: make the container the single owner. In `backend/app/core/di.py`, close the module singletons unconditionally:
```python
        from app.core.lock_manager import get_lock_manager as _glm
        from app.core.message_queue import get_message_queue as _gmq
        for closer in (_glm().close, _gmq().close):
            try:
                await closer()
            except Exception as e:
                logger.warning("redis_singleton_close_error", error=str(e))
```
or better: have `risk_sync_service.get_risk_sync_service` receive the container's instances (`lock_manager=self.lock_manager, message_queue=self.message_queue`) so nothing outside the container creates them.
- Confidence: confirmed

### [P2] `RATE_LIMIT_ENABLED` and `HMAC_ENABLED` are dead configuration — no code path reads them
- Location: `backend/app/config.py:179`, `backend/app/config.py:219`; `backend/app/core/security.py:909-947`; `backend/app/core/security.py:465-520`
- Code:
```python
# backend/app/config.py:219
RATE_LIMIT_ENABLED: bool = Field(default=True, description="是否启用速率限制")
```
```python
# backend/app/core/security.py:909-916
async def rate_limit_middleware(request: Request, call_next: Callable):
    ...
    # 跳过健康检查端点
    if request.url.path in ("/health", "/ready", "/"):
        return await call_next(request)
```
- Root cause: a repo-wide grep finds `RATE_LIMIT_ENABLED` and `HMAC_ENABLED` only at their definitions in `config.py` (plus the `.audit-backup` copy) — no reader. `rate_limit_middleware` and `request_signature_middleware` never consult them, so both advertised kill-switches are inert: an operator who sets `RATE_LIMIT_ENABLED=false` still gets throttled, and one who sets `HMAC_ENABLED=false` still gets 401s from the signature check.
- Impact: configuration drift between `.env.example`/docs and runtime behaviour; incident response cannot turn off request signing or rate limiting without a code change and redeploy.
- Fix: honour the flags, e.g. in `backend/app/core/security.py:909-913`:
```python
    if not get_settings().RATE_LIMIT_ENABLED:
        return await call_next(request)
```
and in `request_signature_middleware` (`security.py:533-540`):
```python
    if not get_settings().HMAC_ENABLED:
        return await call_next(request)
```
- Confidence: confirmed

### [P2] `DATABASE_URL_SYNC_VALUE` (documented in `.env.example`) is silently ignored; the alias is `DATABASE_URL_SYNC`
- Location: `backend/app/config.py:39-48`; `backend/.env.example:36`
- Code:
```python
# backend/app/config.py:39-48
    DATABASE_URL_SYNC_VALUE: Optional[str] = Field(
        default=None, validation_alias="DATABASE_URL_SYNC", description="同步数据库URL"
    )
```
```ini
# backend/.env.example:36
DATABASE_URL_SYNC_VALUE=postgresql://fidesorigin:YOUR_STRONG_DB_PASSWORD_HERE@postgres:5432/fidesorigin
```
- Root cause: with `validation_alias="DATABASE_URL_SYNC"`, pydantic-settings reads the env var named `DATABASE_URL_SYNC`; the field name `DATABASE_URL_SYNC_VALUE` is not an accepted key (the alias replaces it). The value documented in `.env.example` therefore never reaches the field, and `DATABASE_URL_SYNC` is silently rebuilt from `DB_HOST/DB_USER/DB_PASSWORD/DB_NAME` (`backend/app/config.py:81-95`).
- Impact: on any deployment (Render/Railway/managed Postgres) that sets only the documented `DATABASE_URL_SYNC_VALUE`, Alembic connects to a different database than the application — migrations run against the wrong DB, or fail. The failure is silent (no warning that the variable was ignored).
- Fix: make the alias accept both names and align the example. In `backend/app/config.py`:
```python
    DATABASE_URL_SYNC_VALUE: Optional[str] = Field(
        default=None,
        validation_alias=AliasChoices("DATABASE_URL_SYNC", "DATABASE_URL_SYNC_VALUE"),
        description="同步数据库URL",
    )
```
and/or change `backend/.env.example:36` to `DATABASE_URL_SYNC=...`.
- Confidence: confirmed

### [P2] Message-queue consumer group is never re-created — a lost stream/group leaves the queue permanently dead
- Location: `backend/app/core/message_queue.py:268-282` (creation), `backend/app/core/message_queue.py:452-470` (loop)
- Code:
```python
# backend/app/core/message_queue.py:455-470
            try:
                redis_client = await self._get_redis()
                claimed = await redis_client.xautoclaim(
                    self.STREAM_RISK_UPDATES,
                    self.CONSUMER_GROUP,
                    self.consumer_name,
                    min_idle_time=self.RECLAIM_IDLE_TIME_MS,
                    ...
```
```python
# backend/app/core/message_queue.py:493-497
            except Exception as exc:
                logger.error("message_loop_error", error=str(exc))
                if self._running:
                    await asyncio.sleep(1)
```
- Root cause: `_ensure_consumer_group()` is called only from `start_subscriber` (`message_queue.py:268-282`). If the Redis instance is restarted/flushed without persistence (or the stream is deleted), the group no longer exists and `xautoclaim`/`xreadgroup` raise `NOGROUP`; the generic `except Exception` handler logs and sleeps 1s, forever — the group is never re-created and `publish_*` keeps writing to a stream nobody consumes.
- Impact: risk-update propagation to the publisher silently stops after a Redis restart, with only a repeating `message_loop_error` log line; no alarm, no recovery, and messages accumulate in the stream until `maxlen=10000` trims them.
- Fix: re-create the group on `NOGROUP`. In `backend/app/core/message_queue.py`, inside the loop's error branch:
```python
            except redis.ResponseError as exc:
                if "NOGROUP" in str(exc):
                    await self._ensure_consumer_group()
                    continue
                logger.error("message_loop_error", error=str(exc))
                if self._running:
                    await asyncio.sleep(1)
```
- Confidence: confirmed

### [P2] Request-signature verification has no nonce — a captured signature can be replayed for 5 minutes
- Location: `backend/app/core/security.py:428-452`; `backend/app/core/security.py:465-520`
- Code:
```python
# backend/app/core/security.py:434-452
        # 检查时间戳
        try:
            ts = int(timestamp)
            now = int(time.time())
            if abs(now - ts) > max_age_seconds:
                logger.warning("request_signature_timestamp_expired",
                           timestamp=timestamp, now=now)
                return False
        except ValueError:
            ...
        # 验证签名
        expected = self.sign_request(method, path, timestamp, body)
        return secrets.compare_digest(expected, signature)
```
- Root cause: the signature covers `method\npath?query\ntimestamp\nbody` and the timestamp window is ±300 s, but nothing makes a signature single-use. The docstring of `verify` claims "同时检查时间戳防止重放攻击", and `request_signature_middleware`'s docstring says "防止重放攻击" — the timestamp only bounds the replay window, it does not prevent replay inside it.
- Impact: an attacker who captures one signed write request (proxy log, TLS-terminating sidecar, or a legitimate client replaying its own request) can resubmit the identical request for up to 5 minutes. For write endpoints (`/api/v1/address/report`, all `/api/v1/rules` mutations) that means duplicate risk reports or duplicate rule writes with no server-side dedupe.
- Fix: bind a nonce into the signed message and remember it briefly. Minimal: include a client nonce in the signature and store it in Redis with a 300 s TTL:
```python
    # backend/app/core/security.py:412-432 (sign_request)
        nonce = request.headers.get("X-Request-Nonce", "")
        message = f"{method}\n{path}\n{timestamp}\n{nonce}\n{body}"
```
and in the middleware, after a successful signature check, `await redis.set(f"fidesorigin:nonce:{nonce}", "1", ex=300, nx=True)` and reject if the `NX` insert fails.
- Confidence: confirmed

### [P2] CSRF cookie is only issued on safe methods, is `Secure`-only, and `rotate_csrf_token()` is never called — cookie-based writes fail on non-TLS deployments
- Location: `backend/app/core/security.py:314-330`, `backend/app/core/security.py:334-392`; `backend/.env.example` (no TLS termination note)
- Code:
```python
# backend/app/core/security.py:349-361
    if request.method in ("GET", "HEAD", "OPTIONS", "TRACE"):
        response = await call_next(request)
        # 如果请求没有 CSRF Cookie，设置一个
        if not request.cookies.get(CSRF_TOKEN_COOKIE):
            csrf_token = generate_csrf_token()
            response.set_cookie(
                CSRF_TOKEN_COOKIE,
                csrf_token,
                httponly=False,  # 需要 JS 读取
                secure=True,  # [S-10 Fix] CSRF cookie must always be secure, even in dev/staging
```
- Root cause: `rotate_csrf_token()` (`security.py:314-330`) has no callers (repo-wide grep: only the definition), so the token is minted only by the safe-method branch. The cookie is always `secure=True`; a browser refuses to store a `Secure` cookie received over plain HTTP, so the cookie never exists in a non-TLS deployment. State-changing requests that do not carry `Authorization` or `X-API-Key` are then rejected with `CSRF token missing` (`security.py:378-384`). The cookie's 24 h `max_age` is also not refreshed, so a long-lived browser session starts failing after 24 h until it issues another GET.
- Impact: any deployment without TLS at the client edge (plain-HTTP internal network, `http://` staging, local dev on `http://localhost:8000`) cannot perform cookie-based state-changing requests at all — a 401 on writes. Combined with the P1 above, the CSRF *mismatch* path also surfaces as a 500.
- Fix: issue the CSRF cookie on the login response and make `secure` conditional on the deployment scheme, e.g. in `backend/app/core/security.py:321-329`:
```python
    _settings = get_settings()
    response.set_cookie(
        CSRF_TOKEN_COOKIE, new_token,
        httponly=False,
        secure=_settings.is_production,      # or settings.COOKIE_SECURE
        samesite="strict", max_age=86400,
    )
```
and call `await rotate_csrf_token(request, response)` from the login handler (`controllers/auth.py`) so the token exists without requiring a prior GET.

### [P2] Production error responses still expose the raw exception message
- Location: `backend/app/main.py:175-186`; `backend/app/core/exceptions.py:88-93`
- Code:
```python
# backend/app/main.py:175-186
    details = exc.details if not settings.is_production else {}

    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error": {
                "code": exc.error_code,
                "message": exc.message,
                "details": details,
```
```python
# backend/app/core/exceptions.py:88-93
class NotFoundException(FidesException):
    def __init__(self, resource: str, identifier: str):
        super().__init__(
            message=f"{resource} not found: {identifier}",
```
- Root cause: the `[H-3 Fix]` comment claims "生产环境不暴露异常详情", but only the `details` dict is stripped; `exc.message` — which for several exception types embeds caller-supplied data or upstream response text — is always returned verbatim.
- Impact: an unauthenticated client can read internal detail from error messages: `NotFoundException` echoes the requested identifier, `BlockscoutAPIException`/`ValidationException` carry arbitrary messages, and `DatabaseException` carries operation text. Combined with the P1 finding, exception text also lands in the client-visible 500 body in non-production.
- Fix: strip the message too in production, e.g. in `backend/app/main.py:175-186`:
```python
    is_prod = settings.is_production
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": {
            "code": exc.error_code,
            "message": "Request failed" if is_prod else exc.message,
            "details": {} if is_prod else exc.details,
            "trace_id": getattr(request.state, "trace_id", "unknown"),
        }},
    )
```
- Confidence: confirmed

### [P2] Rule-mutation endpoints require only "any authenticated principal", while read-only dashboards require the admin role — inverted privilege model
- Location: `backend/app/core/security.py:267-291`, `backend/app/core/security.py:292-300`; `backend/app/controllers/rules.py:53, 95, 117, 150, 199, 246, 269`; `backend/app/controllers/dashboard.py:52, 124`
- Code:
```python
# backend/app/core/security.py:278-289
    if token:
        token_data = decode_access_token(token)
        return token_data.username

    # 模式 2: API Key
    if api_key:
        if not await verify_api_key(api_key, db):
            raise AuthenticationException("Invalid or expired API key")
        return api_key
```
```python
# backend/app/core/security.py:292-300
async def get_current_admin_user(token: Optional[str] = Depends(oauth2_scheme)) -> str:
    """Require a JWT with an explicit admin role for operator-only endpoints."""
    if not token:
        raise AuthenticationException("Admin bearer token required")
    token_data = decode_access_token(token)
    if token_data.role != "admin":
```
- Root cause: `get_current_user` ignores the JWT `role` claim entirely and also accepts **any** API key, whereas `get_current_admin_user` requires a JWT with `role == "admin"`. The risk-rule CRUD (`rules.py` POST/PATCH/DELETE at lines 132/180/230/256 — the controls that decide risk scoring) is guarded only by `get_current_user`, so a machine API key can rewrite compliance rules, while less sensitive endpoints (`dashboard.py:52`, `dashboard.py:124`, `contact.py:237`) require the admin role. No non-admin JWT is issued today (login always sets `role="admin"`, `controllers/auth.py`), so there is no live privilege escalation — the risk is latent.
- Impact: the authorization model is inverted (write access to core risk rules is *weaker* than read access to dashboards), and any future issuance of a non-admin role token (service accounts, read-only operators) silently inherits full rule-write authority. `TokenData.role` defaults to `"admin"` (`security.py:46-49`), which makes any future token minted without an explicit role admin by default.
- Fix: use the role-checked dependency for rule mutations and drop the default role, e.g. in `backend/app/core/security.py:45-49`:
```python
class TokenData(BaseModel):
    username: str
    role: str = "viewer"      # no implicit admin
```
and in `controllers/rules.py` switch the four write endpoints to `Depends(get_current_admin_user)` (or add a `require_role("admin")` dependency that also accepts API keys bound to an admin-scoped key).

### [P2] `sql_query_timeout` cancels the in-flight request and then writes a 504 — a response-start race can emit two response-starts
- Location: `backend/app/main.py:370-396`
- Code:
```python
# backend/app/main.py:376-396
    try:
        response = await asyncio.wait_for(call_next(request), timeout=query_timeout)
        return response
    except TimeoutError:
        logger.error(
            "request_timeout", path=request.url.path, method=request.method, timeout=query_timeout
        )
        return JSONResponse(
            status_code=504,
```
- Root cause: `asyncio.wait_for` cancels the inner `call_next` task on timeout; Starlette's `BaseHTTPMiddleware` runs the downstream app in a separate task group and streams the response start through a memory stream (`starlette/middleware/base.py`). If the downstream app emitted `http.response.start` concurrently with the cancellation, the 504 `JSONResponse` is a **second** `http.response.start` on the same connection → `RuntimeError: Unexpected ASGI message 'http.response.start' sent, after response already completed`. Also, the timeout wraps the entire request (all route work), not just the SQL query, despite the name.
- Impact: slow-but-not-stuck requests can produce a broken connection plus a 500 instead of a clean 504, and the 30 s budget applies to non-DB work (e.g. outbound Blockscout calls) as well.
- Fix: scope the timeout to the database call rather than the whole request, or guard the 504 with a "response not yet started" flag. Minimal, in `backend/app/main.py`:
```python
    try:
        async with asyncio.timeout(query_timeout):
            response = await call_next(request)
        return response
    except TimeoutError:
        ...
```
and, if the 504 must be produced here, track whether the downstream already started a response.
- Confidence: suspicious

### [P3] CORS production filtering reads `os.environ` instead of the resolved setting, so it is skipped when `APP_ENV` comes from `.env`
- Location: `backend/app/config.py:135-152`
- Code:
```python
# backend/app/config.py:145-152
        if os.environ.get("APP_ENV") == "production":
            filtered = [o for o in origins if not o.startswith("http://localhost")]
            ...
            origins = filtered
            if "*" in origins:
                raise ValueError("CORS_ORIGINS cannot contain '*' in production")
        return origins
```
- Root cause: the validator branches on the raw environment variable, while the rest of the application branches on `settings.APP_ENV` / `settings.is_production` (`config.py:245-247`, `main.py:113`). pydantic-settings reads `.env` without exporting it into `os.environ`, so a `.env`-driven `APP_ENV=production` (the documented setup, `backend/.env.example:11`) leaves `os.environ["APP_ENV"]` unset → the localhost-origin filter and the `'*'` rejection never run. The exact `["*"]` case is still caught later by `validate_security()` (`config.py:280-281`).
- Impact: production deployments that define `APP_ENV` in `.env` can keep `http://localhost*` origins in the CORS allow-list (with `CORS_ALLOW_CREDENTIALS=true`, `backend/app/config.py:114`) without the intended rejection; the operator sees no warning. The `print("[SECURITY] Removed localhost origins…")` also bypasses the structured logger.
- Fix: branch on the model value instead of `os.environ`, e.g. in `backend/app/config.py:145`:
```python
        if (cls.model_fields["APP_ENV"].default or os.environ.get("APP_ENV")) == "production":
```
or, more robustly, move the production CORS rules into `Settings.validate_security()` (which already receives the fully-resolved settings) and delete the `os.environ` branch from the validator.
- Confidence: confirmed

### [P3] `X-RateLimit-Remaining` is computed from the L1-cached counter and can be stale by up to 60 s
- Location: `backend/app/core/security.py:723-745`; `backend/app/services/cache_service.py:150-168`
- Code:
```python
# backend/app/core/security.py:735-742
            cache_key = f"fidesorigin:rate_limit:{key}"
            count = await cache.get(cache_key)

            if count is None:
                return self.requests_per_minute

            return max(0, self.requests_per_minute - int(count))
```
- Root cause: `CacheService.get` returns the L1 in-memory copy first (`cache_service.py:150-156`, default L1 TTL 60 s), while the counter is only ever written to Redis by the Lua `INCR` (`security.py:659-664`). The L1 copy is therefore stale or absent, so the header under-reports the remaining quota (and `count is None` yields a full quota even when the client is at the limit).
- Impact: clients cannot trust `X-RateLimit-Remaining` for pacing; the header contradicts the actual 429 behaviour.
- Fix: read the counter straight from Redis, bypassing the L1 cache, e.g. in `backend/app/core/security.py:735`:
```python
            count = await cache.redis.get(cache_key)
```
(or invalidate the L1 entry after the Lua `INCR`).

### [P3] `ContentSizeLimitMiddleware` classifies failures by substring match and does not track whether a response already started
- Location: `backend/app/main.py:341-362`
- Code:
```python
# backend/app/main.py:341-362
        try:
            await self.app(scope, _sized_receive, send)
        except RuntimeError as e:
            if "too large" in str(e):
                await send(
                    {
                        "type": "http.response.start",
                        "status": 413,
                        ...
```
- Root cause: the middleware decides whether an exception is its own size error by testing the substring `"too large"` in the message, and it unconditionally sends a 413 response without checking whether `http.response.start` was already sent. Any unrelated `RuntimeError` whose text contains "too large" is misreported as 413, and a size error raised after the response started produces a second `http.response.start`.
- Impact: rare but confusing 413/500 mix-ups on large or malformed uploads; the 413 response also bypasses CORS (this middleware sits outside `CORSMiddleware`), so browser clients see a CORS failure instead of the size message.
- Fix: use a dedicated exception type and a `response_started` flag, e.g. in `backend/app/main.py`:
```python
class _BodyTooLarge(Exception):
    pass
...
                raise _BodyTooLarge()
...
        except _BodyTooLarge:
            if not response_started:
                await send({"type": "http.response.start", "status": 413, ...})
```
- Confidence: suspicious

### [P3] `validate_security()` runs after `init_db()` and `init_container()`, so a misconfigured production instance touches PostgreSQL and Redis before failing
- Location: `backend/app/main.py:46-56`
- Code:
```python
# backend/app/main.py:46-56
    try:
        if not is_testing:
            await init_db()
            logger.info("database_initialized")
        await init_container()
        logger.info("di_container_initialized")
        settings.validate_security()
```
- Root cause: the security gate is the last startup step, after `init_db()` has already run `Base.metadata.create_all` (`database.py:100-104`) and the DI container has connected to Redis.
- Impact: a production instance with a short/placeholder `SECRET_KEY` or the default `ADMIN_PASSWORD` still creates tables and opens Redis connections before the process exits — schema changes land in the database from an instance that is about to be rejected.
- Fix: validate first, then initialise:
```python
    try:
        settings.validate_security()
        if not is_testing:
            await init_db()
        await init_container()
```
- Confidence: confirmed

## Cross-module notes

**Claims from the two prior reports that I verified as genuinely fixed in the current code:**
- Refresh-token atomic JTI consumption — real: `security.py:179-230` uses one Redis Lua script (`GET` old JTI → compare family → `DEL` → `SET` new JTI → `SADD`/`EXPIRE` family set), and the family-revocation path is a single script too (`security.py:150-172`). Reuse deletes the whole family and fails closed (`security.py:220-230`); the store is required to be connected (`_require_refresh_store`, `security.py:103-114`), so storage outages fail closed rather than minting usable tokens.
- IP-based rate limiting with CIDR validation — the code is correct (`security.py:993-1019` uses `ipaddress.ip_network(..., strict=False)` and walks XFF right-to-left to the first untrusted hop, falling back to the peer on malformed input). It is inert only because `TRUSTED_PROXIES` ships empty (P1 finding above).
- Redis Lua lock ownership — real: `lock_manager.py:113-135` (release) and `:116-128` (extend) both compare the ownership token inside Lua, and `_stop_watchdog(resource, expected_token=token)` (`:116-126`) refuses to cancel another holder's watchdog.
- Lifespan cleanup — real for the container/WS path: `main.py:39-93` wraps `yield` in `try/finally` and cleans up on startup failure; `di.py:76-82` calls `close_all()`. Incomplete for the Redis singletons (P2 finding above).
- XAUTOCLAIM retry persistence — real: `message_queue.py:361-374` stores the attempt count in a Redis key with a 24 h TTL, and `acknowledge_message` deletes it on ACK (`message_queue.py:196-210`), so the DLQ threshold is reachable (1 initial attempt + 3 reclaims → DLQ at `MAX_RETRY_COUNT=3`).

**Producer/consumer drift found at the boundary of my scope (consumer files are outside my assigned scope, but the contract is in `core/security.py`):**
- `controllers/auth.py` keeps two *incompatible* representations of the same Redis key `fidesorigin:login_lockout:{username}`: the login Lua script uses it as a **hash** (`HGETALL`/`HSET`, `backend/app/controllers/auth.py:196-252`) while `_check_account_lockout` (`backend/app/controllers/auth.py:63-118`) and `_record_login_failure` (`backend/app/controllers/auth.py:124-170`) use it as a **string** (`GET`/`SET` with JSON). Both helpers are currently **dead code** (no call sites), so the mismatch is latent — but re-enabling either one will raise `WRONGTYPE` and silently fall back to the in-memory counter. Recommend deleting the two helpers or converting them to the hash representation.
- `backend/app/controllers/auth.py:378-390` calls `_consume_login_attempt` *before* password verification, keyed by the **attacker-supplied** username. Five unauthenticated requests against the real admin username therefore lock the admin out for 15 minutes — an unauthenticated availability attack. The lockout has no IP dimension and no CAPTCHA.
- `core/security.py` `get_current_user` returns the raw API key as the principal, and `controllers/rules.py` persists it (P1 finding above). `app/schemas.py:279-280` then exposes it in API responses.
- `app/core/logging.py` sanitiser: `_is_sensitive_key` (`:41-43`) is a substring match, so `created_by`/`updated_by`/`author` are **not** masked, while `token_count`/`authority` would be over-masked. The raw API key therefore survives the sanitiser (`app/repositories/rule_repository.py:87`).

**Configuration traps in the shipped deployment files (`backend/.env.example`, `backend/docker-compose.prod.yml`, `backend/Dockerfile`) — all in scope because they define the contract for `core/config.py` and `core/database.py`:**
- `DATABASE_URL` is documented in `docker-compose.prod.yml:86-88` and is honoured (`backend/app/config.py:39-41` → `validation_alias="DATABASE_URL"`), but `DATABASE_URL_SYNC` is documented under the wrong name (P2 finding above).
- All `List[str]` settings must be JSON arrays in `.env` — the comma-separated form shown in `.env.example:70` crashes the process (P0 finding above).
- `SECRET_KEY` must be ≥ 32 chars in **every** environment (`backend/app/config.py:265-269`), not only production; there is no `.env` in the repo, so a fresh checkout cannot start without exporting `SECRET_KEY`. That is intentional fail-closed behaviour, but it is not stated in `backend/.env.example` (which does include `SECRET_KEY`).
- `ALLOWED_HOSTS` is read from `os.environ` directly (`main.py:113-117`) and is *not* declared in `Settings`, unlike every other setting — a small inconsistency, but it works for the Render/Railway case it was added for.

## Not covered

- `apps/web` and `packages/ui` — out of scope by instruction; I did not read them. Consequently I could not verify that the frontend sends `X-CSRF-Token`, `X-Request-Signature`/`X-Request-Timestamp`, or the nonce my replay fix proposes, nor whether the CSRF-cookie flow in `security.py:334-392` is reachable from the UI at all.
- `app/services/websocket_manager.py` — the "WebSocket quota release" claim (LOOP report R2-03/R2-04/R3-01) is only verifiable there. I confirmed that `close_all()` and `cleanup_stale_connections()` exist and that `_close_client` calls `self.disconnect(client_id)` in a `finally` (`websocket_manager.py:240-290`), but I did not trace the accept/auth-failure paths that the report says leak the pending-auth quota, so I cannot confirm or refute R2-03.
- `app/services/cache_service.py`, `blockscout_service.py`, `alert_service.py`, `risk_engine*.py`, `repositories/*`, `controllers/*` (other than the interface checks listed above) were read only in the parts needed to verify in-scope contracts.
- `backend/alembic/*`, `backend/nginx.conf` (partially), `backend/docker-compose.yml`, `deploy.sh`, `backend/pyproject.toml` were inspected only where they define the deployment contract for `config.py`/`database.py`.
- I did not run the test suite, the build, or any install (read-only constraint), so the P0 findings are established from source + dependency metadata, not from an executed reproduction. No file in the repository was created, modified, or deleted.
