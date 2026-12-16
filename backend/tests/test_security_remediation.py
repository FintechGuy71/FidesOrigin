"""Regression tests for the 2026-11 remediation security contracts."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.core.exceptions import AuthenticationException
from app.core.security import (
    create_refresh_token,
    revoke_refresh_token,
    rotate_refresh_token,
)
from app.models import RiskLevel
from app.repositories.address_repository import AddressRepository
from app.repositories.rule_repository import RuleRepository
from app.services.alert_service import AlertService
from app.services.cache_service import CacheService
from app.services.risk_engine_service import RiskEngineService
from app.services.risk_sync_service import RiskSyncService

if TYPE_CHECKING:
    from fakeredis.aioredis import FakeRedis
    from sqlalchemy.ext.asyncio import AsyncSession


def _store(fake_redis: FakeRedis, connected: bool = True) -> SimpleNamespace:
    return SimpleNamespace(redis=fake_redis, is_connected=connected)


@pytest.mark.asyncio
async def test_refresh_rotation_rejects_replay_and_logout_revokes_family(fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "app.core.security._get_redis_refresh_client",
        lambda: _store(fake_redis),
    )
    original = (await create_refresh_token("admin"))["token"]
    rotated = (await rotate_refresh_token(original))["token"]

    with pytest.raises(AuthenticationException, match="reuse"):
        await rotate_refresh_token(original)

    # The replay attempt revokes the complete family, including the rotated token.
    with pytest.raises(AuthenticationException):
        await rotate_refresh_token(rotated)

    another = (await create_refresh_token("admin"))["token"]
    await revoke_refresh_token(another)
    with pytest.raises(AuthenticationException):
        await rotate_refresh_token(another)


@pytest.mark.asyncio
async def test_refresh_fails_closed_when_store_is_unavailable(fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "app.core.security._get_redis_refresh_client",
        lambda: _store(fake_redis, connected=False),
    )
    with pytest.raises(AuthenticationException, match="store unavailable"):
        await create_refresh_token("admin")


@pytest.mark.asyncio
async def test_no_evidence_returns_unknown_not_low(db_session: AsyncSession) -> None:
    cache = CacheService()
    rules = MagicMock(spec_set=RuleRepository)
    rules.get_active_rules.return_value = []
    engine = RiskEngineService(
        db=db_session,
        blockscout=AsyncMock(),
        cache=cache,
        alert=MagicMock(spec_set=AlertService),
        address_repo=MagicMock(spec_set=AddressRepository),
        transaction_repo=AsyncMock(),
        rule_repo=rules,
    )
    score, level, factors = await engine.calculate_address_risk(
        "0x0000000000000000000000000000000000000001", "sepolia"
    )
    assert score == 0
    assert level == RiskLevel.UNKNOWN
    assert factors == []


@pytest.mark.asyncio
async def test_direct_write_never_reports_simulated_success() -> None:
    lock = AsyncMock()
    lock.acquire_chain_write_lock.return_value = "lock-token"
    lock.release_chain_write_lock.return_value = True
    queue = AsyncMock()
    service = RiskSyncService(
        db=AsyncMock(),
        cache=CacheService(),
        alert=MagicMock(spec_set=AlertService),
        address_repo=AsyncMock(),
        lock_manager=lock,
        message_queue=queue,
    )
    result = await service._direct_write_to_chain(
        "0x0000000000000000000000000000000000000001", 80, RiskLevel.HIGH
    )
    assert result["success"] is False
    assert "not configured" in result["error"]
    assert "tx_hash" not in result or result["tx_hash"] != "simulated_tx_hash"
