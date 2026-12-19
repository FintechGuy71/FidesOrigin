"""Production address API and transaction boundary regressions."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime
from typing import TYPE_CHECKING
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import database
from app.controllers.dashboard import get_dashboard_events
from app.core.di import get_db
from app.models import RiskEvent, RiskLevel, RiskRule, Transaction
from app.services.cache_publication import cache_after_commit
from app.services.cache_service import CacheService

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

ADDRESS = "0x" + "ab" * 20
BASE = f"/api/v1/address/{ADDRESS}"


@pytest.mark.noauth
async def test_address_history_and_detail_do_not_mix_chains(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    for chain in ("ethereum", "sepolia", None):
        db_session.add(
            RiskEvent(
                address=ADDRESS,
                severity=RiskLevel.HIGH,
                event_type=chain or "unattributed",
                details={"chain": chain} if chain else {},
            )
        )
    await db_session.commit()

    for route in ("events", "risk"):
        response = await client.get(f"{BASE}/{route}?chain=ethereum")
        assert response.status_code == 200, response.text
        body = response.json()
        events = body if route == "events" else body["recent_events"]
        assert [item["event_type"] for item in events] == ["ethereum"]
        assert events[0]["chain"] == "ethereum"
    response = await client.get(f"{BASE}/events?chain=unconfigured")
    assert response.status_code == 400


async def test_dashboard_joins_amount_by_transaction_hash_and_chain(
    db_session: AsyncSession,
) -> None:
    tx_hash = "0x" + "93" * 32
    for chain, amount in (("ethereum", 120), ("sepolia", 3)):
        db_session.add(
            Transaction(
                chain=chain,
                tx_hash=tx_hash,
                from_address=ADDRESS,
                to_address=ADDRESS,
                value=1,
                block_number=1,
                value_usd=amount,
            )
        )
        db_session.add(
            RiskEvent(
                event_type=chain,
                address=ADDRESS,
                tx_hash=tx_hash,
                details={"chain": chain},
            )
        )
    db_session.add(RiskEvent(event_type="unattributed", address=ADDRESS, tx_hash=tx_hash))
    await db_session.commit()
    dashboard = await get_dashboard_events(db_session, "admin")
    events = dashboard["events"]
    assert isinstance(events, list)
    assert {e["type"]: e["amount"] for e in events} == {
        "sepolia": 3,
        "ethereum": 120,
        "unattributed": None,
    }


@pytest.mark.noauth
async def test_unmatched_lookup_stays_unstored_across_a_rollback(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    from sqlalchemy import select

    from app.models import AddressRisk

    first = await client.get(f"{BASE}/risk?chain=ethereum")
    assert first.status_code == 200, first.text
    await db_session.rollback()
    second = await client.get(f"{BASE}/risk?chain=ethereum")
    assert second.status_code == 200, second.text
    assert first.json()["status"] == second.json()["status"] == "NOT_STORED"
    assert second.json()["id"] == first.json()["id"]
    stored = await db_session.scalar(
        select(AddressRisk).where(AddressRisk.address == ADDRESS, AddressRisk.chain == "ethereum")
    )
    assert stored is None


async def test_request_publishes_only_after_commit_and_discards_failed_savepoint(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        database, "get_async_session_maker", lambda: async_sessionmaker(db_session.bind)
    )
    cache = CacheService()
    async with asynccontextmanager(get_db)() as session:
        async with session.begin_nested() as savepoint:
            cache_after_commit(session, cache, "aborted", {"score": 100}, 60)
            await savepoint.rollback()
        cache_after_commit(session, cache, "committed", {"score": 85}, 60)
        assert await cache.get_json("committed") is None
    assert await cache.get_json("aborted") is None
    assert await cache.get_json("committed") == {"score": 85}

    with pytest.raises(ValueError, match="abort"):
        async with asynccontextmanager(get_db)() as session:
            cache_after_commit(session, cache, "committed", {"score": 0}, 60)
            raise ValueError("abort")
    assert await cache.get_json("committed") == {"score": 85}


@pytest.mark.noauth
async def test_score_alone_is_not_source_evidence_or_a_transfer_authorization(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    db_session.add(RiskRule(name="global", condition={"always_apply": True}, risk_score_impact=100))
    await db_session.commit()
    query = f"{BASE}/risk?chain=ethereum&operation=transfer&asset=native"
    response = await client.get(query)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["risk_level"] == "CRITICAL"
    assert body["known_address"] is False
    result = body["screening"]
    assert result["chain"] == "ethereum"
    assert result["asset"] == "native"
    assert result["operation"] == "transfer"
    assert result["list_status"] == "unknown"
    assert result["quality"] == "unavailable"
    assert result["degraded"] is True
    assert result["action"] == "block"
    assert result["transaction_authorized"] is False
    assert not result["sources"]
    assert "missing_required_rules" in result["reason_codes"]
    assert "chain_not_covered" in result["reason_codes"]
    assert result["data_version"] is None and result["evidence_at"] is None
    assert UUID(result["decision_id"]).version == 4
    assert datetime.fromisoformat(result["read_at"]) >= datetime.fromisoformat(
        result["evaluated_at"]
    )
    assert len(result["policy_version"]) == 64
    assert len(result["decision_digest"]) == 64
    repeated = (await client.get(query)).json()["screening"]
    assert repeated["decision_id"] != result["decision_id"]
    assert repeated["policy_version"] == result["policy_version"]
    assert (await client.get(f"{BASE}/risk?operation=transfer&asset=native")).status_code == 400
    assert (await client.get(f"{BASE}/risk?operation=transfer&chain=ethereum")).status_code == 400
