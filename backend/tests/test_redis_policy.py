"""Construct the actual Redis clients without connecting to external services."""

import pytest
import redis.asyncio as redis

from app import cache
from app.core.lock_manager import DistributedLockManager
from app.core.message_queue import MessageQueue
from app.services import cache_service


@pytest.mark.asyncio
@pytest.mark.parametrize("url", ["", "redis://127.0.0.1:6379/0"])
async def test_cache_has_no_implicit_replays(monkeypatch, url):
    async def ping(self):
        return True

    monkeypatch.setattr(redis.Redis, "ping", ping)
    monkeypatch.setattr(cache_service.get_settings(), "REDIS_URL", url)
    service = cache_service.CacheService()
    await service.connect()
    try:
        assert service.redis.get_retry().get_retries() == 0
    finally:
        await service.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("factory", [DistributedLockManager, MessageQueue])
async def test_writers_have_no_implicit_replays(factory):
    client = await factory()._get_redis()
    try:
        assert client.get_retry().get_retries() == 0
    finally:
        await client.aclose()


@pytest.mark.parametrize("tls", [True, False])
def test_pool_selects_connection_type_and_retry_policy(monkeypatch, tls):
    monkeypatch.setattr(cache, "redis_pool", None)
    monkeypatch.setattr(cache, "REDIS_SSL", tls)
    connection = cache.get_redis_pool().make_connection()
    assert type(connection) is (redis.SSLConnection if tls else redis.Connection)
    assert connection.retry.get_retries() == 0
