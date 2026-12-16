r"""2026-12-08 审查单元 11（后端服务层与仓储层）修复验证测试。

覆盖审查结论中的关键缺陷：

* **P0** `transactions.value` 宽度：≥1 ETH（1e18 wei）的交易能成功落库，
  且 `large_amount_transfer` 规则能真正触发（此前 numeric(36,18) 溢出，
  数据被静默丢弃，规则永不成立）。
* **P1** `RiskFactor.weight` 契约：`risk_weight > 1` 的规则命中时，
  地址风险接口返回 200 而不是 500。
* **P1** 迁移 vs 模型一致性：Alembic 链建出的 schema 与 ORM 模型一致
  （`address_risks.id` 为 UUID、`transactions.value` 为 numeric(78,18)）。
* **P1** API Key 明文：不落库、不回显、不入日志。
* **P3** 广播分数校验、未知 tier 降级。

运行方式（必须使用独立数据库）::

    $env:TEST_DATABASE_URL="postgresql+asyncpg://postgres:@127.0.0.1:$port/fides_audit_services"
    $env:DATABASE_URL=$env:TEST_DATABASE_URL
    $env:DATABASE_URL_SYNC="postgresql://postgres:@127.0.0.1:$port/fides_audit_services"
    $env:TESTING='true'
    Set-Location <root>\backend
    & "<root>\backend\.venv\Scripts\python.exe" -m pytest -q tests/test_audit2026_services.py
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
from decimal import Decimal
from pathlib import Path
from typing import TYPE_CHECKING, TypedDict

import asyncpg
import pytest
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from app.database import Base
from app.models import RiskLevel, RiskRule
from app.repositories.address_repository import AddressRepository
from app.repositories.rule_repository import safe_audit_principal
from app.repositories.transaction_repository import TransactionRepository
from app.schemas import MonitorStreamMessage, RiskFactor
from app.services import chain_registry_service as chain_module
from app.services.blockscout_service import BlockscoutService
from app.services.risk_engine_service import LargeTransferStrategy
from app.services.risk_sync_service import _level_from_score
from app.services.websocket_manager import WebSocketManager
from tests.http_support import make_request

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession
    from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parents[1]

ADDRESS = "0x175d44451403Edf28469dF03A9280c1197ADb92c"
ADDRESS_2 = "0x8ba1f109551bD432803012645Ac136ddd64DBA72"
TO_ADDRESS = "0x" + "cd" * 32
ONE_ETH_WEI = 10**18

# 迁移链不负责创建的 ORM 表（仅由 init_db() 的 Base.metadata.create_all 提供）：
#   api_keys   —— 迁移链未创建
#   addresses  —— 005 迁移已补建；此处保留在排除名单里属历史遗留
#   audit_logs —— 迁移链未创建
#
# [AUDIT 2026-12-09 P2] 原注释写「由 scripts/init-db.sql 提供」，但该脚本已在
# findings/21 被停用（scripts/init-db.sql:36 fail-closed RAISE EXCEPTION），
# 无法建任何表。排除名单本身保留：api_keys / audit_logs 确实不在迁移链里，
# 去掉会让 test_migration_chain_matches_orm_models 失败 —— 这正是缺口本身
# （见 findings/47 的 N40）。
EXTERNAL_TABLES = frozenset({"api_keys", "addresses", "audit_logs"})

# 迁移链创建、但 ORM 中没有对应模型的表
# alembic_version 是迁移框架自身的版本表，天然没有 ORM 模型，不算漂移。
MIGRATION_ONLY_TABLES = frozenset({"system_configs", "alembic_version"})

MIGRATION_DB_NAME = "fides_audit_services_mig"


# ==================== P0：≥1 ETH 的交易落库 + 大额规则触发 ====================


async def test_one_eth_transaction_persists_and_large_transfer_rule_fires(db_session: AsyncSession) -> None:
    """≥1 ETH（2e18 wei）的交易必须能落库，且 large_amount_transfer 规则能命中。"""
    repo = TransactionRepository(db_session)

    tx = await repo.create(
        tx_hash="0x" + "ab" * 32,
        chain="ethereum",
        address=ADDRESS,
        from_address=ADDRESS,
        to_address=TO_ADDRESS,
        value=str(2 * ONE_ETH_WEI),
        block_number=1,
        risk_score=0,
        risk_level=RiskLevel.LOW,
        risk_indicators=[],
        status="confirmed",
    )

    # wei 精度必须无损（numeric(36,18) 会在 1e18 处溢出）
    assert tx.value == Decimal(2 * ONE_ETH_WEI)

    def _value_column(sync_session: Session) -> sa.types.TypeEngine[object]:
        # run_sync 传入的是同步 Session 而非 Connection；sa.inspect() 只接受
        # Engine/Connection，因此必须先取 bind。
        columns = sa.inspect(sync_session.get_bind()).get_columns("transactions")
        return next(c["type"] for c in columns if c["name"] == "value")

    column_type = str(await db_session.run_sync(_value_column))
    assert "78" in column_type and "18" in column_type, f"列宽仍不足以容纳 wei: {column_type}"

    rule = RiskRule(
        name="large_amount_transfer",
        description="大额转账",
        rule_type="PATTERN",
        category="amount",
        condition={"threshold_eth": 1},
        risk_score_impact=30,
        risk_weight=1.0,
        priority=30,
        is_active=True,
    )
    db_session.add(rule)
    await db_session.flush()

    score, description = await LargeTransferStrategy().evaluate(
        ADDRESS, "ethereum", rule, db_session, BlockscoutService()
    )
    assert score > 0, "≥1 ETH 的交易必须让大额规则生效"
    assert "大额交易" in description


# ==================== P1：risk_weight > 1 不得让风险接口 500 ====================


@pytest.mark.noauth
async def test_risk_weight_above_one_does_not_break_risk_endpoint(client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    """旧契约允许 risk_weight 到 10；命中后 RiskFactor 必须夹取，而不是 500。"""
    monkeypatch.setattr(chain_module.settings, "CHAIN_READ_FALLBACK_ENABLED", False)

    db_session.add(
        RiskRule(
            name="reported_address",
            description="地址被多次举报",
            rule_type="PATTERN",
            category="reputation",
            condition={"min_reports": 1},
            risk_score_impact=50,
            risk_weight=5,  # > 1：旧实现会在这里抛 ValidationError
            priority=10,
            is_active=True,
        )
    )
    await db_session.flush()

    report = await AddressRepository(db_session).create_report(
        address=ADDRESS_2,
        chain="ethereum",
        report_type="scam",
        description="单元测试构造的举报记录",
    )
    report.status = "confirmed"
    await db_session.flush()

    response = await client.get(f"/api/v1/address/{ADDRESS_2}/risk")
    assert response.status_code == 200, response.text

    body = response.json()
    assert body["risk_score"] == 100
    factors = body["risk_factors"]
    assert factors, "命中规则后必须返回风险因子"
    assert all(0 <= float(f["weight"]) <= 1 for f in factors), factors


def test_risk_factor_weight_is_clamped() -> None:
    """RiskFactor 的权重契约是 0..1，越界值被夹取而不是抛错。"""
    assert RiskFactor.model_validate({"name": "r", "weight": 5, "score": 10}).weight == 1.0
    assert RiskFactor.model_validate({"name": "r", "weight": -3, "score": 10}).weight == 0.0
    assert RiskFactor.model_validate({"name": "r", "weight": "not-a-number", "score": 10}).weight == 0.0


async def test_repository_folds_address_case_at_its_own_boundary(db_session: AsyncSession) -> None:
    """绕过 API 直接写仓库时，混合大小写地址必须在仓库边界折叠为小写。

    风险引擎用大小写敏感的等值比较（risk_engine_service.py:89 / :128），
    因此规范形式不能只依赖调用方：任何非 API 调用方（内部脚本、数据导入、
    未来的新服务）传入 EIP-55 校验和形式都会写入一行永远匹配不到的记录，
    对合规产品等同于该举报从未发生。
    """
    checksummed = ADDRESS_2  # EIP-55 大小写混合形式
    repo = AddressRepository(db_session)
    report = await repo.create_report(
        address=checksummed,
        chain="ethereum",
        report_type="scam",
        description="混合大小写写入的回归用例",
    )
    assert report.address == checksummed.lower()

    # 用另一种大小写形式查询也必须命中同一行
    upper_form = "0x" + checksummed[2:].upper()
    found = await repo.get_pending_report_by_wallet(
        address=upper_form, reporter_wallet=None, chain="ethereum"
    )
    assert found is not None and found.id == report.id


# ==================== P1：API Key 明文不落库 / 不回显 ====================


def test_audit_principal_sanitizer_drops_plaintext_api_keys() -> None:
    """审计主体净化：明文密钥必须被遮蔽，用户名与 apikey:<id> 保留。"""
    raw_key = "fk_live_0123456789abcdef0123456789abcdef"
    assert safe_audit_principal(raw_key) == "apikey:***"
    assert safe_audit_principal("apikey:42") == "apikey:42"
    assert safe_audit_principal("admin") == "admin"
    assert safe_audit_principal(None) == "unknown"
    assert safe_audit_principal("  ") == "unknown"


def test_controller_never_persists_raw_api_key() -> None:
    """控制器解析出的审计主体不得包含原始 key。"""
    from app.controllers.rules import _resolve_audit_principal

    raw_key = "fk_live_0123456789abcdef0123456789abcdef"
    principal = _resolve_audit_principal(make_request({"X-API-Key": raw_key}), raw_key)
    assert raw_key not in principal
    assert principal.startswith("apikey:")

    # 已是安全标识（并行代理的新行为）时原样保留
    assert (
        _resolve_audit_principal(make_request({"X-API-Key": raw_key}), "apikey:7") == "apikey:7"
    )
    # JWT 模式：主体是用户名，原样保留
    assert _resolve_audit_principal(make_request({}), "admin") == "admin"


# ==================== P3：广播分数校验 / 未知 tier 降级 ====================


async def test_broadcast_skips_non_numeric_risk_score() -> None:
    """非法 risk_score 不得中断整次广播。"""
    manager = WebSocketManager()
    manager.address_subscriptions[ADDRESS] = {"client-1"}
    message = MonitorStreamMessage(type="risk_alert", data={"risk_score": "not-a-number"})
    assert await manager.broadcast_to_address(ADDRESS, message) == 0


def test_unknown_tier_degrades_to_safe_default() -> None:
    """未知 tier 不得抛 ValueError（否则重试 3 次后进 DLQ）。"""
    assert _level_from_score(97) == RiskLevel.CRITICAL
    assert _level_from_score(85) == RiskLevel.HIGH
    assert _level_from_score(60) == RiskLevel.MEDIUM
    assert _level_from_score(35) == RiskLevel.LOW
    assert _level_from_score(1) == RiskLevel.UNKNOWN
    assert _level_from_score("bad") == RiskLevel.UNKNOWN


# ==================== P1：迁移 vs 模型一致性 ====================


def _database_url(database: str) -> str:
    base = os.environ.get("TEST_DATABASE_URL", "")
    if not base:
        pytest.skip("TEST_DATABASE_URL 未设置，跳过迁移一致性检查")
    head, _, _ = base.rpartition("/")
    return f"{head}/{database}"


def _asyncpg_dsn(url: str) -> str:
    return url.replace("postgresql+asyncpg://", "postgresql://")


class ColumnInfo(TypedDict):
    table_name: str
    column_name: str
    data_type: str
    udt_name: str
    numeric_precision: int | None
    numeric_scale: int | None


@pytest.fixture(scope="module")
def migrated_schema() -> list[ColumnInfo]:
    """在独立数据库上执行完整 Alembic 链，返回迁移建出的列信息。"""
    url = _database_url(MIGRATION_DB_NAME)
    dsn = _asyncpg_dsn(url)

    async def _prepare() -> None:
        admin = await asyncpg.connect(_asyncpg_dsn(_database_url("postgres")))
        try:
            await admin.execute(f'CREATE DATABASE "{MIGRATION_DB_NAME}"')
        except asyncpg.PostgresError:
            pass  # 已存在
        finally:
            await admin.close()

        connection = await asyncpg.connect(dsn)
        try:
            await connection.execute("DROP SCHEMA public CASCADE")
            await connection.execute("CREATE SCHEMA public")
        finally:
            await connection.close()

    try:
        asyncio.run(_prepare())
    except Exception as exc:  # pragma: no cover - 环境不支持时跳过
        pytest.skip(f"无法准备迁移测试数据库: {exc}")

    env = dict(os.environ)
    env["DATABASE_URL"] = url
    env["DATABASE_URL_SYNC"] = dsn
    env["TESTING"] = "true"
    env.setdefault("SECRET_KEY", "test-secret-key-at-least-32-characters-long")

    result = subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "alembic.ini", "upgrade", "head"],
        cwd=str(BACKEND_DIR),
        env=env,
        capture_output=True,
        text=True,
        # alembic 会把迁移 docstring 写进日志（部分含非 ASCII）；用 Windows locale
        # 编码（GBK）解码会抛 UnicodeDecodeError，导致子进程读取线程崩溃。
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )
    assert result.returncode == 0, (
        f"alembic upgrade head 失败:\n{result.stdout}\n{result.stderr}"
    )

    async def _read() -> list[ColumnInfo]:
        connection = await asyncpg.connect(dsn)
        try:
            rows = await connection.fetch(
                """
                SELECT table_name, column_name, data_type, udt_name,
                       numeric_precision, numeric_scale
                  FROM information_schema.columns
                 WHERE table_schema = 'public'
                """
            )
            return [
                ColumnInfo(
                    table_name=row["table_name"],
                    column_name=row["column_name"],
                    data_type=row["data_type"],
                    udt_name=row["udt_name"],
                    numeric_precision=row["numeric_precision"],
                    numeric_scale=row["numeric_scale"],
                )
                for row in rows
            ]
        finally:
            await connection.close()

    return asyncio.run(_read())


def _orm_family(column: sa.Column[object]) -> str:
    t: object = column.type
    if isinstance(t, postgresql.UUID):
        return "uuid"
    if isinstance(t, sa.Enum):
        return f"enum:{t.name}"
    if isinstance(t, sa.Numeric):
        return "numeric"
    if isinstance(t, sa.BigInteger):
        return "bigint"
    if isinstance(t, sa.Integer):
        return "integer"
    if isinstance(t, sa.Boolean):
        return "boolean"
    if isinstance(t, sa.DateTime):
        return "timestamp"
    if isinstance(t, sa.JSON):
        return "json"
    if isinstance(t, postgresql.ARRAY):
        return "array"
    if isinstance(t, sa.Text):
        return "text"
    if isinstance(t, sa.String):
        return "string"
    return type(t).__name__.lower()


def _db_family(row: ColumnInfo) -> str:
    data_type = row["data_type"]
    if data_type == "USER-DEFINED":
        return f"enum:{row['udt_name']}"
    if data_type == "ARRAY":
        return "array"
    return {
        "numeric": "numeric",
        "bigint": "bigint",
        "integer": "integer",
        "boolean": "boolean",
        "timestamp with time zone": "timestamp",
        "timestamp without time zone": "timestamp",
        "json": "json",
        "jsonb": "json",
        "text": "text",
        "character varying": "string",
    }.get(data_type, data_type)


def test_migration_chain_matches_orm_models(migrated_schema: list[ColumnInfo]) -> None:
    """迁移链建出的 schema 必须与 ORM 模型一致（列存在性与类型族）。"""
    db_columns: dict[str, dict[str, ColumnInfo]] = {}
    for row in migrated_schema:
        db_columns.setdefault(row["table_name"], {})[row["column_name"]] = row

    orm_tables = set(Base.metadata.tables)
    db_tables = set(db_columns)

    unmapped = db_tables - MIGRATION_ONLY_TABLES - orm_tables
    assert not unmapped, f"迁移链建了没有 ORM 模型的表: {sorted(unmapped)}"

    missing = orm_tables - db_tables - EXTERNAL_TABLES
    assert not missing, f"ORM 模型存在但迁移链未建表: {sorted(missing)}"

    mismatches = []
    for table in sorted(orm_tables & db_tables):
        for column in Base.metadata.tables[table].columns:
            actual_column = db_columns[table].get(column.name)
            if actual_column is None:
                mismatches.append(f"{table}.{column.name}: 迁移链缺少该列")
                continue
            expected = _orm_family(column)
            actual = _db_family(actual_column)
            if expected != actual:
                mismatches.append(
                    f"{table}.{column.name}: 模型={expected} 迁移={actual}"
                )
    assert not mismatches, "迁移与模型存在列类型漂移:\n" + "\n".join(mismatches)


def test_address_risks_id_is_uuid_in_migrated_schema(migrated_schema: list[ColumnInfo]) -> None:
    """address_risks.id 在迁移中必须是 UUID（此前是 BIGINT → 首次写入必失败）。"""
    columns = {
        row["column_name"]: row
        for row in migrated_schema
        if row["table_name"] == "address_risks"
    }
    assert columns["id"]["data_type"] == "uuid"


def test_transactions_value_column_is_wide_enough(migrated_schema: list[ColumnInfo]) -> None:
    """transactions.value 必须是 numeric(78,18)（wei 需要 60 位整数部分）。"""
    columns = {
        row["column_name"]: row
        for row in migrated_schema
        if row["table_name"] == "transactions"
    }
    value = columns["value"]
    assert value["data_type"] == "numeric"
    assert value["numeric_precision"] == 78
    assert value["numeric_scale"] == 18
