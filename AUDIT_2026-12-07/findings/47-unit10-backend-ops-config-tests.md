# findings/47 —— 审查单元 10 收口（backend ops / config / tests）

- 归档日期：2026-12-09
- 原始报告：`AUDIT_2026-12-07/findings/10-backend-ops-config-tests.md`（427 行，22 条）
- 审查范围：`backend/` 的部署与运维配置（Dockerfile / nginx.conf / 两个 compose / deploy.sh /
  pyproject.toml / requirements*.txt / pytest.ini / README / DATABASE.md / VPS_DEPLOY_GUIDE.md）
  与 `backend/tests/` 全部 21 个文件。`backend/app/**` 仅作交叉核对（findings/10 明确未逐行审查
  app 层；本批发现的 app 层缺陷一律单列新条目，不静默并入）。
- 本批不做任何链上写操作、不做任何删除操作、不安装任何运行时依赖。

## 一、本批最重要进展：backend 测试套件首次真正执行

findings/10 原文写着「No test suite, build, install, container or network operation was
executed... the claim "160 passed" remains unverified by execution」。该限制本批解除：

- 手段：`backend/.venv` 里的 `pgserver`（0.1.4）在本机起一个临时 PostgreSQL，
  在**同一个 Python 驱动进程**内完成「起库 + 建角色 + 建库 + 跑 pytest」
  （pgserver 每次 `get_server()` 端口都不同，跨进程必然连不上）。
- 驱动脚本：`.verify/scratch/run-backend-pytest.py`
- 基线结果：**221 passed, 3 skipped, 1 warning in 171.11s**，`PYTEST_EXIT=0`
- 本批改完后复跑：**222 passed, 3 skipped, 1 warning in 171.55s**，`PYTEST_EXIT=0`
  （+1 = 新增的 `test_alembic_downgrade_chain_renders_offline`；
  `test_tier_number_to_string` 改名为 `test_risk_level_enum_matches_production_contract`，净 0）

## 二、findings/10 原有 22 条定性

### 2.1 P0（4 条）—— 全部 FIXED（2026-12-08 批次已修，本批只做重验，未改动）

| # | 条目 | 证据 |
|---|---|---|
| 1 | `deploy.sh` 的 `command -v "docker compose"` 永远失败 | `backend/deploy.sh:45-59` 拆成 `check_command()`（只查单个可执行名）+ `check_docker_compose()`（真实 `docker compose version` 探测）；`:158-159` 调用 |
| 2 | nginx TLS 证书路径硬编码到不存在的目录 | `backend/deploy.sh:85-102` `check_tls_certificates()` fail-closed 预检，`:177` 调用；指南步骤 3 标为必做；`backend/ssl/` 只保留 `.gitkeep`（`ssl/*.pem` 等被 `.gitignore` 忽略） |
| 3 | Alembic 用同步 engine 读异步 URL | `alembic/env.py`（108 行）改 `create_async_engine` + `connection.run_sync(do_run_migrations)`，新增 `_to_async_url()`；`deploy.sh` 不再 `2>/dev/null` |
| 4 | `TrustedHostMiddleware` 硬编码 `fidesorigin.com` | `backend/app/main.py:119` 读 `ALLOWED_HOSTS`；`docker-compose.prod.yml:92` `ALLOWED_HOSTS: ${ALLOWED_HOSTS:?...}` 缺失即报错 |

### 2.2 P1（4 条）—— 全部 FIXED（同上）

| # | 条目 | 证据 |
|---|---|---|
| 1 | WS location 丢继承代理头 | `nginx.conf` 两个 WS location 显式重设完整头部集合 + `limit_req zone=api_limit burst=50 nodelay`；`map $http_upgrade $connection_upgrade` 已提到 http 层 |
| 2 | 限流塌成全局单桶 | `docker-compose.prod.yml` `TRUSTED_PROXIES: '["172.16.0.0/12"]'`（覆盖 `networks.ipam.subnet: 172.28.0.0/16`） |
| 3 | 无任何状态变更请求测试 | `test_audit2026_core.py` / `test_audit2026_report_review.py` / `test_audit2026_ops.py` 大量 `client.post(...)`，含 `POST /api/v1/rules/` 的 5 个变体（缺签名 / 签名错 / 缺 CSRF / 非 admin / 齐全→201） |
| 4 | VPS 指南 env 块无法启动 | 指南改用 `SECRET_KEY`（明确注明「应用从未读取 JWT_SECRET」）、`DB_*` 与 compose 一致、`DATABASE_URL` 必须 asyncpg、`ALLOWED_HOSTS` / `TRUSTED_PROXIES` / `CORS_ORIGINS` / `ADMIN_*` 全部列入 |

### 2.3 P2（10 条）—— 6 FIXED / 4 PARTIAL

| # | 条目 | 定性 | 依据 |
|---|---|---|---|
| 1 | prod compose 无 migration 服务 / 无备份 / prune 删回滚镜像 | **FIXED（本批）** | `docker-compose.prod.yml` 新增 profile 门控的 `migration` 服务；`deploy.sh` 改为「先起 postgres/redis → `pg_isready` 轮询 → `pg_dump` 备份 → `--profile migration run --rm migration` → 再 `up -d`」；第 11 步 `docker image prune -f` 已移除 |
| 2 | dev-compose migration 服务连不上库 | **FIXED（2026-12-08，本批重验）** | `docker-compose.yml:140-147` migration 服务现给 `DATABASE_URL=postgresql+asyncpg://...@db:5432/fidesorigin`；仍挂 `profiles: [migration]` |
| 3 | 整套测试需实时 PostgreSQL，无 SQLite 回落 | **PARTIAL** | `requirements-dev.txt` 现声明 `pgserver==0.1.4`（本批实测可用）；但 `conftest.py:15` / `backend/tests/__init__.py:9` / `test_migrations.py:12` 三处仍硬编码口令 `fidesorigin`，且仍无 SQLite 回落 |
| 4 | `test_migrations.py` 从不跑迁移 | **PARTIAL** | 见下 |
| 5 | 恒真断言 | **FIXED（本批）** | 5 处全部收紧，见 §四 T12–T16 |
| 6 | `if` 守卫的断言永不执行 | **FIXED（本批）** | 3 处全部重写，见 §四 T15 |
| 7 | 测试内 `MonkeyPatch` 从不 undo | **FIXED（本批）** | `test_full_audit_regressions.py` 改用内建 `monkeypatch` fixture，见 §四 T11 |
| 8 | `noauth` 标记抹掉授权证据 | **PARTIAL** | 见下 |
| 9 | 依赖卫生 | **PARTIAL** | 见下 |
| 10 | `DATABASE_URL_SYNC` 死配置 | **FIXED（本批）** | `docker-compose.yml` 两处已移除（替换为说明注释）；`.env.example` 的 `DATABASE_URL_SYNC_VALUE` 已注释掉并更正「Alembic 迁移使用」的错误注释 |

**#4 的重验结论（findings/10 原文已过时）**：原文称「no `alembic upgrade`/`downgrade` is ever
executed」。实测 `tests/test_audit2026_services.py:301` 的 `migrated_schema` fixture 真的以子进程
执行 `[sys.executable, "-m", "alembic", "-c", "alembic.ini", "upgrade", "head"]`，三个用例消费它
（`test_migration_chain_matches_orm_models` / `test_address_risks_id_is_uuid_in_migrated_schema` /
`test_transactions_value_column_is_wide_enough`）。因此 **upgrade 早已有真实执行覆盖**；
真正的缺口是 **downgrade 从未被执行** —— 本批补上（见 §四 T6）。
`test_migrations.py` 本身仍只 inspect conftest `create_all` 建出的 schema，模块名与 docstring
（「测试迁移前向兼容性、回滚和数据完整性」）仍名不副实。

**#8 的重验结论**：`noauth` 标记仍在（`conftest.py:194-215` 只覆盖 `get_current_api_key` /
`get_current_user`，**不覆盖** `get_current_admin_user` —— 后者现在恰好是新增鉴权测试依赖的正确
行为）。全仓现有 **13 处非 `noauth` 的 401 断言**：`test_api.py:142/166/180`（缺/无效/过期 API Key）、
`test_audit2026_ops.py:98/110/123/137`（规则写：缺签名 / 签名错 / 缺 CSRF / 非 admin）、
`test_audit2026_report_review.py:157/166/178`（举报列表与审核：未鉴权 / 非 admin x2）、
`test_audit2026_core.py:198/218/479`（CSRF 不匹配 / 错误信封 / 重放）、
`test_contact_receipt.py:45`（`in (401, 403)`）。
**仍缺**：`/api/v1/monitor/stats`（`test_api.py:232` 仍带 `noauth` 断言 200）与
`/api/v1/address/*` 没有未授权用例。

**#9 的重验结论**：(c) 浮动镜像 tag 已由 findings/45 固定为 digest（`backend/Dockerfile` 两个
`FROM python:3.11-slim@sha256:703284...`；dev compose `postgres:15-alpine@sha256:4d19eae3...` /
`redis:7-alpine@sha256:7f7d30b7...`；prod compose `postgres:16-alpine@sha256:a0aa83bb...` /
`redis:7-alpine@sha256:7f7d30b7...` / `nginx:1.25-alpine@sha256:516475cc...`）。
(b) `pip-audit` 本批已声明（见 §四 T1）。**(a) `requirements.txt` 无 `--hash` 仍存在**；
**(d) `starlette==1.10.0` 独立于 `fastapi==0.165.0` 仍存在**。

### 2.4 P3（4 条）—— 3 FIXED / 1 PARTIAL

| # | 条目 | 定性 | 依据 |
|---|---|---|---|
| 1 | 部署文档与仓库矛盾 / 发布默认凭据 | **FIXED（本批，含证据更正）** | 见下 |
| 2 | dev compose 把 API 发布到全接口 | **FIXED（本批）** | `docker-compose.yml` 的 `api.ports` 由 `"8000:8000"` 改为 `"127.0.0.1:8000:8000"`；PyYAML 复核通过 |
| 3 | 无边缘连接上限 / 固定 worker / 无回收 | **PARTIAL** | `nginx.conf` 新增 `limit_conn_zone $binary_remote_addr zone=conn_limit:10m` + 两个 WS location 各加 `limit_conn conn_limit 20`；`Dockerfile` CMD 新增 `--max-requests 1000 --max-requests-jitter 100`。**worker 数仍固定 `-w 4`**（未改为按 CPU 推导：容器 CPU 配额与宿主机核数不一致，文档化的 2 核 VPS 上 `2*CPU+1` 会超订） |
| 4 | `pyproject.toml` 第二份 pytest 配置 | **FIXED（本批）** | `[tool.pytest.ini_options]` 整块删除，替换为说明注释；`pytest.ini` 成为唯一来源 |

**#1 的证据更正（重要）**：findings/10 原文与上一轮工作记录都写「`backend/.env.example`
不存在（glob 零命中）」。**这是工具假象** —— `tools.glob` 跳过点文件（`backend/.env*` 返回
`No files matched`），而 `tools.read` 成功读出 114 行内容。文件一直存在。
但它**缺两项生产必需变量**（见 §三 N37），且 `.env.example` / `DATABASE.md` 的其余矛盾本批
已全部修正：

- `DATABASE.md:38` / `:44` 公开发布的 `admin_secret_2026` / `fidesorigin_secret_2026` 已删除
- `DATABASE.md:21` `cp .env.db.example .env` —— 该文件不存在（`tools.read` ENOENT），已改为 `cp .env.example .env`
- `DATABASE.md:28-31` 的 `adminer` / `tools` / `monitoring` / `backup` 四个 profile —— `docker-compose.yml` 只有 `migration`（`grep profiles` 唯一命中 `:160`），已改为只留 `migration`
- `DATABASE.md:9` 「PostgreSQL 15」—— dev 用 15-alpine、prod 用 16-alpine，已改写
- `DATABASE.md:272-286`「备份服务已配置为每天凌晨2点自动执行」+ `BACKUP_RETENTION_DAYS` —— 仓库无 backup 服务、无定时任务、该 env 零读取方（grep 仅命中本批新写的文档），已改写
- `DATABASE.md:296`「启用 Prometheus 监控后」—— 无 `monitoring` profile，已改写
- `DATABASE.md:81` `sanctions_list`（单数）—— ORM 与 004 迁移均为 `sanctions_lists`，已更正
- `DATABASE.md:11` 「pgAdmin 4」—— 无该服务，已删除

## 三、本批新发现 4 条（N37–N40）

### N37（P2）`backend/.env.example` 缺两项生产必需变量 —— 照模板配置必然失败

- 位置：`backend/.env.example`（修复前 114 行 / 5,031 B）
- 证据：
  - `backend/app/config.py:356-357` `validate_security()` 在 `APP_ENV == "production"` 时要求
    `API_KEY_PEPPER` 非空且 `>= 32` 字符；模板**完全没有这一项**
  - `docker-compose.prod.yml:92` `ALLOWED_HOSTS: ${ALLOWED_HOSTS:?ALLOWED_HOSTS must be set...}`；
    模板**完全没有这一项**
  - `VPS_DEPLOY_GUIDE.md:43` / `:53` 两项都列进了「必须修改的变量」，模板却没提供
- 影响：`cp .env.example .env` 之后按指南只改 `DB_PASSWORD` / `ADMIN_PASSWORD`，
  生产实例会在 `validate_security()` 处退出；即便补上 pepper，`docker compose -f
  docker-compose.prod.yml up` 也会在变量插值处直接报错。
- 处置：**已修** —— 补 `API_KEY_PEPPER=YOUR_API_KEY_PEPPER_HERE_CHANGE_THIS` 与
  `ALLOWED_HOSTS=fidesorigin.com,www.fidesorigin.com,api.fidesorigin.com`。
  同时补上 `ADMIN_PASSWORD` 的读取路径说明（见 §四 T2）。

### N38（P2）`.env.example` 发布的占位符密钥能通过 `validate_security()`

- 位置：`backend/.env.example` + `backend/app/config.py`
- 证据（修复前）：`validate_security()` 只拒绝两个硬编码占位符 ——
  `API_KEY == "dev-api-key-change-in-production"`（`backend/app/config.py:370`）与
  `ADMIN_PASSWORD in ("", "CHANGE_ME_IN_PRODUCTION", "Your_Str0ng!AdminP@ssw0rd")`（`config.py:371`）。
  而模板发布的 `SECRET_KEY=YOUR_32CHAR_PLUS_RANDOM_SECRET_KEY_HERE_CHANGE_THIS` 有 **51 字符**，
  通过 `len(self.SECRET_KEY) < 32` 的长度校验；`API_KEY` / `HMAC_SECRET` 的占位符同样通过。
  `HMAC_SECRET` 留空时还会回退到 `SECRET_KEY`（`core/security.py:493`、`:1248`）。
- 影响：运维只改 `DB_PASSWORD` / `ADMIN_PASSWORD` 就能上线一个**密钥全部公开**的生产实例。
- 处置：**已修** —— `config.py` 新增模块级 `_PLACEHOLDER_SECRETS`（4 个模板占位符），
  在 `APP_ENV == "production"` 分支末尾逐字段拒绝。**仅生产生效，开发/测试不变。**
- 实测（`.verify/scratch/probe-f47-placeholder.py`）：
  基线（真实值）通过；`SECRET_KEY` / `API_KEY` / `API_KEY_PEPPER` / `HMAC_SECRET`
  四个占位符逐个注入**全部被拒**，错误文案为
  `<FIELD> (still set to the placeholder published in .env.example)`；
  `APP_ENV=development` + 占位符 `SECRET_KEY` 仍通过（`DEV_UNAFFECTED_OK`）。

### N39（P3）`003` / `004` 的 downgrade 不是 upgrade 的真逆

- 位置：`backend/alembic/versions/003_chain_keying.py:31-33`、
  `backend/alembic/versions/004_align_models_and_migrations.py:120-155`
- 证据（`alembic downgrade head:base --sql` 离线渲染的 SQL，本批实测 rc=0）：
  - `003.downgrade()` 对三张表执行 `UPDATE <t> SET chain = 'ethereum' WHERE chain = 'sepolia'`，
    把**所有** `sepolia` 行（含原生 sepolia）改回 `ethereum`；`003.upgrade()` 写入的
    `risk_level = 'UNKNOWN'`（`003:26-29`）在 downgrade 中**完全没有被撤销**。
  - `004.downgrade()` 的 `DO $$` 块**丢弃 `address_risks.id`（UUID）并重建为全新
    `BIGSERIAL`** —— 既有主键值不可逆丢失。源码注释自认「UUID 值不可逆地映射为自增序号」。
    对比：同函数的 `transactions.value` 收窄**有** `IF NOT EXISTS (SELECT 1 FROM transactions
    WHERE value >= 10^18)` 保护，作者对数据丢失是有意识的，`id` 这一处是接受的取舍。
- 处置：**不改**（改迁移语义风险高于收益）—— 归档披露。回滚前必须先 `pg_dump`
  （`deploy.sh` 本批已加迁移前备份，见 §四 T5）。

### N40（P2）迁移链不创建 `api_keys` / `audit_logs`，唯一的一致性测试恰好排除它们

- 位置：`backend/alembic/versions/`（9 个 revision）、`backend/tests/test_audit2026_services.py:55-59`
- 证据：
  - `grep "api_keys|audit_logs" backend/alembic/versions` → **No matches found**
  - `op.create_table` 全量命中只有 `001`（`address_risks` / `transactions` / `risk_rules` /
    `risk_events` / `address_reports` / `system_configs`）、`002`（`contact_inquiries`）、
    `005`（`addresses` / `address_relationships`），加 `004` 的裸 SQL `CREATE TABLE sanctions_lists`
  - `app/database.py:150-152` `init_db()` 执行 `Base.metadata.create_all` —— 生产靠它兜底建
    `api_keys` / `audit_logs`（`main.py:51-53` 在 `TESTING != true` 时调用）
  - `test_audit2026_services.py:65` `EXTERNAL_TABLES = frozenset({"api_keys", "addresses", "audit_logs"})`，
    而 `test_migration_chain_matches_orm_models` 算的是
    `missing = orm_tables - db_tables - EXTERNAL_TABLES` —— **缺口被这行排除名单掩盖**
  - `scripts/init-db.sql` 已于 findings/21 停用（`:36` fail-closed `RAISE EXCEPTION`），
    原注释「由 scripts/init-db.sql 提供」已失效
- 影响：`alembic upgrade head` **不是**完整的 schema provisioning，与
  `scripts/init-db.sql:36` 的重定向文案（「Provision the schema with `cd backend && alembic
  upgrade head` instead」）和 `VPS_DEPLOY_GUIDE.md` 矛盾；`create_all` 仍是生产必需且不受
  版本控制，未来对 `api_keys` / `audit_logs` 的任何迁移都没有基线。
  **不是上线阻塞**（`init_db()` 兜底），但属于维护性缺陷。
- 处置：**不改**（补迁移属 findings/11 范围，且需新增 revision + 连带改 `EXTERNAL_TABLES`）
  —— 归档披露，并已更正 `test_audit2026_services.py:55-59` 的失效注释
  （明确写出「排除名单保留是因为缺口本身存在」，**集合本身不变**）。

## 四、逐条修复明细（本批实际改动 18 个文件）

| 编号 | 文件 | 改动 |
|---|---|---|
| T1 | `backend/requirements-dev.txt` | 声明 `pgserver==0.1.4`（实测可用，本批跑通 222 用例的机制）+ `pip-audit==2.10.1` |
| T2 | `backend/.env.example` | 补 `API_KEY_PEPPER` / `ALLOWED_HOSTS`；`DATABASE_URL_SYNC_VALUE` 注释掉并更正「Alembic 迁移使用」的错误注释；补异步 `DATABASE_URL` 写法说明；补 `ADMIN_PASSWORD` 的 `os.environ` 读取路径说明（`env_file=".env"` 不导出到 `os.environ`，裸跑 uvicorn 需 `set -a; . ./.env; set +a`） |
| T3 | `backend/app/config.py` | 新增 `_PLACEHOLDER_SECRETS` + 生产分支逐字段拒绝（见 N38） |
| T4 | `backend/docker-compose.yml` | `api.ports` → `127.0.0.1:8000:8000`；两处死 `DATABASE_URL_SYNC` 移除（替换为说明注释） |
| T5 | `backend/docker-compose.prod.yml` + `backend/deploy.sh` | 新增 profile 门控 `migration` 服务；`deploy.sh` 改为「build backend+migration → `up -d postgres redis` → `pg_isready` 轮询（30 次 / 60 s，替代固定 `sleep 5`）→ `pg_dump` 到 `backend/backups/pre-migrate-<ts>.sql.gz`（失败即中止）→ `--profile migration run --rm migration`（失败即中止并打印回滚命令）→ `up -d`」；第 11 步 `docker image prune -f` 移除 |
| T6 | `backend/tests/test_migrations.py` | 新增 `test_alembic_downgrade_chain_renders_offline()`：子进程跑 `alembic downgrade head:base --sql`，断言 rc=0 且 9 个 revision 各出现一次 `Running downgrade <rev> ->` |
| T7 | `backend/pyproject.toml` | 删除死 `[tool.pytest.ini_options]` 块 |
| T8 | `backend/nginx.conf` | `http` 层加 `limit_conn_zone $binary_remote_addr zone=conn_limit:10m`；两个 WS location 各加 `limit_conn conn_limit 20` |
| T9 | `backend/Dockerfile` | gunicorn CMD 加 `--max-requests 1000 --max-requests-jitter 100` |
| T10 | `backend/DATABASE.md` | 见 §2.4 #1 |
| T11 | `backend/tests/test_full_audit_regressions.py` | `test_rule_score_is_clamped_to_factor_contract` 改用内建 `monkeypatch` fixture；`setitem` 目标改为显式 `RiskEngineService.STRATEGIES`（findings/10 原文写的是 `RiskRuleStrategy`，**有误** —— `risk_engine_service.py:383` 证实 `STRATEGIES` 是 `RiskEngineService` 的类属性） |
| T12 | `backend/tests/test_lock_and_queue.py` | `test_tier_number_to_string`（自断言 + 只有 4 档）→ `test_risk_level_enum_matches_production_contract`（断言 `RiskLevel` 5 档成员与取值 + str 枚举语义） |
| T13 | `backend/tests/test_api.py` | `in [404, 500, 200]` → `in (404, 500)` + 断言响应体含 `error` |
| T14 | `backend/tests/test_migrations.py` | `assert count >= 0` → `== 1`；`get_fks` 去掉 `except Exception: pass`，改为断言 `address_relationships` 有 2 条指向 `addresses` 的外键（`source_address_id` / `target_address_id`） |
| T15 | `backend/tests/test_p2p3_fixes.py` | 三处：`test_production_error_response_hides_details` 改为对整个响应体无条件断言 + 要求 `status_code >= 400`；`test_no_duplicate_methods_in_blockscout_service` 改用 AST 统计类体内 `def` 节点（`inspect.getmembers` 名字天然唯一，原 `pytest.fail` 分支不可达）；`test_monitor_cleanup_before_return` 改为只在 `monitor_stream` 函数体内查找 `ast.Delete` 且要求被删名字含 `api_key` |
| T16 | `backend/tests/test_risk_engine.py` | `test_rules_cache_ttl` 的 `>= 1` → `== 1`，并补上原本完全缺失的第二段断言（TTL 内第二次调用不得再查库 + `cached_rules == []`） |
| T17 | `backend/tests/test_audit2026_services.py` | 更正 `EXTERNAL_TABLES` 上方引用已停用 `scripts/init-db.sql` 的失效注释（**集合本身不变**） |
| T18 | `backend/.gitignore` | 新增 `backups/` 与 `*.sql.gz` —— `deploy.sh` 本批开始写 `backups/pre-migrate-*.sql.gz`（`pg_dump` 全量转储，含 `api_keys` 查找哈希、`contact_inquiries` 用户邮箱等全部业务数据），而 `backend/.gitignore` 与根 `.gitignore` 此前**都没有忽略该目录**（已逐行读两份文件确认） |
| T19 | `backend/tests/test_audit2026_services.py` | 模块 docstring 改为 raw 字符串（`r"""`）—— 原 docstring 第 22 行 `& "<root>\backend\.venv\Scripts\python.exe"` 含非法转义 `\.` / `\S` / `\p`（Python 3.12 `SyntaxWarning`，未来版本将升级为 `SyntaxError`），且 `\backend` 的 `\b` 被解析为**退格符**，docstring 渲染结果损坏（详见 §十 的 N41） |

### 4.1 依赖声明的核实方式（不臆造版本号）

- `pgserver`：从 `backend/.venv` 的 dist-info 读出确切版本 **0.1.4**（`importlib.metadata.version`）。
- `pip-audit`：本机 venv **没有 `pip` 模块**（`python -m pip` → `No module named pip`），
  无法直接验证解析。改用
  `uv pip install --dry-run --python backend/.venv/Scripts/python.exe pip-audit==2.10.1`
  —— **Resolved 29 packages / Would install 22 packages，零冲突、零降级**。
  版本号取自 PyPI JSON API（`info.version = 2.10.1`，`requires_python >= 3.10`）。

## 五、验证

| 项 | 结果 |
|---|---|
| backend 全量 pytest（pgserver 临时 PostgreSQL） | **222 passed, 3 skipped, 1 warning in 171.55s**，`PYTEST_EXIT=0`（基线 221 / 3 / 171.11s） |
| 新增 `test_alembic_downgrade_chain_renders_offline` | 通过（离线渲染 rc=0，9 个 revision 全部命中） |
| 手工前置验证 `alembic upgrade head --sql` / `downgrade head:base --sql` | 均 rc=0（写测试前先验证，避免写出跑不起来的用例） |
| `_PLACEHOLDER_SECRETS` 行为 | 生产 4/4 拒绝、基线通过、开发不受影响（`.verify/scratch/probe-f47-placeholder.py`） |
| 两个 compose 文件 PyYAML 语义核验 | `YAML_OK`；`api.ports=["127.0.0.1:8000:8000"]`；prod `migration.profiles=["migration"]`；两文件均已无 `DATABASE_URL_SYNC` |
| `uv pip install --dry-run pip-audit==2.10.1` | Resolved 29 / Would install 22，无冲突无降级 |
| 18 个改动文件行尾 | 全部纯 LF / 无 BOM / 无孤立 CR / 以换行结尾 |
| `pgserver==0.1.4` 的 Python 版本覆盖 | PyPI 确认 `requires_python >= 3.9`，提供 cp39 / cp310 / cp311 / cp312 的 macOS x86_64+arm64、manylinux x86_64、win_amd64 wheel —— Dockerfile 与 CI 用的 3.11 有 wheel，不会让 `pip install -r requirements-dev.txt` 失败 |

**未验证（无 Docker daemon）**：`docker-compose.prod.yml` 的 `migration` 服务、`deploy.sh` 的新顺序、
`nginx.conf` 的 `limit_conn`、`Dockerfile` 的 `--max-requests` 均**只做静态分析**，
本机无法观察运行时行为。`deploy.sh` 亦无 bash 可做 `bash -n` 语法检查。

## 六、需用户知悉（5 项）

1. **`deploy.sh` 的部署顺序已改变** —— 现在先只起 `postgres` / `redis`，迁移成功后才起
   `backend` / `nginx`。迁移失败会在后端对外服务之前中止（此前是 API 已用旧 schema 服务过
   请求之后才失败）。首次执行会在 `backend/backups/` 留下一个 `pre-migrate-*.sql.gz`。
2. **`docker image prune -f` 已从 `deploy.sh` 移除** —— 不再自动回收旧镜像（此前会删掉上一个
   backend 镜像，即回滚产物）。需要回收空间时由运维手动执行。
3. **dev compose 的 `8000` 现在只绑 `127.0.0.1`** —— 局域网内其它机器无法再直连 dev API。
4. **`--max-requests 1000` 会周期性断开长连 WebSocket** —— worker 回收触发 lifespan
   shutdown（`ws_manager.close_all()` 向所有客户端发 `1001 Server shutting down`），
   已配 `--graceful-timeout 60` 留出关闭时间。客户端必须能自动重连。
5. **生产环境新增 4 项启动校验** —— `.env.example` 的 4 个占位符密钥现在会被
   `validate_security()` 拒绝。**存量部署若仍在使用这些字面量，升级后会启动失败**（这是
   有意的 fail-closed）。

## 七、新增待决策

1. **N39**：`003` / `004` 的 downgrade 非真逆 —— 是否补一个「记录被改动行」的映射表使回滚可逆
   （改迁移语义），还是接受现状只靠 `pg_dump`。
2. **N40**：是否补 `009` 迁移创建 `api_keys` / `audit_logs`，让 `alembic upgrade head` 成为
   完整的 provisioning 路径（需连带改 `EXTERNAL_TABLES`）。
3. **P2-3 残余**：三处硬编码测试口令 `fidesorigin` 是否改为纯 env 注入；是否加 SQLite 回落。
4. **P2-8 残余**：是否为 `/api/v1/monitor/stats` 与 `/api/v1/address/*` 补未授权用例。
5. **P2-9 残余**：`requirements.txt` 是否加 `--hash` 锁定；`starlette==1.10.0` 是否与
   `fastapi==0.165.0` 解耦。
6. **P3-3 残余**：gunicorn worker 数是否改为按容器 CPU 配额推导。

## 八、全局计数

`findings/06-25` 的 P2/P3 共 **319 条**。本批前累计逐条核实 **154 条**
（§30.8：138 + findings/09 的 16）。本批补上 findings/10 的 **14 条**（10 P2 + 4 P3）：

- 累计逐条核实：**154 + 14 = 168 条**
- 剩余未逐条核实：**319 - 168 = 151 条**

findings/10 汇总：**4 P0 FIXED / 4 P1 FIXED / 10 P2 = 6 FIXED + 4 PARTIAL /
4 P3 = 3 FIXED + 1 PARTIAL**；本批新发现 4 条（N37 FIXED / N38 FIXED / N39 未修 / N40 未修）。

## 九、产物

- 本文件：`AUDIT_2026-12-07/findings/47-unit10-backend-ops-config-tests.md`
- `AUDIT_2026-12-07/SUMMARY.md` §31
- 驱动与探针（`.verify/scratch/`）：`run-backend-pytest.py`、`probe-f47-alembic.py`、
  `probe-f47-pypi.py`、`probe-f47-placeholder.py`、`verify-f47-compose.py`、`eol-check-f47.cjs`

## 十、收尾复核（2026-12-10）

本批归档后做了一轮独立复核，结论如下。

### 10.1 最终复跑（4 处晚编辑 + N41 之后）

上一轮记录的「222 passed」早于 4 处编辑（T17 注释、`deploy.sh` 的 `show_info()` 提示、
`backend/.gitignore` 的 T18、`Dockerfile` 的 `--graceful-timeout` 与注释）。本轮补跑：

| 轮次 | 结果 |
|---|---|
| 晚编辑之后、N41 之前 | **222 passed, 3 skipped, 2 warnings in 171.51s**，`PYTEST_EXIT=0` |
| N41 修复之后（最终） | **222 passed, 3 skipped, 1 warning in 171.69s**，`PYTEST_EXIT=0` |

中间那次多出来的第 2 个警告是 `tests/test_audit2026_services.py:22` 的
`SyntaxWarning: invalid escape sequence '\.'` —— 见 §10.2 的 N41。

### 10.2 N41（P3）—— 已修

`backend/tests/test_audit2026_services.py` 的模块 docstring 不是 raw 字符串，第 22 行

    & "<root>\backend\.venv\Scripts\python.exe" -m pytest -q tests/test_audit2026_services.py

含三处非法转义 `\.` / `\S` / `\p`（Python 3.12 报 `SyntaxWarning`，后续版本将升级为
`SyntaxError`）；第 21、22 行的 `\backend` 里 `\b` 是**合法**转义，被解析成退格符
（U+0008），docstring 渲染出来的命令是坏的。

实测（`.verify/scratch/probe-n41-docstring.py`）：

- 修复前：`warnings.simplefilter('error', SyntaxWarning)` 下 `compile()` 抛
  `SyntaxError: invalid escape sequence '\.'`
- 修复后（首行改为 `r"""`）：`SYNTAX_WARNING=none`；`DOC_HAS_BACKSPACE=False`；
  `DOC_HAS_LITERAL_BACKSLASH_B=True`；`DOC_HAS_LITERAL_DOT_VENV=True`

退格符损坏已**实测**（`.verify/scratch/probe-n41-backspace.py`：把首行还原成 `"""` 后重新
`ast.get_docstring`）：`PRE_DOC_HAS_BACKSPACE=True`、`PRE_DOC_HAS_LITERAL_BACKSLASH_B=False`，
退格符位于 docstring 第 752 字符，上下文为 `Set-Location <root>\x08ackend` 与
`& "<root>\x08ackend\.venv\Scripts\py…` —— 即第 21、22 两行的 `\backend` **都**被解析成
退格符，字面量 `\backend` 在修复前的 docstring 里根本不存在。

该缺陷此前被 `__pycache__` 的 `.pyc` 缓存掩盖（缓存有效时不重新编译、不发
`SyntaxWarning`），T17 编辑改了文件 mtime 才触发重编译暴露出来。

### 10.3 T1–T19 与只读快照的哈希比对

对 19 个改动条目覆盖的 18 个唯一文件做 sha256 比对（当前 vs `.audit-backup-20261207`）：

- **18 / 18 全部与快照不同**
- **`backend/tests/test_audit2026_services.py` 在快照里不存在**（按 basename 全树搜索亦零命中）
  —— 该文件由更早的审查批次新建，因此**没有快照基线可比**；T17 / T19 的「改前状态」只能靠
  本报告正文与该批次的记录还原，**不能靠快照回滚**。

### 10.4 归档数字更正

`findings/47` 的实测尺寸与上一轮记录不符（本轮 5 处修订 + T19 行之后、追加本节之前）：

- 上一轮记录：24,157 B / 272 行
- 本轮修订 + T19 之后、**追加本节之前**实测：**25,492 B / 278 LF**（无 BOM / 无 CRLF /
  无孤立 CR / 以换行结尾）
- **本文件终值（追加 §十 之后）：30,899 B / 371 LF**

`SUMMARY.md` 在追加 §31.9 之前实测 **153,072 B / 1,839 LF**（上一轮记录 152,943 B / 1,838 行）；
**追加 §31.9 之后终值：154,821 B / 1,860 LF**。
另修正 `SUMMARY.md` 两处与本文件不一致的数字：§31.5「17 个改动文件」→「18 个」；
§31.6「需用户知悉（4 项）」→「5 项」并补回被漏掉的 `--max-requests` WebSocket 条目。

### 10.5 `pgserver` / `pip-audit` 在仓库内零消费方

- `.github/**` 全量 grep `pip-audit|pip_audit` 与 `pgserver`：**零命中**
- `backend/**` 全量 grep：只命中 `requirements-dev.txt` 自身的两行声明

即这两个依赖**在仓库里没有任何消费方**。`pgserver` 的唯一实际使用者是本批的驱动脚本
`.verify/scratch/run-backend-pytest.py`（不在仓库交付物内）；`pip-audit` **从未被任何脚本
或 CI 调用**。声明本身仍然正确（本地复现测试需要 `pgserver`），但「已声明」不等于「已接入」。

### 10.6 `deploy.sh` 语法仍未验证

本轮再次探测 `Get-Command bash` / `Get-Command sh`：**均不在 PATH 上**。因此 `deploy.sh`
只有括号/引号**计数**配对核验（`IF=16 FI=16`、`FOR=2 DONE=2`、`PAREN 22/22`、
`BRACE 28/28`、`DQ=238`、`SQ=20`）—— **计数平衡不等于语法正确**。`deploy.sh` 的语法与
运行时行为仍属**未验证**。

### 10.7 `EXTERNAL_TABLES` 注释与集合已核对

`test_audit2026_services.py:65` 的集合是 `{"api_keys", "addresses", "audit_logs"}`，注释逐项
说明了理由，其中 `addresses` 明确标注「005 迁移已补建；此处保留在排除名单里属历史遗留」。
已核对 `backend/alembic/versions/005_address_relationships.py:32` 确实
`op.create_table("addresses", ...)`。集合本身按既定决策**不改动**。

### 10.8 Vercel 令牌校验：结论仍未取得

- 用户终端卡片最近一次输出为 `SCRIPT_START` + `TOKEN_PRESENT=yes`，**无 `RESULT=` 行**，
  发生在 **2026-12-09 01:06 本地**，早于当前 v3 脚本（`.verify/scratch/check-vercel-token.cjs`，
  07:15:51 保存）约 6 小时 —— 跑的是**旧版脚本**。
- 工作区落盘证据：`.verify/scratch/vercel-auth-result.v3-notoken-baseline.txt`（2026-12-09
  07:15:57，94 B）是**本批自己的无令牌自检**（`RESULT=NO_TOKEN`），不是用户那次运行；
  `vercel-auth-result.user-run.txt`（06:34:25，94 B）同样是 `RESULT=NO_TOKEN`。
  `vercel-auth-result.txt` 本身已被后续的 `--bogus` / `--selftest` 两次自检覆盖
  （现为 103 B / 2026-12-10 02:05:28，内容是 `SELFTEST_OK`），**不能再当作令牌结论读取**。
  **用户那次的运行没有留下任何落盘证据。**
- v3 脚本本身已用假令牌端到端验证（`.verify/scratch/vercel-auth-result.v3-bogus-run.txt`）：
  `BOGUS_MODE=yes` → `PROXY_APPLIED=http://127.0.0.1:7897` → `WHOAMI_EXIT=1` →
  `RESULT=TOKEN_REJECTED`（服务端判定，非本地预检）；脱敏自检 `SELFTEST_LEAK=no` / `SELFTEST_OK`。
- **结论：真令牌从未验证成功，也从未失败 —— 属「未验证」，不是「已通过」。**
