"""Synthetic daily releases at the production HTTP, PostgreSQL and RPC boundaries."""

from __future__ import annotations

import asyncio
import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import httpx
import pytest

from app.models import DailySyncRelease, RiskRule
from app.services import chain_registry_service as registry

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

HIT = "0x" + "ab" * 20
MISS = "0x" + "cd" * 20
REVIEW = "0x" + "ef" * 20
ASSET = "0x" + "09" * 20
BLOCK = "0x" + "56" * 32
pytestmark = pytest.mark.noauth


def checksum(value: object) -> str:
    # data-sync/src/dailyRelease.js wire format, before storage as JSONB.
    return hashlib.sha256(
        json.dumps(value, separators=(",", ":"), sort_keys=True).encode()
    ).hexdigest()


def manifest() -> dict[str, Any]:
    observed = datetime.now(UTC) - timedelta(hours=1)
    return {
        "schema": "fidesorigin.daily.v1",
        "chain": "sepolia",
        "chain_id": 11155111,
        "evidence_at": observed.isoformat(),
        "expires_at": (observed + timedelta(hours=26)).isoformat(),
        "root": "0x" + "39" * 32,
        "complete": True,
        "sources": {
            key: {
                "authority": "aggregator" if key == "openSanctions" else "official",
                "count": 1,
                "digest": checksum([REVIEW if key == "openSanctions" else HIT]),
                "healthy": True,
            }
            for key in ["ofac", "hmt", "openSanctions"]
        },
        "members": {
            HIT: {"sources": ["ofac", "hmt"], "review": False, "score": 100, "tier": 4, "tags": []}
        },
        "pending_removals": [],
        "removed": [],
        "review_candidates": [REVIEW],
        "risk_only": [],
    }


async def activate(db: AsyncSession, data: dict[str, Any]) -> None:
    db.add_all(
        [
            RiskRule(name="sanctioned_list", risk_score_impact=100, priority=1),
            RiskRule(name="scam_list", risk_score_impact=75, priority=2),
            DailySyncRelease(
                chain="sepolia",
                status="active",
                version=checksum(data),
                manifest=data,
                activated_at=datetime.now(UTC),
                block_number=188,
                block_hash=BLOCK,
            ),
        ]
    )
    await db.commit()


@pytest.fixture
def rpc(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    state: dict[str, Any] = {"listed": {HIT}, "blocks": [], "available": True}

    async def reply(_transport: httpx.AsyncHTTPTransport, request: httpx.Request) -> httpx.Response:
        if not state["available"]:
            raise httpx.ConnectError("unavailable")
        call, block = json.loads(request.content)["params"]
        state["blocks"].append(block)
        if "0x" + call["data"][-40:] == state.get("stall"):
            await asyncio.Event().wait()
        listed = "0x" + call["data"][-40:] in state["listed"]
        return httpx.Response(200, json={"result": "0x" + str(int(listed)).zfill(64)})

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reply)
    monkeypatch.setattr(registry.settings, "CHAIN_READ_FALLBACK_ENABLED", True)
    monkeypatch.setattr(registry.settings, "SEPOLIA_RPC_URLS", "https://rpc.example.test")
    return state


async def test_membership_and_absence_are_limited_to_one_verified_snapshot(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    data = manifest()
    await activate(db_session, data)
    for address, membership, action in (
        (HIT, "match", "block"),
        (MISS, "no_match", "allow"),
        (REVIEW, "unknown", "review"),
    ):
        response = await client.get(
            f"/api/v1/address/{address}/risk?chain=sepolia&force_refresh=true"
        )
        assert response.status_code == 200, response.text
        body = response.json()
        check = body["screening"]
        assert check["list_status"] == membership
        assert check["action"] == action
        assert check["transaction_authorized"] is False
        assert check["data_version"] == checksum(data)
        assert check["block_hash"] == BLOCK and check["block_number"] == 188
        assert check["root"] == data["root"]
        assert datetime.fromisoformat(check["evidence_at"]) == datetime.fromisoformat(
            data["evidence_at"]
        )
        assert set(check["covered_sources"]) == {"hmt", "ofac", "openSanctions"}
        if address == HIT:
            assert set(check["sources"]) == {"hmt", "ofac"}
            assert body["risk_level"] == "CRITICAL"
        elif address == MISS:
            assert not check["sources"]
            assert body["risk_level"] == "UNKNOWN"
            assert body["known_address"] is False
    assert rpc["blocks"] == [{"blockHash": BLOCK, "requireCanonical": True}] * 3


async def test_expiry_rpc_disagreement_and_incomplete_release_never_clear(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    from sqlalchemy import update

    data = manifest()
    await activate(db_session, data)
    url = f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true"

    async def expect(quality: str, reason: str) -> None:
        response = await client.get(url)
        assert response.status_code == 200, response.text
        check = response.json()["screening"]
        assert check["quality"] == quality
        assert check["list_status"] == "unknown"
        assert check["action"] != "allow"
        assert check["degraded"]
        assert reason in check["reason_codes"]

    rpc["available"] = False
    await expect("unavailable", "rpc_unavailable")
    rpc["available"] = True
    rpc["listed"] = {HIT, MISS}
    await expect("conflict", "registry_conflict")
    rpc["listed"] = {HIT}
    cases: list[tuple[dict[str, Any], str, str]] = [
        ({"complete": False, "pending_removals": [MISS]}, "unavailable", "pending_removal"),
        (
            {"expires_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat()},
            "stale",
            "evidence_outside_window",
        ),
        ({"root": "0x" + "0" * 64}, "conflict", "invalid_manifest"),
        ({"chain_id": 1}, "conflict", "invalid_manifest"),
    ]
    for change, quality, reason in cases:
        modified = {**data, **change}
        await db_session.execute(
            update(DailySyncRelease).values(manifest=modified, version=checksum(modified))
        )
        await db_session.commit()
        await expect(quality, reason)
    await db_session.execute(update(DailySyncRelease).values(manifest=data))
    await db_session.commit()
    await expect("conflict", "invalid_manifest")


async def test_existing_overflow_bad_rules_and_pending_versions_freeze_screening(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    await activate(db_session, manifest())
    url = f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true"
    original = (await client.get(url)).json()["screening"]
    assert original["action"] == "allow"
    protected = (await client.get(f"{url}&operation=transfer&asset={ASSET}")).json()["screening"]
    assert protected["action"] == "review" and not protected["transaction_authorized"]
    db_session.add(
        DailySyncRelease(chain="sepolia", version="e" * 64, status="prepared", manifest={})
    )
    await db_session.commit()
    pending = (await client.get(url)).json()["screening"]
    assert pending["action"] == "review" and "release_in_progress" in pending["reason_codes"]
    db_session.add(RiskRule(name="legacy", condition={"nonexistent": True}, risk_score_impact=10))
    await db_session.commit()
    legacy = (await client.get(url)).json()["screening"]
    assert "unexecutable_rule" in legacy["reason_codes"] and legacy["action"] == "review"
    assert legacy["policy_version"] != original["policy_version"]
    db_session.add_all(RiskRule(name=f"r{i}", condition={"foo": 1}) for i in range(48))
    await db_session.commit()
    overflow = (await client.get(url)).json()["screening"]
    assert overflow["policy_version"] is None
    assert "rules_truncated" in overflow["reason_codes"] and overflow["action"] == "review"
    assert len(rpc["blocks"]) == 5


async def test_batch_keeps_completed_rows_and_indexes_past_a_stalled_dependency(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.controllers import addresses

    data = manifest()
    await activate(db_session, data)
    rpc["stall"] = MISS
    monkeypatch.setattr(addresses, "BATCH_RISK_DEADLINE_SECONDS", 1.0)
    payload = {
        "addresses": [HIT, MISS, REVIEW, HIT],
        "chainId": 11155111,
        "asset": ASSET,
        "operation": "transfer",
    }
    async with asyncio.timeout(2):
        response = await client.post("/api/v1/address/batch-check", json=payload)
    assert response.status_code == 200, response.text
    rows = response.json()["results"]
    assert [item["address"] for item in rows] == payload["addresses"]
    assert [item["index"] for item in rows] == [0, 1, 2, 3]
    assert [item["screening"]["action"] for item in rows] == ["block", "review", "review", "block"]
    assert rows[1]["risk_level"] == "UNKNOWN" and rows[1]["error_code"] == "timeout"
    assert "timeout" in rows[1]["screening"]["reason_codes"]
    assert all(row["screening"]["asset"] == ASSET for row in rows)
    assert all(row["screening"]["transaction_authorized"] is False for row in rows)
    assert rows[0]["screening"]["decision_id"] != rows[3]["screening"]["decision_id"]
    assert response.json()["summary"]["unknownRisk"] == 2
    assert len(rpc["blocks"]) == 3


async def test_versioned_risk_only_entry_and_uncovered_age_cannot_be_cleared(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    data = manifest()
    data["risk_only"] = [MISS]
    await activate(db_session, data)
    response = await client.get(f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["risk_level"] == "MEDIUM" and body["known_address"] is True
    assert body["screening"]["list_status"] == "no_match"
    assert body["screening"]["action"] == "review"
    assert body["screening"]["community_listed"] is True
    assert not body["screening"]["sources"]
    db_session.add(RiskRule(name="new_address", condition={"min_days": 7}, risk_score_impact=10))
    await db_session.commit()
    other = "0x" + "57" * 20
    result = (
        await client.get(f"/api/v1/address/{other}/risk?chain=sepolia&force_refresh=true")
    ).json()
    assert result["screening"]["action"] == "review"
    assert "address_history_unavailable" in result["screening"]["reason_codes"]
    assert len(rpc["blocks"]) == 2
