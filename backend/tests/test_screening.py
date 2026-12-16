"""Production address API and transaction boundary regressions."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from app.controllers.dashboard import get_dashboard_events
from app.models import RiskEvent, RiskLevel, Transaction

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
