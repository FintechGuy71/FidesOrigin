"""The dashboard describes the same screening population as the public API."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import update

from app.core.security import create_access_token, get_current_admin_user
from app.main import app
from app.models import AddressRisk, DailySyncRelease, Transaction
from tests.test_public_intelligence import archived_release
from tests.test_versioned_screening import HIT, activate

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

SUMMARY = "/api/v1/dashboard/summary"
STATS = "/api/v1/dashboard/stats"


@pytest.mark.parametrize("path", [SUMMARY, STATS])
async def test_dashboard_requires_admin_bearer(path: str, client: AsyncClient) -> None:
    viewer = create_access_token("viewer", role="viewer")
    admin = create_access_token("admin", role="admin")
    rejected: list[dict[str, str]] = [{}, {"X-API-Key": "read-key"}, {"Authorization": f"Bearer {viewer}"}]
    for headers in rejected:
        assert (await client.get(path, headers=headers)).status_code == 401
    assert (await client.get(path, headers={"Authorization": f"Bearer {admin}"})).status_code == 200


@pytest.fixture
def admin(monkeypatch: pytest.MonkeyPatch) -> None:
    async def identity() -> str:
        return "dashboard-test"

    overrides = app.dependency_overrides.copy()
    overrides[get_current_admin_user] = identity
    monkeypatch.setattr(app, "dependency_overrides", overrides)


@pytest.mark.usefixtures("admin")
async def test_dashboard_does_not_turn_rows_into_decisions(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    release = archived_release(healthy=True)
    await activate(db_session, release)
    for chain in ("ethereum", "sepolia"):
        db_session.add(AddressRisk(
            chain=chain, address=HIT, risk_score=Decimal(100), risk_level="CRITICAL",
            status="CONFIRMED", tags=["sanctioned"],
        ))
    db_session.add(AddressRisk(
        chain="ethereum", address="0x" + "11" * 20, risk_score=Decimal(90), risk_level="HIGH",
        status="CONFIRMED", tags=["sanctioned"],
    ))
    db_session.add(AddressRisk(
        chain="ethereum", address="0x" + "22" * 20, risk_score=Decimal(0), risk_level="LOW",
        status="PENDING", tags=[],
    ))
    db_session.add(Transaction(
        tx_hash="0x" + "ff" * 32, chain="sepolia", from_address=HIT, to_address="0x" + "33" * 20,
        value=Decimal(1), block_number=1, status="confirmed",
    ))
    await db_session.commit()
    response = await client.get(SUMMARY)
    assert response.status_code == 200
    summary = response.json()
    public = (await client.get("/api/v1/public/stats?methodology=sepolia-attributed-v2")).json()
    assert summary["risk_addresses"]["value"] == public["risk_addresses_total"] == 2
    assert summary["risk_addresses"]["high"] == public["risk_addresses_high"] == 1
    assert (await client.get(STATS)).json()["risk_addresses"] == summary["risk_addresses"]
    assert summary["risk_addresses"]["methodology"] == public["methodology"]
    assert summary["risk_addresses"]["evidence_at"] == public["evidence_at"]
    assert summary["risk_addresses"]["expires_at"] == public["expires_at"]
    for field in ("data_version", "block_number", "root"):
        assert summary["risk_addresses"][field] == public[field]
    assert summary["risk_addresses"]["release_status"] == "current"
    assert summary["compliance_rate"] == {"value": None, "change": None}
    assert summary["monitored_transactions"]["value"] == 1


@pytest.mark.usefixtures("admin")
@pytest.mark.parametrize("state", ["unverified", "expired", "invalid_block"])
async def test_dashboard_never_presents_unverified_counts_as_current(
    state: str, client: AsyncClient, db_session: AsyncSession,
) -> None:
    if state == "expired":
        release = archived_release(healthy=True)
        observed = datetime.now(UTC) - timedelta(hours=27)
        release.update(evidence_at=observed.isoformat(), expires_at=(observed + timedelta(hours=26)).isoformat())
        release["community"]["observed_at"] = observed.isoformat()
        await activate(db_session, release)
    if state == "invalid_block":
        await activate(db_session, archived_release(healthy=True))
        await db_session.execute(update(DailySyncRelease).values(block_number=0))
        await db_session.commit()

    response = await client.get(SUMMARY)
    assert response.status_code == 200
    body = response.json()
    assert body["risk_addresses"]["value"] is None
    assert body["risk_addresses"]["high"] is None
    assert body["risk_addresses"]["release_status"] == ("expired" if state == "expired" else "unverified")
    assert body["compliance_rate"]["value"] is None
    assert body["monitored_transactions"]["value"] == 0
