from __future__ import annotations

import asyncio
from types import SimpleNamespace

import fakeredis.aioredis
import pytest
import pytest_asyncio
from pydantic import ValidationError

from app.config import Settings
from app.controllers import auth as auth_controller
from app.core import security
from app.core.exceptions import ValidationException
from app.models import RiskLevel
from app.repositories.transaction_repository import TransactionRepository
from app.schemas import RiskRuleCreate
from app.services.cache_service import CacheService
from app.services.risk_engine_service import RiskEngineService, RiskRuleStrategy
from app.services.risk_sync_service import RiskSyncService


@pytest_asyncio.fixture(scope="session", autouse=True, loop_scope="session")
async def setup_test_database():
    """These unit tests do not need the shared PostgreSQL fixture."""
    yield


def test_local_rate_limit_uses_custom_limit() -> None:
    limiter = security.RateLimiter()
    assert limiter._local_check("apikey:1", 100, 40, 2)
    assert limiter._local_check("apikey:1", 100, 40, 2)
    assert not limiter._local_check("apikey:1", 100, 40, 2)


@pytest.mark.asyncio
async def test_outer_rate_limit_cannot_be_rotated_with_random_api_keys(monkeypatch) -> None:
    seen = []

    class Limiter:
        async def is_allowed(self, key):
            seen.append(key)
            return True

        async def get_remaining(self, _key):
            return 1

    monkeypatch.setattr(security, "get_rate_limiter", lambda: Limiter())
    request = SimpleNamespace(
        url=SimpleNamespace(path="/api/v1/auth/login"),
        headers={"X-API-Key": "attacker-controlled"},
        client=SimpleNamespace(host="127.0.0.1"),
    )

    async def call_next(_):
        return SimpleNamespace(headers={})

    await security.rate_limit_middleware(request, call_next)
    request.headers["X-API-Key"] = "different-random-value"
    await security.rate_limit_middleware(request, call_next)
    assert seen == ["ip:127.0.0.1", "ip:127.0.0.1"]


def test_trusted_proxy_supports_cidr_and_rejects_invalid_forwarded_ip(monkeypatch) -> None:
    monkeypatch.setattr(
        security,
        "get_settings",
        lambda: SimpleNamespace(TRUSTED_PROXIES=["10.0.0.0/8"]),
    )
    request = SimpleNamespace(
        client=SimpleNamespace(host="10.2.3.4"),
        headers={"X-Forwarded-For": "203.0.113.9, 10.2.3.4"},
    )
    assert security._get_client_ip(request) == "203.0.113.9"
    request.headers["X-Forwarded-For"] = "not-an-ip"
    assert security._get_client_ip(request) == "10.2.3.4"


@pytest.mark.asyncio
async def test_cache_lock_release_checks_ownership() -> None:
    cache = CacheService()
    cache._redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    first = await cache.acquire_lock("shared", timeout=30)
    assert first
    await cache._redis.set("lock:shared", "new-owner", ex=30)
    assert await cache.release_lock("shared", first) == 0
    assert await cache._redis.get("lock:shared") == "new-owner"
    assert await cache.release_lock("shared", "new-owner") == 1


@pytest.mark.asyncio
async def test_local_cache_is_bounded_and_nx_does_not_overwrite() -> None:
    cache = CacheService()
    cache._local_max_entries = 3
    assert await cache.set("key", "first") is False
    assert await cache.set("key", "second", nx=True) is False
    assert await cache.get("key") == "first"
    for index in range(10):
        await cache.set(f"k{index}", str(index))
    assert len(cache._local_cache) <= 3
    assert await cache.get("key") is None


@pytest.mark.asyncio
async def test_login_attempts_are_reserved_atomically_in_memory(monkeypatch) -> None:
    monkeypatch.setattr(
        auth_controller,
        "get_settings",
        lambda: SimpleNamespace(LOGIN_MAX_ATTEMPTS=5, LOGIN_LOCKOUT_MINUTES=15),
    )
    monkeypatch.setattr(auth_controller, "_get_redis_client", _no_redis)
    auth_controller._login_attempts_fallback.clear()
    results = await asyncio.gather(*[
        auth_controller._consume_login_attempt("admin") for _ in range(20)
    ])
    assert sum(allowed for allowed, _ in results) == 5
    assert sum(not allowed for allowed, _ in results) == 15


async def _no_redis():
    return None


@pytest.mark.asyncio
async def test_login_attempts_are_atomic_with_redis(monkeypatch) -> None:
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(
        auth_controller,
        "get_settings",
        lambda: SimpleNamespace(LOGIN_MAX_ATTEMPTS=3, LOGIN_LOCKOUT_MINUTES=15),
    )
    monkeypatch.setattr(
        auth_controller,
        "_get_redis_client",
        lambda: _redis_cache(redis),
    )
    results = await asyncio.gather(*[
        auth_controller._consume_login_attempt("admin") for _ in range(12)
    ])
    assert sum(allowed for allowed, _ in results) == 3


async def _redis_cache(redis):
    return SimpleNamespace(is_connected=True, redis=redis)


@pytest.mark.asyncio
async def test_rule_score_is_clamped_to_factor_contract(monkeypatch) -> None:
    class HugeStrategy(RiskRuleStrategy):
        async def evaluate(self, _address, _chain, _rule, _db, _blockscout):
            return 1_000, "overflow"

    engine = RiskEngineService(None, None, None, None, None, None, None)
    # [AUDIT 2026-12-09 P2] 原实现手工构造 pytest.MonkeyPatch() 且从不 undo：
    # STRATEGIES 是 RiskEngineService 的类属性（risk_engine_service.py:383），
    # "test" 条目会一直留在整个会话里，后续任何遍历 STRATEGIES 或评估名为 test
    # 的规则的用例都会被污染。改用内建 monkeypatch fixture（用例结束自动 undo）。
    monkeypatch.setitem(RiskEngineService.STRATEGIES, "test", HugeStrategy)
    score, _ = await engine._evaluate_rule("0x0", "sepolia", SimpleNamespace(name="test"))
    assert score == 100


def test_rule_schema_rejects_unknown_db_enum_and_bad_threshold() -> None:
    with pytest.raises(ValidationError):
        RiskRuleCreate(
            name="sanctioned_list",
            rule_type="sanctions",
            category="compliance",
            condition={},
        )
    with pytest.raises(ValidationError):
        RiskRuleCreate(
            name="large_amount_transfer",
            rule_type="THRESHOLD",
            category="amount",
            condition={"threshold_eth": 0},
        )
    rule = RiskRuleCreate(
        name="large_amount_transfer",
        rule_type="threshold",
        category="amount",
        condition={"threshold_eth": 100},
    )
    assert rule.rule_type == "THRESHOLD"


@pytest.mark.asyncio
async def test_invalid_transaction_value_is_not_silently_zeroed() -> None:
    repo = TransactionRepository(None)
    with pytest.raises(ValidationException):
        await repo.create(
            tx_hash="0x" + "1" * 64,
            chain="sepolia",
            address="0x0",
            from_address="0x0",
            to_address="0x0",
            value="not-a-number",
        )


@pytest.mark.asyncio
async def test_sync_confirmation_preserves_analysis_evidence() -> None:
    calls = []

    class Repo:
        async def create_or_update(self, **kwargs):
            calls.append(kwargs)

    class Cache:
        @staticmethod
        def risk_key(address, chain):
            return f"{chain}:{address}"

        async def delete(self, _):
            return 1

    service = RiskSyncService(None, Cache(), None, Repo(), lock_manager=SimpleNamespace(), message_queue=SimpleNamespace())
    await service.handle_message_queue_update("0x0", 80, RiskLevel.HIGH.value, "sepolia")
    assert calls[0]["risk_factors"] is None
    assert calls[0]["status"] is None


def test_explicit_database_url_is_honored() -> None:
    url = "postgresql+asyncpg://user:pass@db.example:5432/fides?sslmode=require"
    settings = Settings(DATABASE_URL=url, _env_file=None)
    assert url == settings.DATABASE_URL


@pytest.mark.asyncio
async def test_refresh_family_revocation_is_atomic_with_rotation(monkeypatch) -> None:
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(
        security,
        "_get_redis_refresh_client",
        lambda: SimpleNamespace(is_connected=True, redis=redis),
    )
    original = await security.create_refresh_token("admin")

    rotation, revocation = await asyncio.gather(
        security.rotate_refresh_token(original["token"]),
        security.revoke_refresh_token(original["token"]),
        return_exceptions=True,
    )
    assert isinstance(rotation, dict) or isinstance(revocation, BaseException)
    if isinstance(rotation, dict):
        with pytest.raises(Exception, match="reuse|Invalid|revoked"):
            await security.rotate_refresh_token(rotation["token"])
    assert await redis.smembers(
        f"{security.REFRESH_TOKEN_FAMILY_PREFIX}{original['family_id']}"
    ) == set()
    remaining = [key async for key in redis.scan_iter(f"{security.REFRESH_TOKEN_JTI_PREFIX}*")]
    assert remaining == []
