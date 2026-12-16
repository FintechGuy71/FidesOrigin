"""
FidesOrigin 审查单元 06（backend 核心与安全）回归测试。

覆盖 2026-12-08 修复：
- [P0] app.database 导入期不再需要 aiosqlite（生产镜像只装 requirements.txt，启动即崩）
- [P0] List[str] 配置项同时接受逗号分隔与 JSON 数组（.env.example 原格式让 Settings() 抛错）
- [P1] 限流 / CSRF 中间件不再把异常抛到 ExceptionMiddleware 之外 → 429/401 而不是 500
- [P1] get_current_user 不再把原始 API Key 当身份返回
- [P1] 生产环境要求 TRUSTED_PROXIES（非空）
- [P2] RATE_LIMIT_ENABLED / HMAC_ENABLED 真正生效
- [P2] DATABASE_URL_SYNC / DATABASE_URL_SYNC_VALUE 两个变量名都接受
- [P2] 消费组丢失（NOGROUP）后自动重建
- [P2] 请求签名 nonce + Redis 去重（防重放）
- [P3] TokenData.role 不再默认 admin
- [契约] 错误响应同时含顶层 code/message 与 error.code/error.message 且相等
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import os
import subprocess
import sys
import textwrap
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import TYPE_CHECKING
from unittest.mock import MagicMock

import pytest
from pydantic_settings import SettingsConfigDict
from redis.asyncio import Redis

from app.config import Settings
from tests.http_support import transport_for

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from fastapi import FastAPI
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.models import APIKey

BACKEND_ROOT = Path(__file__).resolve().parents[1]


class IsolatedSettings(Settings):
    model_config = SettingsConfigDict(env_file=None)


class _AllowAllLimiter:
    """放行所有请求的限流器（让测试不受共享限流桶状态影响）。"""

    async def is_allowed(self, _key: str, _limit: int | None = None) -> bool:
        return True

    async def get_remaining(self, _key: str) -> int:
        return 100


class _DenyAllLimiter:
    """拒绝所有请求的限流器。"""

    async def is_allowed(self, _key: str, _limit: int | None = None) -> bool:
        return False

    async def get_remaining(self, _key: str) -> int:
        return 0


@asynccontextmanager
async def asgi_client(app: FastAPI | None = None) -> AsyncIterator[AsyncClient]:
    """真实 ASGI 栈（httpx + ASGITransport + asgi_lifespan）。

    raise_app_exceptions=False → 未处理异常会变成 500 响应而不是抛出，
    这样「异常绕过 ExceptionMiddleware」这类缺陷能被状态码直接观测到。
    """
    from asgi_lifespan import LifespanManager
    from httpx import AsyncClient

    if app is None:
        from app.main import app as fastapi_app

        app = fastapi_app

    async with LifespanManager(app) as manager:
        transport = transport_for(manager.app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


@pytest.fixture
def allow_all_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    """默认放行限流，避免共享限流桶影响与限流无关的断言。"""
    from app.core import security

    monkeypatch.setattr(security, "get_rate_limiter", lambda: _AllowAllLimiter())


# ==================== P0: 配置解析 ====================


def test_settings_accepts_comma_separated_list_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    """逗号分隔写法必须能构造 Settings()（.env.example 的原始格式）。"""

    monkeypatch.setenv("CORS_ORIGINS", "https://a,https://b")
    monkeypatch.setenv("TRUSTED_PROXIES", "172.16.0.0/12,10.0.0.0/8")

    settings = IsolatedSettings()

    assert settings.CORS_ORIGINS == ["https://a", "https://b"]
    assert settings.TRUSTED_PROXIES == ["172.16.0.0/12", "10.0.0.0/8"]


def test_settings_accepts_json_array_list_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    """JSON 数组写法同样必须可用（两种写法都支持）。"""

    monkeypatch.setenv("CORS_ORIGINS", '["https://a","https://b"]')
    monkeypatch.setenv("TRUSTED_PROXIES", '["172.16.0.0/12"]')

    settings = IsolatedSettings()

    assert settings.CORS_ORIGINS == ["https://a", "https://b"]
    assert settings.TRUSTED_PROXIES == ["172.16.0.0/12"]


# ==================== P0: 生产镜像 import ====================


def test_import_app_database_does_not_require_aiosqlite() -> None:
    """屏蔽 aiosqlite 后 import app.database 必须仍然成功。

    生产镜像只安装 requirements.txt（不含 aiosqlite）；原实现在模块导入期就
    create_async_engine("sqlite+aiosqlite:///:memory:") → 进程启动即崩。
    """
    script = textwrap.dedent(
        """
        import importlib.abc
        import sys


        class _BlockAiosqlite(importlib.abc.MetaPathFinder):
            def find_spec(self, fullname, path, target=None):
                if fullname == "aiosqlite" or fullname.startswith("aiosqlite."):
                    raise ModuleNotFoundError("import of aiosqlite halted", name=fullname)
                return None


        sys.meta_path.insert(0, _BlockAiosqlite())
        import app.database

        assert app.database.Base is not None
        print("IMPORT_OK")
        """
    )

    env = dict(os.environ)
    env["PYTHONPATH"] = str(BACKEND_ROOT) + os.pathsep + env.get("PYTHONPATH", "")

    result = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        env=env,
        cwd=str(BACKEND_ROOT),
        timeout=120,
    )

    assert result.returncode == 0, result.stderr
    assert "IMPORT_OK" in result.stdout

# ==================== P1: 限流中间件 → 429 ====================


@pytest.mark.asyncio
async def test_rate_limited_request_returns_429_with_retry_after(monkeypatch: pytest.MonkeyPatch) -> None:
    """被限流的请求必须返回 429 + Retry-After，而不是 500。

    回归 2026-12-08 P1：rate_limit 是 user middleware，位于 ExceptionMiddleware
    之外，原来 raise RateLimitException 只会被 ServerErrorMiddleware 接住 → 500。
    """
    from app.core import security

    monkeypatch.setattr(security, "get_rate_limiter", lambda: _DenyAllLimiter())

    async with asgi_client() as client:
        response = await client.get("/api/version")

    assert response.status_code == 429, response.text
    assert response.headers.get("Retry-After") == "60"

    body = response.json()
    assert body["error"]["code"] == "RATE_LIMITED"
    assert body["code"] == body["error"]["code"]
    assert body["message"] == body["error"]["message"]


@pytest.mark.asyncio
async def test_csrf_mismatch_returns_401_not_500(monkeypatch: pytest.MonkeyPatch) -> None:
    """CSRF token 不匹配必须返回 401，而不是 500。"""
    from app.core import security

    monkeypatch.setattr(security, "get_rate_limiter", lambda: _AllowAllLimiter())

    async with asgi_client() as client:
        client.cookies.set("csrf_token", "cookie-token")
        response = await client.post(
            "/api/version",
            headers={"X-CSRF-Token": "header-token"},
        )

    assert response.status_code == 401, response.text

    body = response.json()
    assert body["error"]["code"] == "UNAUTHORIZED"
    assert body["error"]["message"] == "CSRF token mismatch"


# ==================== 契约：统一错误信封 ====================


@pytest.mark.asyncio
@pytest.mark.usefixtures("allow_all_rate_limit")
async def test_error_envelope_exposes_matching_top_level_code_and_message() -> None:
    """FidesException 响应必须同时含顶层 code/message 与 error.code/error.message。

    apps/api 网关的错误信封是顶层 { code, message }，backend 原本只有嵌套的
    error 对象 → 直连后端与经网关的客户端需要两套解析逻辑。
    """
    async with asgi_client() as client:
        response = await client.get("/api/v1/transaction/0x" + "1" * 64)

    assert response.status_code == 401, response.text

    body = response.json()
    assert body["code"] == body["error"]["code"]
    assert body["message"] == body["error"]["message"]
    assert body["code"] == "UNAUTHORIZED"


@pytest.mark.asyncio
@pytest.mark.usefixtures("allow_all_rate_limit")
async def test_production_error_response_hides_internal_message(monkeypatch: pytest.MonkeyPatch) -> None:
    """生产环境不得回显内部异常文案（顶层与嵌套字段都必须是通用文案）。"""
    from app.config import get_settings

    monkeypatch.setattr(
        get_settings().__class__,
        "is_production",
        property(lambda _self: True),
    )

    async with asgi_client() as client:
        response = await client.get("/api/v1/transaction/0x" + "1" * 64)

    body = response.json()
    assert body["error"]["message"] == "Request failed"
    assert body["message"] == body["error"]["message"] == "Request failed"
    assert "Authentication required" not in response.text


# ==================== P1: API Key 不再作为身份 ====================


async def _create_api_key(db_session: AsyncSession, raw_key: str) -> APIKey:
    from app.config import get_settings
    from app.models import APIKey

    settings = get_settings()
    pepper = settings.API_KEY_PEPPER or settings.SECRET_KEY
    record = APIKey(
        key_lookup_hash=hmac.new(
            pepper.encode(), raw_key.encode(), hashlib.sha256
        ).hexdigest(),
        name="audit-core-test",
        is_active=True,
        rate_limit=1000,
        request_count=0,
    )
    db_session.add(record)
    await db_session.commit()
    await db_session.refresh(record)
    return record


@pytest.mark.asyncio
async def test_get_current_user_returns_non_secret_api_key_identity(db_session: AsyncSession) -> None:
    """API Key 认证必须返回稳定非机密标识，不能回显原始密钥。"""
    from app.core.security import get_current_user

    raw_key = "super-secret-api-key-value"
    record = await _create_api_key(db_session, raw_key)

    identity = await get_current_user(token=None, api_key=raw_key, db=db_session)

    assert identity == f"apikey:{record.id}"
    assert raw_key not in identity


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["rate_limit", "request_count"])
async def test_missing_quota_is_a_system_error(db_session: AsyncSession, field: str) -> None:
    from app.core.security import verify_api_key_record

    raw_key = "missing-quota-example"
    record = await _create_api_key(db_session, raw_key)
    setattr(record, field, None)
    await db_session.flush()
    with pytest.raises(RuntimeError, match="quota"):
        await verify_api_key_record(raw_key, db_session)


@pytest.mark.asyncio
async def test_verify_api_key_keeps_boolean_contract(db_session: AsyncSession) -> None:
    """verify_api_key 保持布尔语义（既有调用方不受影响）。"""
    from app.core.security import verify_api_key, verify_api_key_record

    raw_key = "another-secret-api-key"
    record = await _create_api_key(db_session, raw_key)

    assert await verify_api_key(raw_key, db_session) is True
    assert await verify_api_key("wrong-key", db_session) is False

    found = await verify_api_key_record(raw_key, db_session)
    assert found is not None
    assert found.id == record.id


# ==================== P1: 生产环境要求 TRUSTED_PROXIES ====================


def test_production_requires_trusted_proxies() -> None:
    """生产环境 TRUSTED_PROXIES 为空必须被拒绝启动。"""

    settings = IsolatedSettings(
        APP_ENV="production",
        SECRET_KEY="s" * 40,
        DB_PASSWORD="a-strong-db-password",
        API_KEY="a-real-api-key",
        API_KEY_PEPPER="p" * 40,
        CORS_ORIGINS=["https://fidesorigin.com"],
    )

    with pytest.raises(ValueError, match="TRUSTED_PROXIES"):
        settings.validate_security()


# ==================== P2: 开关真正生效 ====================


@pytest.mark.asyncio
async def test_rate_limit_enabled_flag_disables_rate_limiting(monkeypatch: pytest.MonkeyPatch) -> None:
    """RATE_LIMIT_ENABLED=false 时不再限流。"""
    from app.config import get_settings
    from app.core import security

    monkeypatch.setattr(security, "get_rate_limiter", lambda: _DenyAllLimiter())
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_ENABLED", False)

    async with asgi_client() as client:
        response = await client.get("/api/version")

    assert response.status_code == 200, response.text


@pytest.mark.asyncio
@pytest.mark.usefixtures("allow_all_rate_limit")
async def test_hmac_enabled_flag_disables_signature_check(monkeypatch: pytest.MonkeyPatch) -> None:
    """HMAC_ENABLED=false 时请求签名中间件不再拦截。"""
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "HMAC_ENABLED", False)

    async with asgi_client() as client:
        response = await client.post("/api/v1/rules")

    body = response.json()
    assert body["error"]["message"] != "Request signature required"


# ==================== P2: DATABASE_URL_SYNC 别名 ====================


def test_database_url_sync_accepts_both_variable_names(monkeypatch: pytest.MonkeyPatch) -> None:
    """DATABASE_URL_SYNC 与 DATABASE_URL_SYNC_VALUE 两个名字都要生效。"""

    monkeypatch.delenv("DATABASE_URL_SYNC_VALUE", raising=False)
    monkeypatch.setenv("DATABASE_URL_SYNC", "postgresql://u:p@db:5432/from_sync")
    assert (
        IsolatedSettings().DATABASE_URL_SYNC
        == "postgresql://u:p@db:5432/from_sync"
    )

    monkeypatch.delenv("DATABASE_URL_SYNC", raising=False)
    monkeypatch.setenv("DATABASE_URL_SYNC_VALUE", "postgresql://u:p@db:5432/from_value")
    assert (
        IsolatedSettings().DATABASE_URL_SYNC
        == "postgresql://u:p@db:5432/from_value"
    )


# ==================== P2: 消费组重建 ====================


@pytest.mark.asyncio
async def test_message_queue_recreates_consumer_group_on_nogroup() -> None:
    """Redis 重启导致消费组丢失（NOGROUP）后必须自动重建。"""
    import redis as redis_lib

    from app.core import message_queue as mq_module

    class _FakeRedis:
        def __init__(self) -> None:
            self.group_created = 0

        async def xgroup_create(self, *_args: object, **_kwargs: object) -> None:
            self.group_created += 1

        async def xautoclaim(self, *_args: object, **_kwargs: object) -> None:
            raise redis_lib.ResponseError(
                "NOGROUP No such key or consumer group"
            )

        async def xreadgroup(self, *_args: object, **_kwargs: object) -> None:
            raise redis_lib.ResponseError("NOGROUP No such consumer group")

    fake = _FakeRedis()
    queue = mq_module.MessageQueue(MagicMock(spec_set=Redis, wraps=fake))

    await queue._ensure_consumer_group()
    assert fake.group_created == 1

    await queue.start_subscriber()
    try:
        await asyncio.sleep(0.3)
    finally:
        await queue.stop_subscriber()

    assert fake.group_created > 1, "消费组丢失后必须重建"


# ==================== P2: 签名 nonce 防重放 ====================


@pytest.mark.asyncio
@pytest.mark.usefixtures("allow_all_rate_limit")
async def test_request_signature_nonce_blocks_replay() -> None:
    """同一 nonce 在有效窗口内只能使用一次（Redis SET NX 去重）。"""
    import fakeredis.aioredis

    from app.core.di import get_container
    from app.core.security import get_request_signer
    from app.services.cache_service import CacheService

    class _FakeCache(CacheService):
        """真实 CacheService + fakeredis。

        原实现只提供 is_connected / redis / close 三个成员，认证路径用到的其余
        方法全部缺失 -> 第一个请求抛 AttributeError -> 500 纯文本响应 ->
        first.json() 抛 JSONDecodeError。继承真实类可保留完整接口。
        """

        def __init__(self, redis_client: Redis) -> None:
            super().__init__()
            self._redis = redis_client

        @property
        def redis(self) -> Redis:
            assert self._redis is not None
            return self._redis

        async def close(self) -> None:
            return None

    fake_redis = fakeredis.aioredis.FakeRedis(decode_responses=True)

    signer = get_request_signer()
    nonce = "nonce-abc-123"
    timestamp = str(int(time.time()))
    # [AUDIT FIX 2026-12-08] 必须用带尾斜杠的规范路径：路由注册为
    # POST /api/v1/rules/（controllers/rules.py:24 + :153），不带尾斜杠会被
    # FastAPI 的 redirect_slashes 回一个 307（空 body），签名中间件仍然会先
    # 消费掉 nonce —— 测试要观测的是中间件的重放判定，而不是路由器的重定向。
    path = "/api/v1/rules/"
    signature = signer.sign_request("POST", path, timestamp, "", nonce)

    headers = {
        "X-Request-Timestamp": timestamp,
        "X-Request-Signature": signature,
        "X-Request-Nonce": nonce,
        "X-CSRF-Token": "csrf-token-value",
    }

    async with asgi_client() as client:
        # 用 fakeredis 顶替真实缓存，让 nonce 去重走真实的 SET NX 路径
        get_container()._cache = _FakeCache(fake_redis)
        client.cookies.set("csrf_token", "csrf-token-value")

        first = await client.post(path, headers=headers)
        second = await client.post(path, headers=headers)

    # 第一次请求不得被判定为重放。它随后返回什么状态码取决于路由与鉴权
    # （本测试走真实 ASGI 栈，未覆盖鉴权依赖），这里只断言"不是重放拒绝"。
    first_body = first.json() if first.content else {}
    assert first_body.get("message") != "Request replay detected"
    assert first_body.get("error", {}).get("message") != "Request replay detected"
    assert second.status_code == 401, second.text
    assert second.json()["error"]["message"] == "Request replay detected"


# ==================== P3: TokenData.role ====================


def test_token_data_has_no_implicit_admin_role() -> None:
    """TokenData 不再默认 admin（默认提权 = 默认放行）。"""
    from pydantic import ValidationError

    from app.core.security import TokenData

    with pytest.raises(ValidationError):
        TokenData.model_validate({"username": "someone"})

    assert TokenData(username="someone", role="admin").role == "admin"

