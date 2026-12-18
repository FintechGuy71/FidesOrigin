"""
FidesOrigin 测试配置
核心设计：确保 FastAPI 应用和测试固件共享同一个事件循环和数据库连接池

[Fix #7] 认证策略：
- 默认情况下测试使用真实认证（不绕过）
- 仅当测试标记了 @pytest.mark.noauth 时才绕过认证和安全中间件
- 新增认证测试用例验证有效/无效/过期 API Key 的行为
"""

from __future__ import annotations

import os
from importlib import import_module
from typing import TYPE_CHECKING

import typing_extensions

# 必须在导入任何应用模块之前设置测试环境变量
os.environ["TESTING"] = "true"
# Allow isolated unit-test runs to override the shared PostgreSQL test database.
os.environ.setdefault("TEST_DATABASE_URL", "postgresql+asyncpg://fidesorigin:fidesorigin@localhost:5432/fidesorigin_test")
os.environ["DB_PASSWORD"] = "fidesorigin"
os.environ["SECRET_KEY"] = "test-secret-key-at-least-32-characters-long"

from contextlib import asynccontextmanager

import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.database import Base
from app.services.blockscout_service import BlockscoutService
from tests.http_support import transport_for

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, AsyncIterator

    import pytest
    from fakeredis.aioredis import FakeRedis
    from fastapi import FastAPI, Request, Response
    from sqlalchemy import Connection
    from starlette.datastructures import State
    from starlette.middleware.base import RequestResponseEndpoint

    from app.services.risk_engine_service import RiskEngineService

TEST_DATABASE_URL = os.environ["TEST_DATABASE_URL"]

# 创建测试专用引擎（使用NullPool避免连接池冲突）
test_engine = create_async_engine(
    TEST_DATABASE_URL,
    poolclass=NullPool,
)


@pytest_asyncio.fixture(scope="session", autouse=True, loop_scope="session")
async def setup_test_database() -> AsyncIterator[None]:
    """设置测试数据库（会话级别，自动执行）"""
    # Register ORM tables even when the selected test modules never import the API.
    import_module("app.models")
    async with test_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    yield

    # 清理
    async with test_engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await test_engine.dispose()


@pytest_asyncio.fixture(scope="function")
async def db_session() -> AsyncGenerator[AsyncSession, None]:
    """创建测试数据库会话（函数级别）"""
    # 每个测试前清理数据
    async with test_engine.begin() as conn:
        # 获取所有表名并清空
        def get_tables(conn: Connection) -> list[str]:
            from sqlalchemy import inspect
            inspector = inspect(conn)
            return inspector.get_table_names()

        tables = await conn.run_sync(get_tables)
        for table in tables:
            await conn.exec_driver_sql(f'TRUNCATE TABLE "{table}" CASCADE')

    # 创建新会话（使用测试引擎）
    async_session = async_sessionmaker(
        test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )

    async with async_session() as session:
        yield session


# ==================== Fake Redis Fixture ====================
# [2026-09-20] 用 fakeredis 替换"Redis 不可用即 pytest.skip"的旧模式。
# CI 无 Redis 服务，原本 5+ 处分布式锁/消息队列/缓存测试恒被跳过（测试盲区）。
# 注入 fakeredis.aioredis.FakeRedis 后这些路径在 CI 也能确定性执行。
# decode_responses=True 与生产 redis.Redis(decode_responses=True) 行为一致。
@pytest_asyncio.fixture
async def fake_redis() -> AsyncIterator[FakeRedis]:
    """函数级 fakeredis 客户端；每个测试独立实例，测试后关闭。"""
    import fakeredis.aioredis
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    try:
        yield client
    finally:
        await client.aclose()


# ==================== Mock Blockscout Service ====================
class MockBlockscoutService(BlockscoutService):
    """Mock Blockscout 服务，避免测试时发起外部 HTTP 请求"""

    @typing_extensions.override
    async def connect(self) -> None:
        pass

    @typing_extensions.override
    async def close(self) -> None:
        pass

    @typing_extensions.override
    async def get_transaction(self, tx_hash: str) -> dict[str, object]:
        """Mock: 所有交易查不到，直接抛出异常"""
        from app.core.exceptions import NotFoundException
        raise NotFoundException("Transaction", tx_hash)

    @typing_extensions.override
    async def get_address_info(self, address: str) -> dict[str, object]:
        return {"address": address, "balance": "0", "transaction_count": 0}

    @typing_extensions.override
    async def get_address_transactions(self, address: str, limit: int = 50, page: int = 1) -> dict[str, object]:
        return {"items": []}

    @typing_extensions.override
    async def get_address_token_transfers(self, address: str, limit: int = 50) -> dict[str, object]:
        return {"items": []}

    @typing_extensions.override
    async def get_address_internal_transactions(self, address: str, limit: int = 50) -> dict[str, object]:
        return {"items": []}

    @typing_extensions.override
    async def get_address_stats(self, address: str) -> dict[str, object]:
        return {"address": address, "balance": "0", "transaction_count": 0}

    @typing_extensions.override
    async def batch_get_transactions(self, tx_hashes: list[str], max_concurrent: int = 5) -> list[dict[str, object] | None]:
        return []


@pytest_asyncio.fixture(scope="function")
async def client(
    request: pytest.FixtureRequest,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake_redis: FakeRedis,
) -> AsyncGenerator[AsyncClient, None]:
    """创建测试客户端 - 覆盖所有模块的 get_db 依赖

    [Fix #7] 认证策略：
    - 默认使用真实认证（不绕过 get_current_api_key）
    - 仅当测试标记 @pytest.mark.noauth 时绕过认证
    """
    import app.core.di as di_module
    import app.core.security as security_module
    from app.core.di import get_container
    from app.core.security import get_current_api_key, get_current_user
    from app.main import app
    from app.services.cache_service import CacheService

    # A fresh server per HTTP test. Synthetic blocks and addresses are reused
    # between tests and must never populate a workstation's default Redis.
    async def connect_test_cache(service: CacheService) -> None:
        service._redis = fake_redis

    monkeypatch.setattr(CacheService, "connect", connect_test_cache)

    # 保存原始的 get_db 函数
    original_get_db = di_module.get_db

    # 创建新的 get_db 函数，使用测试会话
    async def override_get_db() -> AsyncGenerator[AsyncSession, None]:
        yield db_session

    # 替换所有模块中的 get_db 引用
    di_module.get_db = override_get_db

    # 同时更新 FastAPI 的依赖覆盖
    original_overrides = app.dependency_overrides.copy()
    app.dependency_overrides[original_get_db] = override_get_db

    # 覆盖 DI 容器中的数据库会话
    container = get_container()

    def mock_get_risk_engine(_db: AsyncSession) -> RiskEngineService:
        from app.services.risk_engine_service import RiskEngineService
        return RiskEngineService(
            db=db_session,
            blockscout=container.blockscout,
            cache=container.cache,
            alert=container.alert,
            address_repo=container.get_address_repository(db_session),
            transaction_repo=container.get_transaction_repository(db_session),
            rule_repo=container.get_rule_repository(db_session)
        )

    monkeypatch.setattr(container, "get_risk_engine", mock_get_risk_engine)

    # 检查是否标记了 noauth
    noauth_marker = request.node.get_closest_marker("noauth")

    # [TEST-INFRA-01 Fix] 初始化容器，使 CacheService 可用
    container = get_container()
    if not container._initialized:
        await container.initialize()

    # [TEST-MOCK-01] Mock BlockscoutService，避免外部 HTTP 请求卡住
    original_blockscout = container._blockscout
    container._blockscout = MockBlockscoutService()

    # 保存原始中间件引用以便恢复
    original_request_signature_middleware = security_module.request_signature_middleware

    if noauth_marker:
        # [Fix #7] 仅在 noauth 标记时绕过认证和安全中间件
        async def mock_get_current_api_key() -> str:
            return "test-api-key"

        async def mock_get_current_user() -> str:
            return "test-user"

        app.dependency_overrides[get_current_api_key] = mock_get_current_api_key
        app.dependency_overrides[get_current_user] = mock_get_current_user

        # 覆盖请求签名中间件（测试环境跳过签名验证）
        async def mock_request_signature_middleware(request: Request[State], call_next: RequestResponseEndpoint) -> Response:
            return await call_next(request)

        security_module.request_signature_middleware = mock_request_signature_middleware

    # 使用 LifespanManager 管理应用生命周期
    try:
        from asgi_lifespan import LifespanManager

        async with LifespanManager(app) as manager:
            # [2026-09-20 #5] raise_app_exceptions=False：让未处理异常经 app 的
            # general_exception_handler 变成 500 响应，而非穿透到测试。默认 True 会使
            # 整个测试套件无法验证异常处理中间件（上游故障路径恒被异常绕过）。
            transport = transport_for(manager.app)
            # [Fix #7] 仅在 noauth 标记时注入 Authorization header 以跳过 CSRF 检查
            # 真实认证测试不注入，确保测试真实的认证流程
            client_headers = {}
            if noauth_marker:
                client_headers = {"Authorization": "Bearer test-api-key"}
            async with AsyncClient(
                transport=transport,
                base_url="http://test",
                headers=client_headers
            ) as client:
                yield client
    except ImportError:
        # 如果没有 asgi_lifespan，手动管理 lifespan
        @asynccontextmanager
        async def manual_lifespan() -> AsyncIterator[FastAPI]:
            from app.main import lifespan
            async with lifespan(app):
                yield app

        async with manual_lifespan():
            # [2026-09-20 #5] 同上：异常经 handler 变 500 响应，忠实复现生产行为
            transport = transport_for(app)
            client_headers = {}
            if noauth_marker:
                client_headers = {"Authorization": "Bearer test-api-key"}
            async with AsyncClient(
                transport=transport,
                base_url="http://test",
                headers=client_headers
            ) as client:
                yield client

    # 恢复原始状态
    di_module.get_db = original_get_db
    app.dependency_overrides = original_overrides
    container._blockscout = original_blockscout
    security_module.request_signature_middleware = original_request_signature_middleware
