"""Redis startup recovery using synthetic pools, a fake clock and the real /ready handler."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, Mock

import pytest
import redis.asyncio as redis
from fastapi.responses import JSONResponse

from app import main
from app.config import get_settings
from app.core.di import DIContainer
from app.services import cache_service

pytestmark = pytest.mark.asyncio


@pytest.fixture
def container(monkeypatch: pytest.MonkeyPatch) -> DIContainer:
    instance = DIContainer()
    instance._cache = cache_service.CacheService()
    instance._initialized = True
    monkeypatch.setattr(main, "get_container", lambda: instance)
    monkeypatch.setattr(get_settings(), "REDIS_URL", "redis://127.0.0.1:1/0")
    return instance


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Mock:
    now = Mock(return_value=100.0)
    monkeypatch.setattr(cache_service, "monotonic", now, raising=False)
    return now


@pytest.fixture
def pool(monkeypatch: pytest.MonkeyPatch) -> Mock:
    factory = Mock()
    monkeypatch.setattr(redis, "from_url", factory)
    return factory


async def assert_unready() -> None:
    response = await main.readiness_check()
    assert isinstance(response, JSONResponse)
    assert response.status_code == 503
    assert response.body == b'{"status":"not_ready"}'


async def test_startup_failure_recovers_only_after_backoff(
    container: DIContainer, clock: Mock, pool: Mock
) -> None:
    failed = AsyncMock()
    failed.ping.side_effect = ConnectionError("synthetic failure")
    healthy = AsyncMock()
    healthy.ping.return_value = True
    pool.side_effect = [failed, healthy]

    with pytest.raises(ConnectionError):
        await container.cache.connect()
    failed.aclose.assert_awaited_once()
    assert not container.cache.is_connected
    await assert_unready()
    assert pool.call_count == 1
    assert await container.cache.set("key", "local-only") is False
    healthy.get.return_value = "shared"

    clock.return_value += 1
    assert await main.readiness_check() == {"status": "ready"}
    assert container.cache.redis is healthy
    assert await container.cache.get("key") == "shared"
    healthy.set.assert_not_awaited()
    healthy.ping.assert_awaited_once()
    assert await main.readiness_check() == {"status": "ready"}
    assert healthy.ping.await_count == 2
    assert pool.call_count == 2


async def test_parallel_readiness_shares_one_ping_despite_cancelled_caller(
    container: DIContainer, clock: Mock, pool: Mock
) -> None:
    started, finish = asyncio.Event(), asyncio.Event()

    async def pending_ping() -> bool:
        started.set()
        await finish.wait()
        return True

    client = AsyncMock()
    client.ping.side_effect = pending_ping
    pool.side_effect = [ConnectionError(), client]
    with pytest.raises(ConnectionError):
        await container.cache.connect()
    clock.return_value += 1
    async with asyncio.timeout(1):
        first = asyncio.create_task(main.readiness_check())
        await started.wait()
        rest = [asyncio.create_task(main.readiness_check()) for _ in range(64)]
        await asyncio.sleep(0)
        assert not container.cache.is_connected
        with pytest.raises(RuntimeError, match="not connected"):
            _ = container.cache.redis
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        finish.set()
        assert await asyncio.gather(*rest) == [{"status": "ready"}] * len(rest)
    assert pool.call_count == 2
    client.ping.assert_awaited_once()


async def test_backoff_is_capped_and_resets_after_a_success(
    container: DIContainer, clock: Mock, pool: Mock
) -> None:
    client = AsyncMock()
    client.ping.side_effect = [True, False, True]
    delays = [1, 2, 4, 8, 16, 30, 30]
    pool.side_effect = [*[ConnectionError() for _ in delays], client]
    with pytest.raises(ConnectionError):
        await container.cache.connect()
    for index, delay in enumerate(delays, 1):
        clock.return_value += delay - 0.5
        await assert_unready()
        assert pool.call_count == index
        clock.return_value += 0.5
        if index < len(delays):
            await assert_unready()
    assert await main.readiness_check() == {"status": "ready"}
    await assert_unready()  # A false PING must override the previous success.
    await assert_unready()
    assert client.ping.await_count == 2
    clock.return_value += 1
    assert await main.readiness_check() == {"status": "ready"}
    client.aclose.assert_not_awaited()
    assert pool.call_count == len(delays) + 1


async def test_probe_and_failed_pool_cleanup_have_independent_deadlines(
    container: DIContainer, clock: Mock, pool: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    blocked = AsyncMock()
    blocked.ping.side_effect = asyncio.Event().wait
    blocked.aclose.side_effect = asyncio.Event().wait
    healthy = AsyncMock()
    healthy.ping.return_value = True
    pool.side_effect = [blocked, healthy]
    monkeypatch.setattr(container.cache, "_PING_TIMEOUT", 0.02)
    monkeypatch.setattr(container.cache, "_FAILED_POOL_CLOSE_TIMEOUT", 0.02)
    async with asyncio.timeout(1):
        with pytest.raises(ConnectionError):
            await container.cache.connect()
        blocked.aclose.assert_awaited_once()
        assert not container.cache.is_connected
        clock.return_value += 1
        assert await main.readiness_check() == {"status": "ready"}


async def test_only_initialized_services_can_recover_and_shutdown_disarms_retries(
    container: DIContainer, clock: Mock, pool: Mock
) -> None:
    await assert_unready()
    pool.assert_not_called()
    pool.side_effect = ConnectionError()
    with pytest.raises(ConnectionError):
        await container.cache.connect()
    container._initialized = False
    clock.return_value += 1
    await assert_unready()
    await container.cache.close()
    container._initialized = True
    clock.return_value += 300
    await assert_unready()
    assert pool.call_count == 1


async def test_connection_errors_and_logs_exclude_configuration(
    container: DIContainer, clock: Mock, pool: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    logger = Mock()
    monkeypatch.setattr(cache_service, "logger", logger)
    failed = AsyncMock()
    failed.ping.return_value = False
    failed.aclose.side_effect = OSError("private-marker")
    healthy = AsyncMock()
    healthy.ping.return_value = True
    pool.side_effect = [ValueError("private-marker"), failed, healthy]
    with pytest.raises(ConnectionError, match="^Redis connection failed$"):
        await container.cache.connect()
    clock.return_value += 1
    await assert_unready()
    assert not container.cache.is_connected
    failed.aclose.assert_awaited_once()
    clock.return_value += 2
    assert await main.readiness_check() == {"status": "ready"}
    assert "private-marker" not in str(logger.mock_calls)
    logger.info.assert_called_once_with("cache_service_connected")


async def test_failed_writes_are_never_replayed_or_used_as_connection_probes(
    container: DIContainer, pool: Mock
) -> None:
    client = AsyncMock()
    client.ping.return_value = True
    client.incr.side_effect = ConnectionError()
    pool.return_value = client
    await container.cache.connect()
    with pytest.raises(ConnectionError):
        await container.cache.incr("counter")
    assert await main.readiness_check() == {"status": "ready"}
    client.incr.assert_awaited_once_with("counter")
    pool.assert_called_once()
    assert pool.call_args.kwargs["retry"].get_retries() == 0
