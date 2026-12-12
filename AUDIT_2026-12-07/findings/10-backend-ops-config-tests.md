I have complete coverage. Writing the final report.

## Files read

**Deployment/runtime configuration (all, complete):**
- `backend/Dockerfile` (79 L), `backend/nginx.conf` (206 L), `backend/docker-compose.yml` (166 L), `backend/docker-compose.prod.yml` (163 L), `backend/deploy.sh` (181 L), `backend/pyproject.toml` (56 L), `backend/requirements.txt` (39 L), `backend/requirements-dev.txt` (11 L), `backend/pytest.ini` (9 L), `backend/README.md` (171 L), `backend/DATABASE.md` (470 L), `backend/VPS_DEPLOY_GUIDE.md` (89 L)

**Test suite — every file under `backend/tests/` (complete):**
- `__init__.py` (22 L), `conftest.py` (263 L), `test_api.py` (239 L), `test_api_pending.py` (194 L), `test_chain_registry_service.py` (86 L), `test_contact_receipt.py` (68 L), `test_full_audit_regressions.py` (250 L), `test_lock_and_queue.py` (236 L), `test_loop_regressions.py` (487 L), `test_migrations.py` (240 L), `test_p2p3_fixes.py` (295 L), `test_risk_engine.py` (200 L), `test_risk_list_strategy.py` (75 L), `test_sanctioned_chain_authority.py` (63 L), `test_security_remediation.py` (132 L), `test_cache.py` (244 L), `FIXES.md` (57 L)

**Cross-check reads (evidence only, not full audits):** `backend/app/main.py`, `app/config.py`, `app/database.py`, `app/core/security.py`, `app/core/middleware.py`, `app/core/logging.py`, `app/core/di.py`, `app/controllers/{contact,monitor}.py`, `app/services/{cache_service,websocket_manager}.py`, `app/controllers/auth.py` (partial), `backend/alembic/env.py`, `backend/alembic.ini`, `backend/alembic/versions/000000000000_initial.py`, `001_initial.py`, `002_contact_inquiries.py`, `003_chain_keying.py` (complete), `backend/.gitignore`, repo-root `FULL_CODE_AUDIT_2026-12-06.md` + `LOOP_AUDIT_REPORT_2026-12-06.md` (claim lines only), `backend/.venv/.../_pytest/fixtures.py` (pytest fixture-resolution source, to confirm/refute a suspected defect).

## Findings

### [P0] `deploy.sh` aborts at line 102 — `command -v "docker compose"` can never succeed
- Location: `backend/deploy.sh:42`, `backend/deploy.sh:101`
- Code:
```bash
check_command() {
    if ! command -v "$1" &> /dev/null; then
        log_error "$1 未安装，请先安装"
        exit 1
    fi
}
...
check_command docker
check_command docker compose
```
- Root cause: `command -v` treats its argument as a *single* command name. `"docker compose"` (with the space) is looked up as one filename in `PATH`, never found, so the function always reports "docker compose 未安装" and `exit 1` — regardless of whether Compose v2 is installed.
- Impact: The documented one-click production deploy (`VPS_DEPLOY_GUIDE.md:47` → `./deploy.sh`) always terminates before doing anything. This is a hard launch blocker for the only automated deploy path in the repo.
- Fix: `check_command docker` plus a real subcommand probe: `docker compose version >/dev/null 2>&1 || { log_error "Docker Compose v2 未安装"; exit 1; }`.
- Confidence: confirmed

### [P0] nginx container cannot start — TLS cert path is hardcoded to a directory that does not exist
- Location: `backend/nginx.conf:94`, `backend/docker-compose.prod.yml:133`
- Code:
```nginx
        ssl_certificate /etc/nginx/ssl/cert.pem;
        ssl_certificate_key /etc/nginx/ssl/key.pem;
```
```yaml
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
      - ./ssl:/etc/nginx/ssl:ro # Mount SSL certificates (optional)
```
- Root cause: `ssl_certificate` is mandatory for a TLS server block; nginx aborts at startup with "cannot load certificate" if the file is missing. `backend/ssl/` does not exist in the repo (verified by glob), and the compose comment calls the mount "optional" — it is not. Nothing in `deploy.sh` or `VPS_DEPLOY_GUIDE.md` provisions certificates (certbot is mentioned only as a manual later step, `VPS_DEPLOY_GUIDE.md:75`).
- Impact: `docker compose -f docker-compose.prod.yml up -d` (deploy.sh step 6) leaves nginx in a crash loop; the only ingress to the API is gone, and `docker compose up` returns non-zero → `set -e` aborts the deploy.
- Fix: make the cert path configurable (e.g. `/etc/nginx/ssl/${NGINX_CERT_FILE}` with a default), document a mandatory "issue certs before first `up`" step in `VPS_DEPLOY_GUIDE.md`, and change the misleading "(optional)" comment; or ship a self-signed placeholder so the stack boots and the guide explains replacing it.
- Confidence: confirmed

### [P0] Alembic can never run — `env.py` builds a *sync* engine from the *async* `DATABASE_URL`
- Location: `backend/alembic/env.py:29`, `backend/alembic/env.py:44`
- Code:
```python
def get_database_url() -> str:
    """从配置获取数据库 URL"""
    return settings.DATABASE_URL
...
async def run_migrations_online() -> None:
    configuration = config.get_section(config.config_ini_section)
    configuration["sqlalchemy.url"] = get_database_url()
    connectable = AsyncEngine(
        engine_from_config(
            configuration,
            prefix="sqlalchemy.",
            poolclass=pool.NullPool,
            future=True,
        )
    )
```
- Root cause: `settings.DATABASE_URL` is the asyncpg URL (`postgresql+asyncpg://…`, set that way in `docker-compose.yml:14` and `docker-compose.prod.yml:86-87`). `engine_from_config()` builds a **synchronous** engine, which SQLAlchemy rejects for an async dialect (`InvalidRequestError`), and `AsyncEngine()` additionally asserts its wrapped engine is not async. The intended sync URL exists (`Settings.DATABASE_URL_SYNC`, `backend/app/config.py:50`) but is never read by Alembic — and it could not work either: no `psycopg2`/`psycopg` is in `requirements.txt` (verified by grep over `backend/`).
- Impact: `alembic upgrade head` fails in every environment. `deploy.sh:145` suppresses the error with `2>/dev/null` and silently falls back to `init_db()` (`create_all`), so production tables are created **without** `alembic_version`. On the next deploy the real `alembic upgrade head` would try to `CREATE TABLE address_risks …` on existing tables and fail permanently, and migration `003`'s chain re-keying (`ethereum` → `sepolia`) would never be applied.
- Fix: In `env.py` use `create_async_engine(get_database_url(), poolclass=pool.NullPool)` (and `await conn.run_sync(do_run_migrations)`), or point it at `DATABASE_URL_SYNC` and add `psycopg[binary]` to `requirements.txt`. Remove the `2>/dev/null` in `deploy.sh:145` so migration failures abort the deploy instead of falling back.
- Confidence: confirmed

### [P0] Production rejects every request whose Host is not hardcoded to `fidesorigin.com` — the documented VPS deploy returns 400 everywhere
- Location: `backend/app/main.py:119`, `backend/VPS_DEPLOY_GUIDE.md:62`
- Code:
```python
    _default_hosts = ["fidesorigin.com", "www.fidesorigin.com", "api.fidesorigin.com"]
    _extra_hosts = [h.strip() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()]
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=_default_hosts + _extra_hosts)
```
- Root cause: `TrustedHostMiddleware` answers `400 Invalid host header` for any Host outside that list. nginx forwards the client's Host verbatim (`nginx.conf:131 proxy_set_header Host $host;`), and the deploy guide tells the operator to point their own domain at the VPS and edit `server_name`. `ALLOWED_HOSTS` is never set in `docker-compose.prod.yml`, `deploy.sh`, or the guide.
- Impact: Following `VPS_DEPLOY_GUIDE.md` as written (own domain, `nginx.conf` `server_name` edited) yields a fully deployed stack that answers `400` on every single request, including `/health`.
- Fix: Add `ALLOWED_HOSTS` to the prod `.env` template and to the guide's "必须修改的变量" block, and/or make the compose pass `ALLOWED_HOSTS: ${ALLOWED_HOSTS:?set your domain}`; document that it must equal the public host.
- Confidence: confirmed

### [P1] WebSocket location drops every inherited proxy header — Host becomes `backend`, X-Forwarded-For never reaches the app
- Location: `backend/nginx.conf:167`, `backend/nginx.conf:171`
- Code:
```nginx
        location /api/v1/monitor/stream {
            proxy_pass http://backend;

            # WebSocket 必要头
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection "upgrade";
```
- Root cause: nginx inherits `proxy_set_header` from the enclosing level *only if the current level defines none*. Because this location defines two, the server-level block (`Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Forwarded-Port`, `nginx.conf:131-136`) is **not** inherited; Host defaults to `$proxy_host` (`backend`) and no client IP is forwarded. The same applies to `location /ws/` (`nginx.conf:183-186`). The prior audit's M-28 ("已修复 / 对齐 /api/v1/monitor/stream") fixed only the *path*, not the header inheritance.
- Impact: In production the WS handshake is rejected by `TrustedHostMiddleware` (Host `backend` → 400). Independently, the app loses the client IP for WS traffic, and the WS location also loses the `/api/` rate limit (a more specific location overrides, and `limit_req` is not defined at server level).
- Fix: Repeat the full header set inside the WS locations, or move `Upgrade`/`Connection` to the server level with `map $http_upgrade $connection_upgrade { default upgrade; '' close; }`, and add an explicit `limit_req` to the WS location.
- Confidence: confirmed

### [P1] Application rate limiter collapses into one global 60 req/min bucket for the whole deployment
- Location: `backend/app/config.py:159`, `backend/app/core/security.py:888`, `backend/docker-compose.prod.yml:80`
- Code:
```python
    TRUSTED_PROXIES: List[str] = Field(
        default_factory=list,
        description="可信代理 IP 列表（CIDR 或精确 IP），用于解析 X-Forwarded-For"
    )
```
```python
    direct_ip = request.client.host if request.client else "unknown"
    forwarded_for = request.headers.get("X-Forwarded-For", "")
    if not forwarded_for:
        return direct_ip
    if not networks:
        logger.warning("client_ip_trusted_proxies_empty")
        return direct_ip
```
- Root cause: With nginx in front, `request.client.host` is the nginx container address and `X-Forwarded-For` is only honoured when the peer is listed in `TRUSTED_PROXIES`, which defaults to `[]` and is never set in `docker-compose.prod.yml` (only `DB_HOST`/`REDIS_HOST` are injected at `:84-85`; the `.env` file must supply it). Every request therefore shares the key `ip:<nginx-ip>`.
- Impact: `RATE_LIMIT_REQUESTS_PER_MINUTE=60` becomes a **global** budget for all users and all routes: normal traffic is rejected with 429, and one client can exhaust the budget for everyone (denial of service). The edge limits (`nginx.conf:55-56`) are per-client-IP and correct, so the app-level limit only adds a global choke point.
- Fix: Set `TRUSTED_PROXIES=["172.28.0.0/16"]` (the subnet fixed in `docker-compose.prod.yml:151-155`) in the prod `.env`, add it to the compose `environment:` block, and document it in `VPS_DEPLOY_GUIDE.md`.
- Confidence: confirmed

### [P1] No test in the suite performs a single state-changing request — CSRF, request-signing and rule-write authorization are entirely unverified
- Location: `backend/tests/test_api.py:224`, `backend/tests/conftest.py:194`
- Code:
```python
    response = await client.post("/health")
    # CSRF 中间件跳过带 Authorization header 的请求
    assert response.status_code == 405  # Method Not Allowed
```
```python
    if noauth_marker:
        # [Fix #7] 仅在 noauth 标记时绕过认证和安全中间件
        async def mock_get_current_api_key():
            return "test-api-key"
```
- Root cause: A grep for `client.(post|put|patch|delete)` across `backend/tests/` returns exactly one hit — `POST /health`, which asserts 405. No endpoint is ever exercised with POST/PUT/PATCH/DELETE, so `csrf_protection_middleware`, `request_signature_middleware` (HMAC write signing) and the authorization on `POST/PATCH/DELETE /api/v1/rules` (7 write endpoints, `app/controllers/rules.py:132-269`) are never executed by any test. The `noauth` fixture additionally replaces the signature middleware with a pass-through (`conftest.py:206-209`).
- Impact: The three controls protecting every mutating endpoint (CSRF, HMAC signing, role/credential check) have zero regression coverage; a change that disables them would keep the suite green. This directly contradicts the prior audit's "160 passed" as evidence of protection.
- Fix: Add tests that POST/PATCH/DELETE against `/api/v1/rules` and `/api/v1/contact` in three variants — missing CSRF header → 401; wrong `X-Request-Signature` → 401; valid credentials + signature → 200 — and keep them **outside** the `noauth` marker.
- Confidence: confirmed

### [P1] The VPS guide's environment block cannot boot the app — `JWT_SECRET` is never read and `DATABASE_URL` uses a sync driver
- Location: `backend/VPS_DEPLOY_GUIDE.md:26`, `backend/VPS_DEPLOY_GUIDE.md:29`
- Code:
```env
DATABASE_URL=postgresql://fides:fides_password@postgres:5432/fides_db

# JWT Secret — 必须随机生成，至少 64 字符
JWT_SECRET=your-random-64-char-secret-here-change-me
```
- Root cause: (a) The application reads `SECRET_KEY` (`app/config.py:184-188`); `JWT_SECRET` appears nowhere in `backend/app` (grep) — following the guide leaves `SECRET_KEY` empty, and `validate_security()` raises "SECRET_KEY is required" at startup. (b) `DATABASE_URL` is consumed verbatim by `create_async_engine` (`app/database.py:31-39`); the `postgresql://` (sync) URL makes SQLAlchemy raise "The asyncio extension requires an async driver to be used". (c) The guide also uses database `fides_db`/user `fides`, while `docker-compose.prod.yml:18-22` creates `fidesorigin/fidesorigin`.
- Impact: An operator following the guide gets a container that exits at startup (or cannot connect), with error messages that point nowhere near the guide's mistake.
- Fix: Correct the guide to `DATABASE_URL=postgresql+asyncpg://fidesorigin:<pw>@postgres:5432/fidesorigin?sslmode=require`, replace `JWT_SECRET` with `SECRET_KEY` (and add `ADMIN_USERNAME`, `API_KEY`, `API_KEY_PEPPER`, `ALLOWED_HOSTS` to the required list, matching `backend/app/config.py:262-292`).
- Confidence: confirmed

### [P2] Production compose has no migration service; migrations run *after* the API is already serving, with no backup and no rollback
- Location: `backend/docker-compose.prod.yml:80`, `backend/deploy.sh:145`, `backend/deploy.sh:175`
- Code:
```bash
docker compose -f "$COMPOSE_FILE" up -d
...
if docker compose -f "$COMPOSE_FILE" exec -T backend alembic upgrade head 2>/dev/null; then
```
- Root cause: `docker-compose.prod.yml` defines only postgres/redis/backend/nginx — no one-shot `migration` service and no ordering guarantee. `deploy.sh` starts the whole stack (step 6) and only then migrates inside the already-running backend container (step 8), i.e. the API serves traffic against the previous schema during the migration window. There is no pre-migration `pg_dump`, and step 11 runs `docker image prune -f`, deleting the previous image and with it the rollback artefact.
- Impact: Schema changes land under live traffic; a failed migration leaves a half-migrated database with no recorded backup, and the rollback path is destroyed by the image prune. This is also the ordering gap the earlier audit report claimed to have addressed.
- Fix: Add a `migration` service to the prod compose (like the dev one) and run it *before* `up -d` of the backend (`docker compose run --rm migration`), take a `pg_dump` first, drop the `image prune` (or keep the previous image tagged), and document the downgrade path.
- Confidence: confirmed

### [P2] The dev-compose `migration` service cannot reach the database
- Location: `backend/docker-compose.yml:156`
- Code:
```yaml
    environment:
      # [K3-Audit Fix] Force SSL for database connections
      - DATABASE_URL_SYNC=postgresql://fidesorigin:${POSTGRES_PASSWORD}@db:5432/fidesorigin?sslmode=require
    depends_on:
      db:
        condition: service_healthy
    profiles:
      - migration
```
- Root cause: Only `DATABASE_URL_SYNC` is provided. `Settings.DATABASE_URL` then falls back to building `postgresql+asyncpg://fidesorigin:…@localhost:5432/fidesorigin` (`app/config.py:53-68`) — `localhost` inside the migration container, not the `db` service — and `Alembic` does not read `DATABASE_URL_SYNC` at all (see the P0 above). The service is also behind `profiles: [migration]`, so `docker compose up -d` never runs it, while `README.md:32` documents `docker-compose --profile migration run --rm migration` as *the* migration step.
- Impact: The documented migration command fails (connection refused to `localhost:5432`, plus the async/sync engine defect), so a fresh database never gets migrated — while `deploy.sh` silently substitutes `create_all`.
- Fix: Give the migration service `DATABASE_URL=postgresql+asyncpg://…@db:5432/…` (and `DB_HOST: db`), and make Alembic use it.
- Confidence: confirmed

### [P2] The whole test suite requires a live PostgreSQL with hardcoded credentials; no SQLite fallback exists
- Location: `backend/tests/conftest.py:15`, `backend/tests/conftest.py:36`, `backend/tests/test_migrations.py:12`
- Code:
```python
os.environ.setdefault("TEST_DATABASE_URL", "postgresql+asyncpg://fidesorigin:fidesorigin@localhost:5432/fidesorigin_test")
...
test_engine = create_async_engine(
    TEST_DATABASE_URL,
    poolclass=NullPool,
)
```
- Root cause: The session-scoped autouse fixture `setup_test_database` (`conftest.py:41-52`) creates every table on a real server at `localhost:5432` with the password `fidesorigin`, and the `db_session` fixture truncates all tables before each test. `aiosqlite` is in `requirements-dev.txt` but is used only by `test_contact_receipt.py`; the shared fixtures have no offline mode. The `pgserver` wheel present in `backend/.venv` is not declared in `requirements-dev.txt` and is not referenced by any test file.
- Impact: CI/verification of the backend depends on an external service that is neither declared nor provisioned by the repo; the "160 passed" result is reproducible only on a machine with a specific local PostgreSQL. The suite also hardcodes the DB password in three places (`tests/__init__.py:9`, `conftest.py:15`, `test_migrations.py:12`).
- Fix: Add a `pytest` fixture that boots an ephemeral PostgreSQL (or `pgserver`) / falls back to SQLite+aiosqlite, and source the URL from an env var with no hardcoded password; declare `pgserver` in `requirements-dev.txt` if it is the intended mechanism.
- Confidence: confirmed

### [P2] `test_migrations.py` never runs a migration — Alembic scripts are untested and `003`'s downgrade is not the inverse of its upgrade
- Location: `backend/tests/test_migrations.py:18`, `backend/alembic/versions/003_chain_keying.py:24`
- Code:
```python
TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL", "postgresql+asyncpg://fidesorigin:fidesorigin@localhost:5432/fidesorigin_test")
...
    engine = create_async_engine(TEST_DATABASE_URL, poolclass=None)
```
```python
def upgrade() -> None:
    for table in _TABLES:
        op.execute(f"UPDATE {table} SET chain = 'sepolia' WHERE chain = 'ethereum'")
...
def downgrade() -> None:
    for table in _TABLES:
        op.execute(f"UPDATE {table} SET chain = 'ethereum' WHERE chain = 'sepolia'")
```
- Root cause: The file inspects the schema that the conftest fixture created via `Base.metadata.create_all`; no `alembic upgrade`/`downgrade` is ever executed, so migrations `001`/`002`/`003` have no test at all despite the module's name and docstring ("测试迁移前向兼容性、回滚和数据完整性"). Additionally `003`'s downgrade is not a true inverse: upgrade maps `ethereum → sepolia`, downgrade maps *every* `sepolia` row → `ethereum`, so rows that were natively `sepolia` are relabelled `ethereum` on rollback.
- Impact: The one migration that performs a destructive data rewrite (chain keys) has neither an execution test nor a reversible-downgrade guarantee; a rollback silently mislabels chain keys, mixing mainnet/testnet data — the exact outcome `003`'s own docstring says the migration exists to prevent.
- Fix: Add a test that runs `alembic upgrade head` on an empty database, asserts `alembic_version`, then `alembic downgrade -1` and asserts the chain keys round-trip; make `003.downgrade()` restore only the rows the upgrade touched (e.g. via a marker column or by tracking the affected set).
- Confidence: confirmed

### [P2] Several tests cannot fail — tautological or structurally vacuous assertions inflate the "160 passed" count
- Location: `backend/tests/test_lock_and_queue.py:235`, `backend/tests/test_api.py:217`, `backend/tests/test_migrations.py:174`
- Code:
```python
        for num, string in tier_map.items():
            assert tier_map[num] == string
```
```python
    # 由于会尝试从 Blockscout 获取，可能返回 404 或 500
    assert response.status_code in [404, 500, 200]
```
```python
            result = await conn.execute(text("SELECT COUNT(*) FROM risk_rules WHERE name = 'test_migration'"))
            count = result.scalar()
            assert count >= 0
```
- Root cause: `test_tier_number_to_string` asserts a locally defined dict against itself (production code is never called); `test_get_transaction_not_found` accepts 200/404/500, so it passes even with the transaction-lookup feature removed; `count >= 0` is true for every integer. Two more of the same class: `test_migrations.py:141 assert isinstance(fks, dict)` (the `except Exception: pass` at `:135-136` swallows the inspection errors that would make it meaningful) and `test_risk_engine.py:168-179 test_rules_cache_ttl`, which calls the method twice and asserts nothing at all.
- Impact: These tests contribute to the "160 passed" headline while providing no signal; a reviewer counting green tests over-estimates coverage. Roughly 6 of the 160 are in this class.
- Fix: Delete `test_tier_number_to_string` or point it at the production mapping; tighten `test_get_transaction_not_found` to `assert response.status_code in (404, 500)` and assert the error code; replace `count >= 0` with `assert count == 1`; assert `mock_db.execute.call_count == 1` in `test_rules_cache_ttl`.
- Confidence: confirmed

### [P2] Assertions guarded by `if` never run when the response shape differs
- Location: `backend/tests/test_p2p3_fixes.py:119`
- Code:
```python
        response = await client.get("/api/v1/transaction/invalid-tx-hash")
        data = response.json()
        
        # 生产环境不应包含 traceback 或内部实现细节
        if "error" in data:
            error_msg = str(data.get("error", ""))
            assert "traceback" not in error_msg.lower()
```
- Root cause: The only assertions in `test_production_error_response_hides_details` sit inside a conditional with no `else`. If the endpoint returns a body without an `error` key (e.g. FastAPI's `{"detail": …}` shape), the test executes zero assertions and passes. The same file has two more tests whose assertions cannot fire: `test_no_duplicate_methods_in_blockscout_service` (`:210-222`, whose `pytest.fail` branch is unreachable — `inspect.getmembers` yields unique names, a duplicate definition simply overwrites) and `test_monitor_cleanup_before_return` (`:277-291`, which walks the **whole module** for any `ast.Delete` node instead of checking `monitor_stream` for a `del` preceding a `return`).
- Impact: The claimed P2/P3 production-hygiene guarantees ("production error response hides details", "API key cleanup happens before return") are asserted by tests that will not fail if the behaviour regresses.
- Fix: Assert unconditionally (e.g. `assert "error" in data` first, then the content checks), and rewrite the AST tests to inspect the `monitor_stream` function body and compare `del` statement positions against `return` statements.
- Confidence: confirmed

### [P2] Test-local `MonkeyPatch` is never undone — class-level strategy map is mutated for the rest of the session
- Location: `backend/tests/test_full_audit_regressions.py:154`
- Code:
```python
    engine = RiskEngineService(None, None, None, None, None, None, None)
    monkeypatch = pytest.MonkeyPatch()
    monkeypatch.setitem(engine.STRATEGIES, "test", HugeStrategy)
    score, _ = await engine._evaluate_rule("0x0", "sepolia", SimpleNamespace(name="test"))
    assert score == 100
```
- Root cause: A `pytest.MonkeyPatch()` is constructed manually and never `.undo()`-ed (pytest's own `monkeypatch` fixture is not used). `STRATEGIES` is a class attribute of `RiskRuleStrategy`, so the `"test"` entry survives the test and remains registered for every later test in the session.
- Impact: Cross-test state leakage — the exact failure mode the audit brief asks about. A later test that iterates `STRATEGIES` sees an extra entry, and a later test that evaluates a rule named `test` silently uses the 1000-point strategy.
- Fix: Use the built-in `monkeypatch` fixture (auto-undone) or `monkeypatch.setitem(RiskRuleStrategy.STRATEGIES, ...)` on the class, or wrap the mutation in a `try/finally: mp.undo()`.
- Confidence: confirmed

### [P2] The `noauth` marker erases authorization evidence for every test that uses it, and it is inconsistent about which dependency it overrides
- Location: `backend/tests/conftest.py:194`, `backend/tests/test_api.py:212`
- Code:
```python
    if noauth_marker:
        # [Fix #7] 仅在 noauth 标记时绕过认证和安全中间件
        async def mock_get_current_api_key():
            return "test-api-key"
        
        async def mock_get_current_user():
            return "test-user"
        
        app.dependency_overrides[get_current_api_key] = mock_get_current_api_key
        app.dependency_overrides[get_current_user] = mock_get_current_user
```
- Root cause: The marker replaces the two general auth dependencies but not `get_current_admin_user` (used by `/api/v1/contact/{id}/receipt` and the two dashboard endpoints) — so admin-only endpoints *are* still authorized in tests, while everything else is not. Three of the five `noauth` tests target endpoints whose only protection is `get_current_user` (e.g. `/api/v1/monitor/stats`, `app/controllers/monitor.py:357`): `test_get_monitor_stats` (`test_api.py:212`) asserts 200 under the bypass, so the endpoint's 401 behaviour is never observed.
- Impact: "160 passed" contains no evidence that `/api/v1/monitor/stats`, `/api/v1/rules*`, `/api/v1/address/*` reject unauthenticated callers — the only 401 assertions in the suite (`test_api.py:138-183`) cover a single transaction endpoint.
- Fix: Keep `noauth` for happy-path tests, but add a companion unauthorized test per protected endpoint class that does **not** carry the marker, asserting 401/403 for missing, invalid and expired credentials; alternatively parameterise the marker to select which dependency to stub.
- Confidence: confirmed

### [P2] Dependency hygiene: no hashes, no declared audit tool, floating image tags — the "pip-audit clean" claim is not reproducible from the repo
- Location: `backend/requirements.txt:1`, `backend/requirements-dev.txt:1`, `backend/Dockerfile:8`
- Code:
```
# FidesOrigin Backend 依赖
# Python 3.11+
...
fastapi==0.165.0
starlette==1.10.0
uvicorn[standard]==0.27.1
```
```dockerfile
FROM python:3.11-slim AS builder
```
- Root cause: (a) `requirements.txt` pins versions but carries no `--hash` entries and no lock file, so a compromised or re-tagged artifact can enter the build. (b) `pip-audit` appears in neither `requirements.txt` nor `requirements-dev.txt`, and is **not installed** in `backend/.venv` (site-packages listing) — so `pip-audit -r requirements.txt` (LOOP_AUDIT_REPORT_2026-12-06.md:112`) cannot be reproduced from the repo's declared tooling. (c) All image tags are floating (`python:3.11-slim`, `postgres:15-alpine`/`16-alpine`, `redis:7-alpine`, `nginx:1.25-alpine`) and none is digest-pinned. (d) `starlette==1.10.0` is pinned independently of `fastapi==0.165.0`, overriding FastAPI's own compatible range.
- Impact: The "pip-audit 无已知漏洞" line in both prior reports is not auditable from the repository, and the build is exposed to tag drift (a re-pushed `python:3.11-slim` changes the shipped runtime).
- Fix: Add `pip-audit` (pinned) to `requirements-dev.txt`, generate a hash-pinned lock file (`pip-compile --generate-hashes`) and audit that, pin images by digest, and let FastAPI own the Starlette constraint.
- Confidence: confirmed

### [P2] `DATABASE_URL_SYNC` is dead configuration pointing at an uninstalled driver
- Location: `backend/app/config.py:43`, `backend/app/config.py:70`
- Code:
```python
    DATABASE_URL_SYNC_VALUE: Optional[str] = Field(
        default=None, validation_alias="DATABASE_URL_SYNC", description="同步数据库URL"
    )
...
    @cached_property
    def DATABASE_URL_SYNC(self) -> str:
        """同步数据库 URL（用于 Alembic，首次访问后缓存）"""
        if self.DATABASE_URL_SYNC_VALUE:
            return self.DATABASE_URL_SYNC_VALUE
        from sqlalchemy.engine import URL
        return URL.create(
            drivername="postgresql",
```
- Root cause: The property is documented as "用于 Alembic", but Alembic reads `DATABASE_URL` (`backend/alembic/env.py:29`) and no other module reads `DATABASE_URL_SYNC` (grep over `backend/app` shows only its definition). Its `postgresql://` scheme resolves to the psycopg2 dialect, and `psycopg2`/`psycopg` is not in `requirements.txt` (grep over `backend/` → no match). It is nevertheless set in both compose files (`docker-compose.yml:15`, `docker-compose.prod.yml:88`), so operators believe TLS-terminated sync connectivity is in force when nothing reads it.
- Impact: A misleading configuration surface: the "sync DB URL" is configured in two environments but is inert, and any future code that does use it fails immediately with a missing-driver error.
- Fix: Either point Alembic at it and add `psycopg[binary]` to `requirements.txt`, or delete the property and the two compose variables so there is one authoritative database URL.
- Confidence: confirmed

### [P3] Deployment documentation contradicts the repository and publishes default credentials
- Location: `backend/DATABASE.md:38`, `backend/DATABASE.md:22`, `backend/README.md:19`
- Code:
```
  - 邮箱: admin@fidesorigin.com
  - 密码: admin_secret_2026
...
  - 密码: fidesorigin_secret_2026
```
- Root cause: `DATABASE.md` publishes default passwords for pgAdmin/Adminer, references `cp .env.db.example .env` (file absent) and compose profiles `adminer`/`tools`/`monitoring`/`backup` that do not exist in `docker-compose.yml` (only `migration` does), and states "PostgreSQL 15" while production compose uses 16. `README.md:4` and `VPS_DEPLOY_GUIDE.md:19` instruct `cp .env.example .env`, but `backend/.env.example` does not exist (verified by glob) — and `backend/deploy.sh:105-115` aborts when both `.env` and `.env.example` are missing.
- Impact: A fresh clone cannot be configured by following the docs; the documented credentials encourage shipping default secrets, and `deploy.sh` stops at step 2.
- Fix: Add `backend/.env.example` (and `.env.db.example` if the DB flow is kept) with placeholders, remove the literal passwords from `DATABASE.md`, and align the documented compose profiles and PostgreSQL version with the actual files.
- Confidence: confirmed

### [P3] The dev compose publishes the API on all interfaces, bypassing nginx TLS, rate limits and security headers
- Location: `backend/docker-compose.yml:10`
- Code:
```yaml
  api:
    build: .
    container_name: fidesorigin-api
    ports:
      - "8000:8000"
```
- Root cause: Unlike `docker-compose.prod.yml:107` (`'127.0.0.1:8000:8000'`), the dev compose binds the API to `0.0.0.0`, and `README.md:25` presents `docker-compose up -d` as the recommended deployment.
- Impact: If that compose file is used on a public host, the API is reachable over plaintext HTTP with no edge rate limiting, no HSTS and no `X-Forwarded-For` handling — while the file's own comments advertise SSL/TLS hardening.
- Fix: Bind the dev compose to `127.0.0.1:8000:8000` as well, or add a prominent "local development only" warning and a `docker-compose.prod.yml` pointer.
- Confidence: confirmed

### [P3] No edge connection cap, fixed worker count, and no worker recycling
- Location: `backend/nginx.conf:11`, `backend/nginx.conf:55`, `backend/Dockerfile:63`
- Code:
```nginx
events {
    worker_connections 1024;
    use epoll;
    multi_accept on;
}
```
```dockerfile
CMD ["gunicorn", \
     "-k", "uvicorn.workers.UvicornWorker", \
     "-w", "4", \
```
- Root cause: There is no `limit_conn`/`limit_conn_zone` (only `limit_req`), so the number of concurrent WebSocket connections is bounded only by the app (100 per worker, `app/services/websocket_manager.py:51`), and gunicorn runs a fixed 4 workers on any host with no `--max-requests`/`--max-requests-jitter` (worker memory growth and long-lived connection churn are unhandled).
- Impact: On a 2-CPU VPS (the documented target) 4 workers oversubscribe the CPU; on a larger host the app's 100-connection cap is multiplied 4× and idle workers are never recycled.
- Fix: Add `limit_conn_zone` + `limit_conn` for the WS location, set workers from the CPU count at start-up (or document `-w 4` as a fixed choice), and add `--max-requests 1000 --max-requests-jitter 100`.
- Confidence: confirmed

### [P3] `pyproject.toml` carries a second, conflicting pytest configuration that pytest never reads
- Location: `backend/pyproject.toml:44`, `backend/pytest.ini:3`
- Code:
```toml
[tool.pytest.ini_options]
asyncio_mode = "auto"
asyncio_default_fixture_loop_scope = "session"
```
```ini
[pytest]
asyncio_mode = auto
asyncio_default_fixture_loop_scope = function
```
- Root cause: `pytest.ini` takes precedence over `pyproject.toml`'s `[tool.pytest.ini_options]`, so the `session` loop scope in pyproject is dead configuration and the effective scope is `function` — a real difference for the session-scoped async fixtures that declare `loop_scope="session"` explicitly (`conftest.py:41`, `tests/test_contact_receipt.py:19`).
- Impact: A maintainer editing pyproject will see no effect; the two sources can silently diverge (they already do).
- Fix: Delete the `[tool.pytest.ini_options]` block from `pyproject.toml` and keep `pytest.ini` as the single source of truth.
- Confidence: confirmed

## Cross-module notes

- **The "160 backend tests passing" claim is numerically accurate but weak as evidence.** Counting `def test_` across `backend/tests/` yields exactly **160** test functions in 14 files (`test_loop_regressions.py` 20, `test_p2p3_fixes.py` 21, `test_cache.py` 25, `test_lock_and_queue.py` 19, `test_risk_engine.py` 15, `test_migrations.py` 13, `test_full_audit_regressions.py` 13, `test_api.py` 9, `test_api_pending.py` 8, `test_chain_registry_service.py` 4, `test_security_remediation.py` 4, `test_sanctioned_chain_authority.py` 3, `test_risk_list_strategy.py` 5, `test_contact_receipt.py` 1) — matching `FULL_CODE_AUDIT_2026-12-06.md:98`. However ≥6 of them cannot fail (P2 findings above), no mutating request is ever issued, no migration is ever executed, and the whole suite needs a live PostgreSQL. "160 passed" therefore substantially overstates the protection actually under test.
- **"pip-audit 无已知漏洞" is not reproducible from the repo.** `pip-audit` is absent from `requirements.txt`/`requirements-dev.txt` and is not installed in `backend/.venv`; `requirements.txt` has no hashes, so there is no lock artefact to audit. The claim may have been true when produced, but it is not auditable now.
- **"M-28 nginx WebSocket 路由已修复" is only half true.** `nginx.conf:167` now matches the FastAPI route (`app/controllers/monitor.py:71` prefix + `:71` `@router.websocket("/stream")` → `/api/v1/monitor/stream`) — the path fix is real. The header-inheritance defect the same block introduces was not part of that fix and still breaks the endpoint in production (P1 above).
- **Alembic revision graph is sound.** `000000000000` → `001` → `002` → `003` is a single linear chain with one head (`alembic/versions/001_initial.py:7` sets `down_revision = '000000000000'`, `003_chain_keying.py:13` sets `down_revision = '002'`), so the duplicate-baseline problem referenced in the migration's comment is genuinely fixed. `000000000000_initial.py` is a deliberate no-op.
- **Suspicion checked and refuted:** I initially suspected `tests/test_contact_receipt.py` inserted its row into a different database than the endpoint reads (module-level SQLite `db_session` vs conftest's Postgres `db_session`). Reading pytest 9.2's own source (`backend/.venv/Lib/site-packages/_pytest/fixtures.py:2378 getfixturedefs`, `:1971 getfixtureclosure`) shows fixture lookup is anchored on the **item**, and `fixturedefs[-1]` is the most specific definition — so the module-level `db_session` wins for both the test *and* the `client` fixture. The test is consistent; no finding raised.
- **Application-level controls that do hold up** (checked while cross-checking nginx/FastAPI parity): non-root runtime user with `chown`ed app dir (`Dockerfile:46-56`), `cap_drop: ALL` + `no-new-privileges` (`docker-compose.prod.yml:97-101`), `restart: unless-stopped` on every long-lived service, `client_max_body_size 10M` exactly matching `MAX_BODY_SIZE_BYTES = 10_485_760`, `/docs`, `/redoc` and `/openapi.json` disabled unless `APP_ENV=development` (`backend/app/main.py:107-110`), CSRF cookie `secure=True`/`samesite=strict`, HMAC-peppered API-key lookup with constant-time compare, refresh-token family revocation, fail-closed refresh store, request-body size limiting enforced at the ASGI layer, `cap_drop`/`no-new-privileges` on the backend, and no secrets baked into any image layer.
- **Rate-limit units disagree across layers** (not raised as a finding, informational): nginx allows 10 r/s on `/api/` and 60 r/m elsewhere; the app allows 60 r/m per (currently collapsed) IP; the per-API-key quota lives in `APIKey.rate_limit`. With `TRUSTED_PROXIES` unset these multiply into an unpredictable effective budget.

## Not covered

- `apps/web` and `packages/ui` — explicitly out of scope for this audit; no frontend behaviour (e.g. whether the web client sends `X-CSRF-Token`/`X-Request-Signature`, which the backend requires for all `/api/v1/*` writes) was checked.
- `backend/app/**` was read for cross-checking only (nginx↔FastAPI route parity, `TrustedHostMiddleware`, `CORS`, rate limiting, CSRF/HMAC middleware, `CacheService` semantics, `WebSocketManager` caps, DI container, auth controller). It was **not** audited line-by-line for its own defects; the P1/P2 application findings above are cited only because a deployment file makes them reachable or because they invalidate a deployment claim.
- **No test suite, build, install, container or network operation was executed** (per the read-only constraint). All statements about test outcomes are derived from reading the test code, the application code, and pytest 9.2's fixture-resolution source; I did not observe the suite's actual pass/fail result, so the claim "160 passed" remains unverified by execution, and the pre-existing `backend/_r5_verify.py` script and `backend/.render-autodeploy-probe` (a stray, explicitly-deletable probe note) were not run.
- `backend/AUDIT_REPORT.md`, `backend/REFACTOR_SUMMARY.md`, `backend/tests/FIXES.md` (read), `docs/**`, `.github/workflows/**`, `data-sync/**`, `contracts/**`, `sdk/**` — not audited.
- Docker/Compose runtime behaviour (whether nginx actually refuses to start on the missing certificate, whether `docker compose up` returns non-zero) was reasoned from configuration, not observed; there is no Docker daemon in this environment.
- `pgserver` (installed in `backend/.venv`, undeclared in `requirements-dev.txt`) was not investigated as a test-harness mechanism; I only established that no test file references it.