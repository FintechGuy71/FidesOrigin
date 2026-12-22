"""An ordinary screening may calculate a score without publishing it."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import delete, update

from app.models import AddressRisk, RiskRule
from tests.test_versioned_screening import HIT, MISS, REVIEW, activate, manifest
from tests.test_versioned_screening import rpc as rpc

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = pytest.mark.noauth


@pytest.mark.parametrize("batch", [False, True])
@pytest.mark.parametrize(
    "case",
    [
        "missing_rule",
        "changed_weight",
        "review_member",
        "conflicting_registry",
        "unavailable_registry",
        "incomplete_archive",
        "candidate",
        "pending",
        "invalid_manifest",
        "expired",
        "withdrawn",
    ],
)
async def test_ordinary_lookup_respects_published_score(
    client: AsyncClient, db_session: AsyncSession, rpc: dict[str, Any], batch: bool, case: str
) -> None:
    data = manifest()
    account = HIT
    if case == "review_member":
        account = REVIEW
        data["members"][REVIEW] = dict(data["members"][HIT], review=True, sources=["openSanctions"])
        data["review_candidates"] = []
        rpc["listed"].add(REVIEW)
    elif case == "candidate":
        account = REVIEW
    elif case in {"withdrawn", "pending"}:
        account = MISS
        data["removed" if case == "withdrawn" else "pending_removals"] = [account]
    elif case == "conflicting_registry":
        rpc["listed"].clear()
    elif case == "unavailable_registry":
        rpc["available"] = False
    elif case == "incomplete_archive":
        data["community"]["healthy"] = False
        account = MISS
    elif case == "invalid_manifest":
        data["root"] = "invalid"
        rpc["listed"].clear()
    elif case == "expired":
        data["expires_at"] = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
        account = MISS

    factors = [{"name": "sanctioned_list", "weight": 1, "score": 100}]
    prior = AddressRisk(
        address=account,
        chain="sepolia",
        status="CONFIRMED",
        risk_score=100,
        risk_level="CRITICAL",
        tags=[],
        risk_factors=factors,
    )
    db_session.add(prior)
    await activate(db_session, data)
    if case == "missing_rule":
        await db_session.execute(delete(RiskRule).where(RiskRule.name == "sanctioned_list"))
    elif case in {"changed_weight", "review_member"}:
        await db_session.execute(
            update(RiskRule).where(RiskRule.name == "sanctioned_list").values(risk_weight=0.5)
        )
    await db_session.commit()

    if batch:
        result = await client.post(
            "/api/v1/address/batch-check",
            json={"addresses": [account], "chainId": 11155111, "operation": "screen"},
        )
        assert result.status_code == 200, result.text
        response = result.json()["results"][0]
        assert response["evaluation_status"] == "completed"
    else:
        result = await client.get(
            f"/api/v1/address/{account}/risk?chain=sepolia&force_refresh=true"
        )
        assert result.status_code == 200, result.text
        response = result.json()
    screening = response["screening"]
    if case == "missing_rule":
        assert "missing_required_rules" in screening["reason_codes"]
    if case in {"missing_rule", "changed_weight", "review_member"}:
        assert screening["action"] == "block"
        assert response["risk_score"] == (0 if case == "missing_rule" else 50)
    await db_session.refresh(prior)
    if case == "withdrawn":
        assert screening["list_status"] == "no_match"
        assert prior.risk_score == 0 and prior.risk_factors == []
    else:
        assert prior.risk_score == 100 and prior.risk_level == "CRITICAL"
        assert prior.risk_factors == factors
