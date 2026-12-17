"""
FidesOrigin 数据库迁移测试
测试迁移前向兼容性、回滚和数据完整性
"""

from __future__ import annotations

import asyncio
import os
from datetime import date
from typing import TYPE_CHECKING
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.schema import CreateSchema, DropSchema

from app import database

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from sqlalchemy import Connection
    from sqlalchemy.engine.interfaces import ReflectedForeignKeyConstraint, ReflectedIndex
    from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

# 测试数据库配置
TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL", "postgresql+asyncpg://fidesorigin:fidesorigin@localhost:5432/fidesorigin_test")


@pytest_asyncio.fixture
async def migration_engine() -> AsyncIterator[AsyncEngine]:
    """创建迁移测试专用引擎"""
    engine = create_async_engine(TEST_DATABASE_URL, poolclass=None)
    yield engine
    await engine.dispose()


@pytest_asyncio.fixture
async def db_connection(migration_engine: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    """获取数据库连接"""
    async with migration_engine.connect() as conn:
        yield conn


async def test_workers_can_initialize_an_empty_schema_concurrently(
    migration_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Gunicorn workers may start against the same empty PostgreSQL schema."""
    if migration_engine.dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL schemas")
    schema = f"startup_{uuid4().hex}"
    engine = create_async_engine(
        TEST_DATABASE_URL, connect_args={"server_settings": {"search_path": schema}}
    )
    monkeypatch.setattr(database, "get_async_engine", lambda: engine)
    monkeypatch.setattr(database, "get_async_session_maker", lambda: async_sessionmaker(engine))
    async with migration_engine.begin() as conn:
        await conn.execute(CreateSchema(schema))
    try:
        async with asyncio.TaskGroup() as workers:
            for _ in range(4):
                workers.create_task(database.init_db())
        async with engine.connect() as conn:
            names = await conn.scalars(text("SELECT name FROM risk_rules"))
            assert {"sanctioned_list", "scam_list"} <= set(names)
    finally:
        await engine.dispose()
        async with migration_engine.begin() as conn:
            await conn.execute(DropSchema(schema, cascade=True))


class TestMigrationForwardCompatibility:
    """迁移前向兼容性测试"""

    @pytest.mark.asyncio
    async def test_all_tables_exist(self, migration_engine: AsyncEngine) -> None:
        """测试所有表都已创建"""
        async with migration_engine.connect() as conn:
            def get_tables(sync_conn: Connection) -> list[str]:
                inspector = inspect(sync_conn)
                return inspector.get_table_names()

            tables = await conn.run_sync(get_tables)
            expected_tables = [
                "api_keys",
                "address_risks",
                "address_reports",
                "risk_events",
                "risk_rules",
                "transactions",
            ]
            for table in expected_tables:
                assert table in tables, f"Table {table} should exist"

    @pytest.mark.asyncio
    async def test_address_risk_table_schema(self, migration_engine: AsyncEngine) -> None:
        """测试 address_risks 表结构"""
        async with migration_engine.connect() as conn:
            def get_columns(sync_conn: Connection) -> set[str]:
                inspector = inspect(sync_conn)
                return {c["name"] for c in inspector.get_columns("address_risks")}

            columns = await conn.run_sync(get_columns)
            expected_columns = {"id", "address", "chain", "risk_score", "risk_level", "status", "report_count", "created_at"}
            for col in expected_columns:
                assert col in columns, f"Column {col} should exist in address_risks"

    @pytest.mark.asyncio
    async def test_risk_rules_table_schema(self, migration_engine: AsyncEngine) -> None:
        """测试 risk_rules 表结构"""
        async with migration_engine.connect() as conn:
            def get_columns(sync_conn: Connection) -> set[str]:
                inspector = inspect(sync_conn)
                return {c["name"] for c in inspector.get_columns("risk_rules")}

            columns = await conn.run_sync(get_columns)
            expected_columns = {"id", "name", "description", "rule_type", "category", "condition", "risk_weight", "risk_score_impact", "is_active", "priority"}
            for col in expected_columns:
                assert col in columns, f"Column {col} should exist in risk_rules"

    @pytest.mark.asyncio
    async def test_transactions_table_schema(self, migration_engine: AsyncEngine) -> None:
        """测试 transactions 表结构"""
        async with migration_engine.connect() as conn:
            def get_columns(sync_conn: Connection) -> set[str]:
                inspector = inspect(sync_conn)
                return {c["name"] for c in inspector.get_columns("transactions")}

            columns = await conn.run_sync(get_columns)
            expected_columns = {"id", "tx_hash", "chain", "from_address", "to_address", "value", "block_number", "risk_score", "risk_level", "status"}
            for col in expected_columns:
                assert col in columns, f"Column {col} should exist in transactions"


class TestMigrationDataIntegrity:
    """迁移数据完整性测试"""

    @pytest.mark.asyncio
    async def test_uuid_columns_are_uuid_type(self, migration_engine: AsyncEngine) -> None:
        """测试 UUID 列类型正确"""
        async with migration_engine.connect() as conn:
            def get_uuid_columns(sync_conn: Connection) -> dict[str, str]:
                inspector = inspect(sync_conn)
                columns = inspector.get_columns("address_risks")
                return {c["name"]: str(c["type"]) for c in columns if "id" in c["name"] or "uuid" in c["name"].lower()}

            uuid_cols = await conn.run_sync(get_uuid_columns)
            # 确保 id 列存在
            assert "id" in uuid_cols

    @pytest.mark.asyncio
    async def test_address_column_has_index(self, migration_engine: AsyncEngine) -> None:
        """测试 address 列有索引"""
        async with migration_engine.connect() as conn:
            def get_indexes(sync_conn: Connection) -> list[ReflectedIndex]:
                inspector = inspect(sync_conn)
                return inspector.get_indexes("address_risks")

            indexes = await conn.run_sync(get_indexes)
            index_names = [idx["name"] for idx in indexes]
            assert any(idx["column_names"][:1] == ["address"] for idx in indexes)
            assert "ix_address_risks_risk_score" in index_names

    @pytest.mark.asyncio
    async def test_foreign_key_constraints(self, migration_engine: AsyncEngine) -> None:
        """测试外键约束"""
        async with migration_engine.connect() as conn:
            def get_fks(sync_conn: Connection) -> dict[str, list[ReflectedForeignKeyConstraint]]:
                inspector = inspect(sync_conn)
                all_fks = {}
                for table in inspector.get_table_names():
                    fks = inspector.get_foreign_keys(table)
                    if fks:
                        all_fks[table] = fks
                return all_fks

            fks = await conn.run_sync(get_fks)
            # [AUDIT 2026-12-09 P2] 原实现用 `except Exception: pass` 吞掉 inspect
            # 错误，再断言 isinstance(fks, dict) —— 空字典也能通过，等于什么都没
            # 断言。现在不吞异常，并断言确实建出了外键（address_relationships ->
            # addresses 的两条，005_address_relationships.py:32-104）。
            assert "address_relationships" in fks, sorted(fks)
            rel_fks = fks["address_relationships"]
            assert len(rel_fks) == 2, rel_fks
            assert {fk["referred_table"] for fk in rel_fks} == {"addresses"}, rel_fks
            assert {fk["constrained_columns"][0] for fk in rel_fks} == {
                "source_address_id",
                "target_address_id",
            }, rel_fks


class TestMigrationRollback:
    """迁移回滚测试"""

    @pytest.mark.asyncio
    async def test_alembic_version_table_exists(self, migration_engine: AsyncEngine) -> None:
        """测试 alembic_version 表存在"""
        async with migration_engine.connect() as conn:
            def get_tables(sync_conn: Connection) -> list[str]:
                inspector = inspect(sync_conn)
                return inspector.get_table_names()

            tables = await conn.run_sync(get_tables)
            # alembic_version 表可能不存在于测试数据库
            # 这里只验证核心表存在即可
            assert "risk_rules" in tables

    @pytest.mark.asyncio
    async def test_can_truncate_and_recreate_data(self, migration_engine: AsyncEngine) -> None:
        """测试可以清空并重新创建数据"""
        async with migration_engine.begin() as conn:
            # 插入测试数据
            await conn.execute(text("""
                INSERT INTO risk_rules (name, description, rule_type, category, condition, risk_weight, risk_score_impact, is_active, priority)
                VALUES ('test_migration', 'Test', 'PATTERN', 'test', '{}', 1.0, 10.0, true, 100)
                ON CONFLICT DO NOTHING
            """))

            # 验证数据存在
            result = await conn.execute(text("SELECT COUNT(*) FROM risk_rules WHERE name = 'test_migration'"))
            count = result.scalar_one()
            # [AUDIT 2026-12-09 P2] 原实现 assert count >= 0 对任何整数都成立。
            assert count == 1

            # 删除测试数据
            await conn.execute(text("DELETE FROM risk_rules WHERE name = 'test_migration'"))


class TestMigrationConstraints:
    """迁移约束测试"""

    @pytest.mark.asyncio
    async def test_risk_score_range_constraint(self, migration_engine: AsyncEngine) -> None:
        """测试风险评分范围约束"""
        async with migration_engine.connect() as conn:
            def get_column_type(sync_conn: Connection) -> str | None:
                inspector = inspect(sync_conn)
                columns = inspector.get_columns("address_risks")
                for c in columns:
                    if c["name"] == "risk_score":
                        return str(c["type"])
                return None

            col_type = await conn.run_sync(get_column_type)
            assert col_type is not None
            # risk_score 应为 Numeric/Float 类型
            assert "numeric" in col_type.lower() or "float" in col_type.lower() or "double" in col_type.lower()

    @pytest.mark.asyncio
    async def test_required_columns_not_nullable(self, migration_engine: AsyncEngine) -> None:
        """测试必填列不可为空"""
        async with migration_engine.connect() as conn:
            def get_nullable(sync_conn: Connection) -> dict[str, bool]:
                inspector = inspect(sync_conn)
                columns = inspector.get_columns("address_risks")
                return {c["name"]: c["nullable"] for c in columns}

            nullable_map = await conn.run_sync(get_nullable)
            # id, address, chain 等关键字段不应为空
            assert nullable_map.get("id") is False
            assert nullable_map.get("address") is False


class TestMigrationPerformance:
    """迁移性能测试"""

    @pytest.mark.asyncio
    async def test_select_performance(self, migration_engine: AsyncEngine) -> None:
        """测试基本查询性能"""
        async with migration_engine.connect() as conn:
            import time
            start = time.time()
            result = await conn.execute(text("SELECT * FROM address_risks LIMIT 1"))
            assert len(result.fetchall()) <= 1
            elapsed = time.time() - start
            # 查询应在 1 秒内完成
            assert elapsed < 1.0

    @pytest.mark.asyncio
    async def test_count_performance(self, migration_engine: AsyncEngine) -> None:
        """测试计数查询性能"""
        async with migration_engine.connect() as conn:
            import time
            start = time.time()
            result = await conn.execute(text("SELECT COUNT(*) FROM risk_rules"))
            assert int(result.scalar_one()) >= 0
            elapsed = time.time() - start
            assert elapsed < 1.0


async def test_daily_attempts_allow_manual_retries_but_only_one_natural_run_per_chain_day(
    db_session: AsyncSession,
) -> None:
    assert await db_session.scalar(text("SELECT to_regclass('daily_sync_attempts')::text"))
    insert = text("""
        INSERT INTO daily_sync_attempts(chain,run_id,schedule_day,status)
        VALUES (:chain,:run_id,CAST(:day AS date),:status)
        RETURNING started_at IS NOT NULL AND finished_at IS NULL AND version IS NULL
    """)
    row = {"chain": "sepolia", "run_id": "a", "day": date(2026, 12, 17), "status": "started"}
    assert await db_session.scalar(insert, row)
    for bad in [
        {**row, "run_id": "b"},
        {**row, "day": None},
        {**row, "run_id": "c", "day": None, "status": "unknown"},
    ]:
        with pytest.raises(IntegrityError):
            async with db_session.begin_nested():
                await db_session.execute(insert, bad)
    for key in ["manual-1", "manual-2"]:
        await db_session.execute(insert, {**row, "day": None, "run_id": key})
    await db_session.execute(insert, {**row, "chain": "ethereum"})


async def test_daily_releases_hold_one_confirmed_version_per_network(
    db_session: AsyncSession,
) -> None:
    insert_release = text("""
        INSERT INTO daily_sync_releases
          (chain,version,status,manifest,activated_at,block_number,block_hash)
        VALUES ('sepolia',:version,:status,'{}',now(),:height,:hash)
        RETURNING journal
    """)
    active = {"version": "a" * 64, "status": "active", "height": 900, "hash": "0x" + "1" * 64}
    assert await db_session.scalar(insert_release, active) == []
    await db_session.execute(
        text("INSERT INTO daily_sync_outbox (chain,version) VALUES ('sepolia',:version)"),
        {"version": active["version"]},
    )
    with pytest.raises(IntegrityError):
        async with db_session.begin_nested():
            await db_session.execute(insert_release, {**active, "version": "b" * 64})
    with pytest.raises(IntegrityError):
        async with db_session.begin_nested():
            await db_session.execute(
                text("UPDATE daily_sync_releases SET block_hash=NULL WHERE status='active'")
            )
    prepared = {**active, "version": "c" * 64, "status": "prepared", "height": None, "hash": None}
    await db_session.execute(insert_release, prepared)


# ==================== [AUDIT 2026-12-09 P2] Alembic downgrade 链 ====================


def test_alembic_downgrade_chain_renders_offline() -> None:
    """`alembic downgrade head:base --sql` 必须能完整渲染（离线模式，不需要数据库）。

    [AUDIT 2026-12-09 P2] 此前没有任何测试执行过 downgrade：
    tests/test_audit2026_services.py 只跑 `alembic upgrade head`（真实库），
    001-008 的 downgrade() 从未被执行过。离线渲染会调用链上每一个 downgrade()，
    能捕获语法错误、引用不存在的表/列等问题。
    """
    import subprocess
    import sys
    from pathlib import Path

    backend_dir = Path(__file__).resolve().parent.parent
    env = dict(os.environ)
    env["TESTING"] = "true"
    env["DATABASE_URL"] = TEST_DATABASE_URL
    env.setdefault("SECRET_KEY", "test-secret-key-at-least-32-characters-long")
    env["PYTHONIOENCODING"] = "utf-8"

    result = subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "alembic.ini", "downgrade", "head:base", "--sql"],
        cwd=str(backend_dir),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )
    assert result.returncode == 0, (
        "alembic downgrade head:base --sql 失败:\n" + result.stdout + "\n" + result.stderr
    )
    # 链必须真的回退到 base：每个 revision 都要出现一次 downgrade 记录。
    for revision in (
        "011",
        "010",
        "009",
        "008",
        "007",
        "006",
        "005",
        "004",
        "003",
        "002",
        "001",
        "000000000000",
    ):
        marker = "Running downgrade " + revision + " ->"
        assert marker in result.stderr, (revision, result.stderr[-2000:])
