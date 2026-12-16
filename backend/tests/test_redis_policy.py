"""Construct the actual Redis clients without connecting to external services."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
import redis.asyncio as redis

from app import cache
from app.config import get_settings
from app.core.lock_manager import DistributedLockManager
from app.core.message_queue import MessageQueue
from app.services import cache_service

if TYPE_CHECKING:
    from collections.abc import Callable


@pytest.mark.asyncio
@pytest.mark.parametrize("url", ["", "redis://127.0.0.1:6379/0"])
async def test_cache_has_no_implicit_replays(monkeypatch: pytest.MonkeyPatch, url: str) -> None:
    async def ping(_client: redis.Redis) -> bool:
        return True

    monkeypatch.setattr(redis.Redis, "ping", ping)
    monkeypatch.setattr(get_settings(), "REDIS_URL", url)
    service = cache_service.CacheService()
    await service.connect()
    try:
        retry = service.redis.get_retry()
        assert retry is not None and retry.get_retries() == 0
    finally:
        await service.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("factory", [DistributedLockManager, MessageQueue])
async def test_writers_have_no_implicit_replays(factory: type[DistributedLockManager] | type[MessageQueue]) -> None:
    client = await factory()._get_redis()
    try:
        retry = client.get_retry()
        assert retry is not None and retry.get_retries() == 0
    finally:
        await client.aclose()


@pytest.mark.parametrize("tls", [True, False])
def test_pool_selects_connection_type_and_retry_policy(monkeypatch: pytest.MonkeyPatch, tls: bool) -> None:
    monkeypatch.setattr(cache, "redis_pool", None)
    monkeypatch.setattr(cache, "REDIS_SSL", tls)
    make_connection: Callable[[], object] = cache.get_redis_pool().make_connection
    connection = make_connection()
    assert isinstance(connection, redis.Connection)
    assert connection.retry.get_retries() == 0
    assert type(connection) is (redis.SSLConnection if tls else redis.Connection)
