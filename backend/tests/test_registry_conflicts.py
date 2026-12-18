"""Redis conflict checks across independent registry readers at the real HTTP boundary."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING
from unittest.mock import MagicMock

import pytest
from fakeredis import FakeServer
from fakeredis.aioredis import FakeRedis

from app.config import get_settings
from app.core.di import get_container
from app.schemas import ScreeningEvidence
from app.services import chain_registry_service as registry
from app.services.cache_service import CacheService
from app.services.registry_conflicts import check_registry_conflicts
from tests.test_versioned_screening import BLOCK, COMMUNITY, MISS, activate, manifest

if TYPE_CHECKING:
    import httpx
    from sqlalchemy.ext.asyncio import AsyncSession


@pytest.mark.noauth
async def test_another_worker_cannot_clear_a_confirmed_conflict(
    client: httpx.AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await activate(db_session, manifest())
    cache = get_container().cache
    shared = FakeServer()
    calls: list[str] = []

    async def read(address: str, chain: str, **kwargs: object) -> tuple[bool, datetime]:
        assert chain == "sepolia" and kwargs["block_hash"] == BLOCK
        calls.append(address)
        # Two independent readers. No shared per-process direct-read state.
        return len(calls) == 1, datetime.now(UTC)

    monkeypatch.setattr(registry.chain_registry_service, "observe", read)
    url = f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true"
    async with FakeRedis(server=shared, decode_responses=True) as writer:
        monkeypatch.setattr(cache, "_redis", writer)
        first = (await client.get(url)).json()["screening"]
        assert first["quality"] == "conflict" and first["action"] == "block"
    async with FakeRedis(server=shared, decode_responses=True) as reader:
        monkeypatch.setattr(cache, "_redis", reader)
        second = (await client.get(url)).json()["screening"]
        assert second["action"] == "review"
        assert second["list_status"] == "unknown" and second["quality"] == "conflict"
        assert second["degraded"] and "registry_conflict" in second["reason_codes"]
        batch = await client.post(
            "/api/v1/address/batch-check",
            json={"chainId": 11155111, "addresses": [MISS, COMMUNITY], "operation": "screen"},
        )
        same, other = [row["screening"] for row in batch.json()["results"]]
        assert same["action"] != "allow" and same["quality"] == "conflict"
        assert other["quality"] == "valid" and "registry_conflict" not in other["reason_codes"]
        keys = await reader.keys("fides:registry-conflict:v1:*")
        assert len(keys) == 1 and MISS[2:] not in keys[0] and BLOCK[2:] not in keys[0]
        assert await reader.get(keys[0]) == "1"
        assert 0 < await reader.ttl(keys[0]) <= 26 * 3600


def sample(*, conflict: bool = False, block: str = BLOCK, ttl: int = 120) -> ScreeningEvidence:
    return ScreeningEvidence(
        quality="conflict" if conflict else "valid",
        list_status="unknown" if conflict else "no_match",
        degraded=conflict,
        registry_flag=conflict,
        reason_codes=["registry_conflict"] if conflict else [],
        expires_at=datetime.now(UTC) + timedelta(seconds=ttl),
        block_hash=block,
    )


async def test_mark_only_disagreements_within_the_same_chain_block_registry_and_address(
    fake_redis: FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cache = CacheService()
    monkeypatch.setattr(cache, "_redis", fake_redis)
    await check_registry_conflicts(cache, "sepolia", {MISS: sample()})
    await check_registry_conflicts(cache, "ethereum", {MISS: sample(conflict=True)})
    await check_registry_conflicts(cache, "sepolia", {MISS: sample(conflict=True, ttl=-1)})
    assert await fake_redis.dbsize() == 0
    await check_registry_conflicts(cache, "sepolia", {MISS: sample(conflict=True)})
    assert await fake_redis.dbsize() == 1
    old, new, other, next_registry = sample(), sample(block="0x" + "11" * 32), sample(), sample()
    await check_registry_conflicts(cache, "sepolia", {MISS.upper(): old, COMMUNITY: other})
    await check_registry_conflicts(cache, "sepolia", {MISS: new})
    monkeypatch.setattr(get_settings(), "RISK_REGISTRY_ADDRESS", "0x" + "ff" * 20)
    await check_registry_conflicts(cache, "sepolia", {MISS: next_registry})
    assert old.quality == "conflict" and old.registry_flag is False
    assert all(e.quality == "valid" for e in [new, other, next_registry])
    assert await fake_redis.dbsize() == 1


async def test_production_cache_loss_cannot_clear_or_erase_an_existing_disagreement(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "APP_ENV", "production")
    readings = {MISS: sample(), COMMUNITY: sample(conflict=True)}
    await check_registry_conflicts(CacheService(), "sepolia", readings)
    assert readings[MISS].quality == "unavailable" and readings[MISS].list_status == "unknown"
    assert "registry_conflict_check_unavailable" in readings[MISS].reason_codes
    assert readings[COMMUNITY].quality == "conflict" and readings[COMMUNITY].registry_flag is True


async def test_redis_wrong_type_cannot_masquerade_as_a_miss(
    fake_redis: FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cache = CacheService()
    monkeypatch.setattr(cache, "_redis", fake_redis)
    await check_registry_conflicts(cache, "sepolia", {MISS: sample(conflict=True)})
    (key,) = await fake_redis.keys("fides:registry-conflict:v1:*")
    await fake_redis.delete(key)
    await fake_redis.lpush(key, "not-a-string")
    reading = sample()
    await check_registry_conflicts(cache, "sepolia", {MISS: reading})
    assert reading.quality == "unavailable" and reading.list_status == "unknown"


async def test_shorter_older_evidence_cannot_shorten_a_shared_conflict(
    fake_redis: FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cache = CacheService()
    monkeypatch.setattr(cache, "_redis", fake_redis)
    for ttl in [120, 5]:
        await check_registry_conflicts(cache, "sepolia", {MISS: sample(conflict=True, ttl=ttl)})
    (marker,) = await fake_redis.keys("fides:registry-conflict:v1:*")
    assert 110 <= await fake_redis.ttl(marker) <= 121
    await check_registry_conflicts(cache, "sepolia", {MISS: sample(conflict=True, ttl=240)})
    assert 230 <= await fake_redis.ttl(marker) <= 241
    reading = sample()
    await check_registry_conflicts(cache, "sepolia", {MISS: reading})
    assert reading.quality == "conflict" and 230 <= await fake_redis.ttl(marker) <= 241


@pytest.mark.noauth
async def test_batch_records_conflict_before_unrelated_rpc_finishes(
    client: httpx.AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await activate(db_session, manifest())
    cache = get_container().cache
    stalled, finish = asyncio.Event(), asyncio.Event()

    async def read(address: str, chain: str, **kwargs: object) -> tuple[bool, datetime]:
        assert chain == "sepolia" and kwargs["block_hash"] == BLOCK
        if address == COMMUNITY:
            stalled.set()
            await finish.wait()
        return address == MISS, datetime.now(UTC)

    monkeypatch.setattr(registry.chain_registry_service, "observe", read)
    task = asyncio.create_task(
        client.post(
            "/api/v1/address/batch-check",
            json={"chainId": 11155111, "addresses": [MISS, COMMUNITY], "operation": "screen"},
        )
    )
    try:
        await asyncio.wait_for(stalled.wait(), 3)
        async with asyncio.timeout(1):
            while not await cache.redis.keys("fides:registry-conflict:v1:*"):
                await asyncio.sleep(0.01)
        assert not task.done()
        other = sample()
        await check_registry_conflicts(cache, "sepolia", {MISS: other})
        assert other.quality == "conflict"
    finally:
        finish.set()
        await task


async def test_read_only_store_cannot_treat_empty_reads_as_clearance(
    fake_redis: FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cache = CacheService()
    monkeypatch.setattr(cache, "_redis", fake_redis)
    pipeline = MagicMock()
    pipeline.__aenter__.return_value = pipeline

    async def deny_writes() -> list[None]:
        if pipeline.set.called:
            raise PermissionError("Read-only replica")
        return [None]

    pipeline.execute = deny_writes
    monkeypatch.setattr(fake_redis, "pipeline", lambda **_kwargs: pipeline)
    first = sample(conflict=True)
    await check_registry_conflicts(cache, "sepolia", {MISS: first})
    assert first.quality == "conflict"
    pipeline.reset_mock()
    later = sample()
    await check_registry_conflicts(cache, "sepolia", {MISS: later})
    assert later.quality == "unavailable" and later.list_status == "unknown"
    assert later.reason_codes == ["registry_conflict_check_unavailable"]
