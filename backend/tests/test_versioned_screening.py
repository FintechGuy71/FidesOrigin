"""Synthetic daily releases at the production HTTP, PostgreSQL and RPC boundaries."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import sys
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from uuid import uuid4

import httpx
import pytest

from app.core.di import get_container
from app.core.exceptions import ConflictException
from app.models import DailySyncOutbox, DailySyncRelease, RiskRule
from app.services import chain_registry_service as registry
from app.services.monitor_reviews import MonitorReviews, ReviewCommand

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

HIT = "0x" + "ab" * 20
MISS = "0x" + "cd" * 20
REVIEW = "0x" + "ef" * 20
COMMUNITY = "0x" + "45" * 20
ASSET = "0x" + "09" * 20
BLOCK = "0x" + "56" * 32
pytestmark = pytest.mark.noauth


def checksum(value: object) -> str:
    # data-sync/src/dailyRelease.js wire format, before storage as JSONB.
    return hashlib.sha256(
        json.dumps(value, separators=(",", ":"), sort_keys=True).encode()
    ).hexdigest()


@pytest.mark.parametrize(
    ("extra", "available"),
    [
        ({}, True),
        ({"scope": "historical_only"}, True),
        ({"scope": "live"}, False),
        ({"scope": None}, False),
    ],
)
async def test_optional_archive_scope_cannot_claim_live_coverage(
    extra: dict[str, object], available: bool
) -> None:
    from unittest.mock import AsyncMock, MagicMock

    from app.services.daily_evidence import DailyEvidence

    data = manifest()
    data["community"].update(extra)
    release = DailySyncRelease(
        chain="sepolia",
        status="active",
        version=checksum(data),
        manifest=data,
        activated_at=datetime.now(UTC),
        block_number=188,
        block_hash=BLOCK,
    )
    db = MagicMock()
    db.scalar = AsyncMock(return_value="daily_sync_releases")
    db.execute = AsyncMock(return_value=MagicMock())
    db.execute.return_value.one_or_none.return_value = (release, "1", False)
    evidence = await DailyEvidence.load(db, "sepolia")
    assert evidence.base.quality == "valid" and evidence.manifest is not None
    assert evidence.manifest.community == data["community"]
    assert evidence.manifest.risk_only == [COMMUNITY]
    assert evidence.community == (frozenset({COMMUNITY}) if available else None)
    assert evidence.base.degraded is not available


@pytest.mark.parametrize(
    ("case", "hint"),
    [("expired", True), ("carried", True), ("digest", False), ("file", False), ("future", False)],
)
async def test_degraded_archive_retains_only_verified_hints_without_database_tags(
    case: str, hint: bool, rpc: dict[str, Any]
) -> None:
    from unittest.mock import AsyncMock, MagicMock

    from app.services.daily_evidence import DailyEvidence

    data = manifest()
    observed = datetime.now(UTC) - timedelta(days=2)
    data["community"].update(
        observed_at=observed.isoformat(),
        healthy=case == "expired",
        scope="historical_only",
        archive={"address_count": 1, "sha256": hashlib.sha256(COMMUNITY.encode()).hexdigest()},
    )
    if case == "expired":
        data.update(
            evidence_at=observed.isoformat(),
            expires_at=(observed + timedelta(hours=26)).isoformat(),
        )
    elif case == "digest":
        data["community"]["digest"] = "f" * 64
    elif case == "file":
        data["community"]["archive"]["sha256"] = "f" * 64
    elif case == "future":
        data["community"]["observed_at"] = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    release = DailySyncRelease(
        chain="sepolia",
        status="active",
        version=checksum(data),
        manifest=data,
        activated_at=datetime.now(UTC),
        block_number=188,
        block_hash=BLOCK,
    )
    db = MagicMock()
    db.scalar = AsyncMock(return_value="daily_sync_releases")
    db.execute = AsyncMock(return_value=MagicMock())
    db.execute.return_value.one_or_none.return_value = (release, "1", False)
    daily = await DailyEvidence.load(db, "sepolia")
    for address in (COMMUNITY, MISS):
        evidence = await daily.for_address(address, "sepolia", read_registry=True, refresh=True)
        assert evidence.community_listed is None and evidence.degraded
        assert "community_unavailable" in evidence.reason_codes
        assert ("scam_sniffer_historical" in evidence.reason_codes) == (
            hint and address == COMMUNITY
        )
    assert rpc["blocks"]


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
        "risk_only": [COMMUNITY],
        "community": {
            "healthy": True,
            "count": 1,
            "digest": checksum([COMMUNITY]),
            "observed_at": observed.isoformat(),
        },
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
        if "entered" in state:
            state["entered"].set()
            await state["resume"].wait()
        if "0x" + call["data"][-40:] == state.get("stall"):
            await asyncio.Event().wait()
        listed = "0x" + call["data"][-40:] in state["listed"]
        return httpx.Response(200, json={"result": "0x" + str(int(listed)).zfill(64)})

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reply)
    monkeypatch.setattr(registry.settings, "CHAIN_READ_FALLBACK_ENABLED", True)
    monkeypatch.setattr(registry.chain_registry_service, "_cache", {})
    monkeypatch.setattr(registry.chain_registry_service, "_conflicts", {})
    monkeypatch.setattr(registry.chain_registry_service, "_overflow_until", None)
    monkeypatch.setattr(registry.settings, "SEPOLIA_RPC_URLS", "https://rpc.example.test")
    return state


@pytest.fixture
def archive_rpc(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    state: dict[str, Any] = {"primary": [], "archive": []}

    async def reply(_transport: httpx.AsyncHTTPTransport, request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        if request.url.host == "ethereum-sepolia-rpc.publicnode.com":
            state["primary"].append(payload)
            error = {
                "code": -32000,
                "message": "state not available: historical state 0x" + "f" * 64,
            }
            body = {"jsonrpc": "2.0", "id": 1, "error": error}
            if payload["params"][0]["data"].endswith(state.get("direct_conflict", "disabled")):
                body = {"jsonrpc": "2.0", "id": 1, "result": "0x" + f"{state.get('flag', 0):064x}"}
            return httpx.Response(200, json=body)
        state["archive"].append(request)
        result = (
            "0xaa36a7"
            if payload["method"] == "eth_chainId"
            else ("0x" + f"{32:064x}{1:064x}" + HIT[2:].zfill(64))
        )
        return httpx.Response(
            200,
            json={"jsonrpc": "2.0", "id": payload["id"], "result": result},
            headers={"Set-Cookie": "test=should_not_be_forwarded"},
        )

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reply)
    monkeypatch.setattr(registry.settings, "CHAIN_READ_FALLBACK_ENABLED", True)
    monkeypatch.setattr(registry.settings, "SEPOLIA_RPC_URLS", None)
    monkeypatch.setattr(
        registry.settings, "SEPOLIA_RPC_URL", "https://ethereum-sepolia-rpc.publicnode.com"
    )
    monkeypatch.setattr(
        registry.settings, "RISK_REGISTRY_ADDRESS", "0x953f985f38f94d6159c0600d1f15D543895cE896"
    )
    monkeypatch.setattr(registry.chain_registry_service, "_cache", {})
    monkeypatch.setattr(registry.chain_registry_service, "_conflicts", {})
    monkeypatch.setattr(registry.chain_registry_service, "_overflow_until", None)
    monkeypatch.setattr(registry.chain_registry_service, "_circuit_opened_at", None)
    monkeypatch.setattr(registry.chain_registry_service, "_failure_count", 0)
    return state


async def test_pruned_confirmed_read_verifies_the_public_set_without_a_user_query(
    client: httpx.AsyncClient, db_session: AsyncSession, archive_rpc: dict[str, Any]
) -> None:
    await activate_legacy_ofac(db_session, manifest())
    for address, status, action in ((MISS, "no_match", "allow"), (HIT, "match", "block")):
        before = datetime.now(UTC)
        response = await client.get(
            f"/api/v1/address/{address}/risk?chain=sepolia&force_refresh=true"
        )
        assert response.status_code == 200, response.text
        check = response.json()["screening"]
        assert (check["list_status"], check["action"]) == (status, action)
        assert check["registry_flag"] is (address == HIT)
        assert before <= datetime.fromisoformat(check["registry_read_at"]) <= datetime.now(UTC)
        assert not check["reason_codes"] and not check["degraded"]
    assert len(archive_rpc["primary"]) == 2
    assert len(archive_rpc["archive"]) == 4
    for request in archive_rpc["archive"]:
        assert request.url == httpx.URL("https://sepolia.gateway.tenderly.co")
        assert request.method == "POST"
        assert not {"authorization", "cookie", "x-api-key", "referer"}.intersection(request.headers)
        body = json.loads(request.content)
        if body["method"] == "eth_chainId":
            assert body["params"] == []
        else:
            assert body["method"] == "eth_call"
            assert body["params"] == [
                {"to": "0x953f985f38f94d6159c0600d1f15D543895cE896", "data": "0x93f8a1dc"},
                {"blockHash": BLOCK, "requireCanonical": True},
            ]
        assert MISS[2:] not in request.content.decode() and HIT[2:] not in request.content.decode()


async def test_same_block_direct_refresh_cannot_turn_a_conflict_into_clearance(
    client: httpx.AsyncClient, db_session: AsyncSession, archive_rpc: dict[str, Any]
) -> None:
    await activate_legacy_ofac(db_session, manifest())
    url = f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true"
    archive_rpc.update(direct_conflict=MISS[2:], flag=1)
    first = (await client.get(url)).json()["screening"]
    assert first["quality"] == "conflict" and first["action"] == "block"
    archive_rpc["flag"] = 0
    second = (await client.get(url)).json()["screening"]
    assert second["block_hash"] == first["block_hash"]
    assert second["action"] != "allow"
    assert second["list_status"] == "unknown" and second["quality"] == "conflict"
    assert "registry_conflict" in second["reason_codes"]
    assert len(archive_rpc["primary"]) == 2 and not archive_rpc["archive"]


@pytest.mark.parametrize("address", [HIT, MISS])
async def test_pruned_refresh_never_overrides_an_existing_direct_conflict(
    client: httpx.AsyncClient, db_session: AsyncSession, archive_rpc: dict[str, Any], address: str
) -> None:
    await activate_legacy_ofac(db_session, manifest())
    url = f"/api/v1/address/{address}/risk?chain=sepolia&force_refresh=true"
    archive_rpc.update(direct_conflict=address[2:], flag=int(address == MISS))
    first = (await client.get(url)).json()["screening"]
    assert first["quality"] == "conflict" and "registry_conflict" in first["reason_codes"]
    del archive_rpc["direct_conflict"]
    second = (await client.get(url)).json()["screening"]
    assert second["quality"] == "conflict" and "registry_conflict" in second["reason_codes"]
    assert second["registry_read_at"] is None and second["registry_flag"] is None
    assert second["list_status"] == "unknown" and second["action"] != "allow"
    assert len(archive_rpc["primary"]) == 2 and not archive_rpc["archive"]


@pytest.mark.parametrize("operation", ["screen", "transfer"])
async def test_pruned_batch_reuses_only_its_own_verified_set_and_keeps_direct_conflicts(
    client: httpx.AsyncClient, db_session: AsyncSession, archive_rpc: dict[str, Any], operation: str
) -> None:
    await activate_legacy_ofac(db_session, manifest())
    archive_rpc["direct_conflict"] = HIT[2:]
    batch = await client.post(
        "/api/v1/address/batch-check",
        json={
            "chainId": 11155111,
            "addresses": [HIT, MISS, COMMUNITY, REVIEW],
            "operation": operation,
            "asset": "native",
        },
    )
    assert batch.status_code == 200, batch.text
    hit, miss, community, review = [r["screening"] for r in batch.json()["results"]]
    assert hit["quality"] == "conflict" and "registry_conflict" in hit["reason_codes"]
    assert miss["action"] == ("allow" if operation == "screen" else "review")
    assert community["action"] == "review"
    assert miss["registry_read_at"] == community["registry_read_at"]
    assert "source_review_required" in review["reason_codes"] and review["registry_flag"] is None
    assert len(archive_rpc["primary"]) == 4 and len(archive_rpc["archive"]) == 2
    second = await client.get(f"/api/v1/address/{MISS}/risk?chain=sepolia")
    assert second.json()["screening"]["registry_read_at"] != miss["registry_read_at"]
    assert len(archive_rpc["archive"]) == 4


@pytest.mark.parametrize("case", ["pending", "incomplete", "stale", "review", "invalid"])
async def test_pruned_primary_does_not_send_archive_calls_for_unverified_evidence(
    case: str, client: httpx.AsyncClient, db_session: AsyncSession, archive_rpc: dict[str, Any]
) -> None:
    data = manifest()
    if case == "pending":
        db_session.add(
            DailySyncRelease(chain="sepolia", version="f" * 64, status="prepared", manifest={})
        )
    elif case == "incomplete":
        data.update(complete=False, pending_removals=[MISS])
    elif case == "stale":
        data["expires_at"] = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    elif case == "review":
        data["members"][HIT]["review"] = True
    elif case == "invalid":
        data["sources"]["ofac"]["digest"] = "f" * 64
    await activate_legacy_ofac(db_session, data)
    response = await client.get(f"/api/v1/address/{HIT}/risk?chain=sepolia&force_refresh=true")
    check = response.json()["screening"]
    assert check["action"] != "allow" and check["list_status"] == "unknown"
    assert check["registry_flag"] is None and check["registry_read_at"] is None
    assert len(archive_rpc["primary"]) == 1 and not archive_rpc["archive"]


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


async def test_unmatched_queries_never_enter_risk_intelligence(
    client: httpx.AsyncClient, db_session: AsyncSession, rpc: dict[str, Any]
) -> None:
    from sqlalchemy import select

    from app.models import AddressRisk

    assert isinstance(rpc, dict)
    await activate(db_session, manifest())
    detail = await client.get(f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true")
    assert detail.status_code == 200, detail.text
    assert detail.json()["status"] == "NOT_STORED"
    assert detail.json()["screening"]["list_status"] == "no_match"

    batch = await client.post(
        "/api/v1/address/batch-check",
        json={"addresses": [MISS], "chainId": 11155111, "operation": "screen"},
    )
    assert batch.status_code == 200, batch.text
    assert batch.json()["results"][0]["screening"]["list_status"] == "no_match"

    stored = await db_session.scalar(
        select(AddressRisk).where(AddressRisk.address == MISS, AddressRisk.chain == "sepolia")
    )
    assert stored is None
    search = await client.get(f"/api/v1/address/search?query={MISS}")
    assert search.status_code == 200, search.text
    assert search.json()["total"] == 0


async def test_search_excludes_legacy_unmatched_query_rows(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    from sqlalchemy import select

    from app.models import AddressRisk

    unmatched = "0x" + "31" * 20
    sanctioned = "0x" + "32" * 20
    db_session.add_all(
        [
            AddressRisk(
                address=unmatched,
                chain="sepolia",
                risk_score=0,
                risk_level="UNKNOWN",
                risk_factors=[],
                status="PENDING",
                report_count=0,
                tags=[],
            ),
            AddressRisk(
                address=sanctioned,
                chain="sepolia",
                risk_score=100,
                risk_level="CRITICAL",
                risk_factors=[
                    {
                        "name": "sanctioned_list",
                        "weight": 1,
                        "score": 100,
                        "description": "sanctioned",
                    }
                ],
                status="CONFIRMED",
                report_count=0,
                tags=["OFAC_SDN_ADVANCED"],
            ),
        ]
    )
    await db_session.commit()

    all_rows = await client.get("/api/v1/address/search?page_size=100")
    assert all_rows.status_code == 200, all_rows.text
    assert all_rows.json()["total"] == 1
    assert [item["address"] for item in all_rows.json()["items"]] == [sanctioned]

    legacy = await client.get(f"/api/v1/address/search?query={unmatched}")
    assert legacy.status_code == 200, legacy.text
    assert legacy.json()["total"] == 0
    assert legacy.json()["items"] == []

    stored = await db_session.scalar(
        select(AddressRisk).where(AddressRisk.address == unmatched, AddressRisk.chain == "sepolia")
    )
    assert stored is not None


async def test_missing_release_and_zero_block_hash_never_claim_coverage(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    from sqlalchemy import update

    url = f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true"
    missing = (await client.get(url)).json()["screening"]
    assert missing["degraded"] is True
    assert missing["list_status"] == "unknown" and "no_confirmed_version" in missing["reason_codes"]
    await activate(db_session, manifest())
    await db_session.execute(update(DailySyncRelease).values(block_hash="0x" + "00" * 32))
    await db_session.commit()
    invalid = (await client.get(url)).json()["screening"]
    assert invalid["list_status"] == "unknown" and invalid["action"] == "review"
    assert invalid["block_hash"] is None and "invalid_manifest" in invalid["reason_codes"]
    assert all(block == "latest" for block in rpc["blocks"])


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
    assert rows[1]["record_scope"] == rows[1]["evaluation_status"] == "unavailable"
    assert "timeout" in rows[1]["screening"]["reason_codes"]
    assert all(row["screening"]["asset"] == ASSET for row in rows)
    assert all(row["screening"]["transaction_authorized"] is False for row in rows)
    assert rows[0]["screening"]["decision_id"] != rows[3]["screening"]["decision_id"]
    assert response.json()["summary"]["unknownRisk"] == 2
    assert len(rpc["blocks"]) == 3


async def test_batch_distinguishes_invalid_input_from_fresh_miss_and_archive(
    client: httpx.AsyncClient, db_session: AsyncSession, rpc: dict[str, Any]
) -> None:
    await activate(db_session, manifest())
    response = await client.post(
        "/api/v1/address/batch-check",
        json={"addresses": ["invalid", MISS, COMMUNITY], "chainId": 11155111},
    )
    assert response.status_code == 200, response.text
    invalid, miss, archived = response.json()["results"]
    assert invalid["error_code"] == "invalid_address"
    assert invalid["record_scope"] == "unavailable"
    assert invalid["evaluation_status"] == "invalid"
    assert invalid["risk_level"] == "UNKNOWN" and not invalid["known_address"]
    assert invalid["screening"]["action"] == "review"
    assert not invalid["screening"]["transaction_authorized"]
    assert miss["record_scope"] == "live"
    assert miss["screening"]["list_status"] == "no_match"
    assert archived["record_scope"] == "historical_only"
    assert miss["evaluation_status"] == archived["evaluation_status"] == "completed"
    assert len(rpc["blocks"]) == 2


async def test_versioned_risk_only_entry_and_uncovered_age_cannot_be_cleared(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    data = manifest()
    data["risk_only"] = [MISS]
    data["community"]["digest"] = checksum([MISS])
    await activate(db_session, data)
    response = await client.get(f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["record_scope"] == "historical_only"
    assert body["risk_level"] == "UNKNOWN" and body["known_address"] is True
    assert body["risk_score"] == 0 and not body["risk_factors"]
    assert body["screening"]["list_status"] == "no_match"
    assert body["screening"]["action"] == "review"
    assert body["screening"]["community_listed"] is True
    assert body["screening"]["community_scope"] == "historical_only"
    assert body["screening"]["reason_codes"] == ["scam_sniffer_historical"]
    assert not body["screening"]["triggered_rule_ids"]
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


async def test_search_uses_the_visible_score_for_page_counts_and_ordering(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    from app.models import AddressRisk

    tags = ["SCAM_SNIFFER", "scam"]
    examples: list[tuple[str, list[str]]] = [(COMMUNITY, []), (MISS, ["fraud"])]
    for addr, extra in examples:
        db_session.add(
            AddressRisk(
                address=addr,
                chain="ethereum",
                status="CONFIRMED",
                tags=[*tags, *extra],
                risk_score=75,
                risk_level="MEDIUM",
                risk_factors=[{"name": "scam_list", "weight": 1, "score": 75}],
            )
        )
    await db_session.commit()
    for params, target, expected in [
        ("min_score=70", MISS, 75),
        ("record_scope=historical_only&risk_level=UNKNOWN&max_score=0", COMMUNITY, 0),
    ]:
        response = await client.get(f"/api/v1/address/search?page_size=1&{params}")
        assert response.status_code == 200, response.text
        page = response.json()
        assert page["total"] == page["pages"] == 1
        assert page["items"][0]["address"] == target
        assert page["items"][0]["risk_score"] == expected
        assert page["items"][0]["tags"] == (["fraud"] if expected else [])
        assert page["items"][0]["record_scope"] == ("live" if expected else "historical_only")


async def test_independent_scam_tag_survives_archive_membership_and_rescoring(
    client: httpx.AsyncClient, db_session: AsyncSession, rpc: dict[str, Any]
) -> None:
    from app.models import AddressRisk

    await activate(db_session, manifest())
    db_session.add(
        AddressRisk(
            address=COMMUNITY,
            chain="sepolia",
            tags=["scam"],
            risk_score=75,
            risk_level="MEDIUM",
            risk_factors=[{"name": "scam_list", "weight": 1, "score": 75}],
        )
    )
    await db_session.commit()
    detail = await client.get(f"/api/v1/address/{COMMUNITY}/risk?chain=sepolia")
    assert detail.status_code == 200, detail.text
    assert detail.json()["screening"]["community_listed"] is True
    search = await client.get(f"/api/v1/address/search?query={COMMUNITY}&min_score=75")
    assert search.status_code == 200, search.text
    (item,) = search.json()["items"]
    for row in (detail.json(), item):
        assert row["record_scope"] == "live"
        assert row["tags"] == ["scam"] and row["risk_score"] == 75
        assert [factor["name"] for factor in row["risk_factors"]] == ["scam_list"]
    assert rpc["blocks"]


async def test_verified_archive_withdrawal_overrides_leftover_tags_but_preserves_fraud(
    client: httpx.AsyncClient, db_session: AsyncSession, rpc: dict[str, Any]
) -> None:
    from sqlalchemy import update

    from app.models import AddressRisk

    data = manifest()
    await activate(db_session, data)
    tags = ["SCAM_SNIFFER", "scam"]
    db_session.add_all(
        [
            AddressRisk(address=COMMUNITY, chain="sepolia", tags=tags),
            AddressRisk(address=MISS, chain="sepolia", tags=[*tags, "fraud"]),
        ]
    )
    await db_session.commit()

    async def screen() -> list[dict[str, Any]]:
        result = await client.post(
            "/api/v1/address/batch-check",
            json={"addresses": [COMMUNITY, MISS], "chainId": 11155111},
        )
        assert result.status_code == 200, result.text
        return list(result.json()["results"])

    before, other = await screen()
    assert before["record_scope"] == "historical_only"
    assert other["record_scope"] == "live"
    assert before["risk_score"] == 0 and before["screening"]["action"] == "review"
    assert before["screening"]["reason_codes"] == ["scam_sniffer_historical"]
    assert other["risk_score"] == 75 and other["screening"]["community_listed"] is False

    data["risk_only"] = [MISS]
    data["community"].update(scope="historical_only", digest=checksum([MISS]))
    await db_session.execute(update(DailySyncRelease).values(version=checksum(data), manifest=data))
    await db_session.commit()
    removed, added = await screen()
    assert removed["screening"]["community_listed"] is False
    assert removed["screening"]["action"] == "allow" and not removed["screening"]["reason_codes"]
    assert removed["risk_score"] == 0 and not removed["known_address"]
    detail = await client.get(f"/api/v1/address/{COMMUNITY}/risk?chain=sepolia")
    assert detail.status_code == 200, detail.text
    assert detail.json()["tags"] == [] and not detail.json()["known_address"]
    assert added["screening"]["community_listed"] is True
    assert added["screening"]["action"] == "review"
    assert "scam_sniffer_historical" in added["screening"]["reason_codes"]
    assert added["risk_score"] == 75 and len(added["risk_factors"]) == 1
    assert rpc["blocks"]


async def test_community_source_failure_preserves_official_evidence_and_legacy_signals(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    from sqlalchemy import update

    from app.models import AddressRisk

    data = manifest()
    await activate(db_session, data)
    db_session.add(AddressRisk(address=COMMUNITY, chain="sepolia", tags=["SCAM_SNIFFER"]))
    await db_session.commit()
    stale = (datetime.now(UTC) - timedelta(hours=27)).isoformat()
    for change in [
        None,
        {"count": 0, "digest": checksum([])},
        {"healthy": False},
        {"count": 3},
        {"digest": "0" * 64},
        {"observed_at": stale},
        {"observed_at": "not-a-time"},
    ]:
        broken = dict(data)
        broken["risk_only"] = [REVIEW]
        if change is None:
            broken.pop("community")
        else:
            if change.get("count") == 0:
                broken["risk_only"] = []
            broken["community"] = {
                **data["community"],
                "digest": checksum(broken["risk_only"]),
                **change,
            }
        await db_session.execute(
            update(DailySyncRelease).values(version=checksum(broken), manifest=broken)
        )
        await db_session.commit()
        response = await client.post(
            "/api/v1/address/batch-check",
            json={"addresses": [MISS, COMMUNITY, HIT], "chainId": 11155111},
        )
        assert response.status_code == 200, response.text
        rows = response.json()["results"]
        decisions = [row["screening"] for row in rows]
        assert all(d["community_listed"] is None for d in decisions)
        assert all(
            d["degraded"] and "community_unavailable" in d["reason_codes"] for d in decisions
        )
        assert [d["list_status"] for d in decisions] == ["no_match", "no_match", "match"]
        assert [d["action"] for d in decisions] == ["review", "review", "block"]
        assert rows[1]["risk_score"] == 0 and rows[1]["known_address"] is True
        assert not rows[1]["risk_factors"] and not decisions[1]["triggered_rule_ids"]
        assert "scam_sniffer_historical" in decisions[1]["reason_codes"]
        assert rows[2]["risk_score"] == 100 and decisions[2]["sources"] == ["hmt", "ofac"]
    assert rpc["blocks"]


@pytest.mark.parametrize("batch", [False, True])
async def test_release_switch_during_rpc_cannot_overwrite_the_new_projection(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
    batch: bool,
) -> None:
    from sqlalchemy import func, select, update
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.models import AddressRisk

    data = manifest()
    await activate(db_session, data)
    rpc["entered"], rpc["resume"] = asyncio.Event(), asyncio.Event()
    check = asyncio.create_task(
        client.post(
            "/api/v1/address/batch-check",
            json={
                "addresses": [MISS],
                "chainId": 11155111,
                "asset": "native",
                "operation": "transfer",
            },
        )
        if batch
        else client.get(f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true")
    )
    try:
        await asyncio.wait_for(rpc["entered"].wait(), timeout=3)
        # An independent publisher must not wait behind the network call.
        async with AsyncSession(db_session.bind) as publisher, publisher.begin():
            assert (
                await publisher.scalar(
                    select(
                        func.pg_try_advisory_xact_lock(
                            func.hashtext("fidesorigin.daily.release"), func.hashtext("sepolia")
                        )
                    )
                )
                is True
            )
            await publisher.execute(update(DailySyncRelease).values(status="superseded"))
            changed = manifest()
            changed["members"][MISS] = changed["members"][HIT]
            for name in ("ofac", "hmt"):
                changed["sources"][name].update(count=2, digest=checksum([HIT, MISS]))
            publisher.add(
                DailySyncRelease(
                    chain="sepolia",
                    status="active",
                    version=checksum(changed),
                    manifest=changed,
                    activated_at=datetime.now(UTC),
                    block_number=189,
                    block_hash="0x" + "57" * 32,
                )
            )
            publisher.add(
                AddressRisk(
                    address=MISS,
                    chain="sepolia",
                    risk_score=100,
                    risk_level="CRITICAL",
                    tags=["OFAC_SDN_ADVANCED"],
                )
            )
    finally:
        rpc["resume"].set()
    response = await asyncio.wait_for(check, timeout=5)
    await db_session.commit()
    async with AsyncSession(db_session.bind) as observer:
        row = await observer.scalar(select(AddressRisk).where(AddressRisk.address == MISS))
        assert row and row.risk_score == 100 and row.risk_level == "CRITICAL"
        assert row.tags == ["OFAC_SDN_ADVANCED"]
    if batch:
        assert response.status_code == 200, response.text
        failed = response.json()["results"][0]
        assert failed["error_code"] == "evaluation_failed"
        assert failed["record_scope"] == failed["evaluation_status"] == "unavailable"
        assert "release_changed" in failed["screening"]["reason_codes"]
        assert failed["screening"]["list_status"] == "unknown"
        assert failed["screening"]["action"] == "review"
    else:
        assert response.status_code == 409, response.text


async def test_projection_guard_excludes_publication_only_until_commit(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    from sqlalchemy import func, select
    from sqlalchemy.ext.asyncio import AsyncSession

    await activate(db_session, manifest())
    url = f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true"
    # The test client's session stays open until the explicit commit below.
    response = await client.get(url)
    assert response.status_code == 200 and response.json()["screening"]["action"] == "allow"
    async with AsyncSession(db_session.bind) as publisher, publisher.begin():
        exclusive = select(
            func.pg_try_advisory_xact_lock(
                func.hashtext("fidesorigin.daily.release"), func.hashtext("sepolia")
            )
        )
        assert await publisher.scalar(exclusive) is False
        await db_session.commit()
        assert await publisher.scalar(exclusive) is True
        assert (await asyncio.wait_for(client.get(url), timeout=3)).status_code == 409
    assert (await client.get(url)).status_code == 200
    assert len(rpc["blocks"]) == 3


@pytest.mark.parametrize("batch", [False, True])
async def test_rule_activation_during_rpc_applies_before_a_clean_result(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
    batch: bool,
) -> None:
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.repositories.rule_repository import RuleRepository

    await activate(db_session, manifest())
    rpc["entered"], rpc["resume"] = asyncio.Event(), asyncio.Event()
    check = asyncio.create_task(
        client.post(
            "/api/v1/address/batch-check",
            json={
                "addresses": [MISS],
                "chainId": 11155111,
            },
        )
        if batch
        else client.get(f"/api/v1/address/{MISS}/risk?chain=sepolia&force_refresh=true")
    )
    try:
        await asyncio.wait_for(rpc["entered"].wait(), timeout=3)
        async with AsyncSession(db_session.bind) as operator, operator.begin():
            new_rule = await asyncio.wait_for(
                RuleRepository(operator).create(
                    name="emergency",
                    rule_type="MANUAL",
                    condition={"always_apply": True},
                    risk_score_impact=100,
                ),
                timeout=2,
            )
            rule_id = new_rule.id
    finally:
        rpc["resume"].set()
    response = await asyncio.wait_for(check, timeout=5)
    assert response.status_code == 200, response.text
    body = response.json()["results"][0] if batch else response.json()
    assert body["screening"]["action"] == "block"
    assert body["screening"]["triggered_rule_ids"] == [rule_id]
    assert body["risk_score"] == 100


async def activate_legacy_ofac(db: AsyncSession, data: dict[str, Any] | None = None) -> int:
    from sqlalchemy import select

    db.add_all(
        [
            RiskRule(
                name="sanctioned_list",
                condition={"source": "OFAC SDN"},
                risk_score_impact=100,
                priority=1,
            ),
            RiskRule(name="scam_list", risk_score_impact=75, priority=2),
        ]
    )
    if data is not None:
        db.add(
            DailySyncRelease(
                chain="sepolia",
                status="active",
                version=checksum(data),
                manifest=data,
                activated_at=datetime.now(UTC),
                block_number=188,
                block_hash=BLOCK,
            )
        )
    await db.commit()
    rule_id = await db.scalar(select(RiskRule.id).where(RiskRule.name == "sanctioned_list"))
    assert rule_id is not None
    return rule_id


def assert_signal(row: dict[str, Any], factor: str, reason: str) -> None:
    result = row["screening"]
    assert result["action"] == "block" and result["transaction_authorized"] is False
    assert result["triggered_rule_ids"] == [] and reason in result["reason_codes"]
    assert "unexecutable_rule" not in result["reason_codes"]
    assert result["known_address"] and row["risk_score"] == 100
    assert [entry["name"] for entry in row["risk_factors"]] == [factor]
    assert "OFAC" not in row["risk_factors"][0]["description"]
    assert result["decision_digest"] == checksum(
        {k: v for k, v in result.items() if k != "decision_digest"}
    )


async def test_legacy_ofac_bootstrap_registry_and_database_keep_their_scores(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    from app.models import AddressRisk

    await activate_legacy_ofac(db_session)

    async def read(address: str) -> dict[str, Any]:
        response = await client.get(
            f"/api/v1/address/{address}/risk?chain=sepolia&force_refresh=true"
        )
        assert response.status_code == 200, response.text
        return dict(response.json())

    registry_hit = await read(HIT)
    assert registry_hit["screening"]["list_status"] == "unknown"
    assert "no_confirmed_version" in registry_hit["screening"]["reason_codes"]
    assert_signal(registry_hit, "registry_risk_signal", "registry_risk_signal")
    miss = (await read(MISS))["screening"]
    assert miss["reason_codes"] == ["no_confirmed_version"] and miss["action"] == "review"
    assert miss["list_status"] == "unknown" and not miss["sources"]
    db_session.add(AddressRisk(address=REVIEW, chain="sepolia", tags=["sanctioned"]))
    await db_session.commit()
    rpc["available"] = False
    fallback = await read(REVIEW)
    assert_signal(fallback, "database_risk_signal", "database_tag_fallback")
    assert "high_risk_score" in fallback["screening"]["reason_codes"]
    assert fallback["screening"]["list_status"] == "unknown"


@pytest.mark.parametrize(
    ("factor", "reason"),
    [
        ("registry_risk_signal", "registry_risk_signal"),
        ("database_risk_signal", "database_tag_fallback"),
    ],
)
async def test_reserved_signal_cannot_trigger_a_same_named_stored_rule(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
    factor: str,
    reason: str,
) -> None:
    from app.models import AddressRisk

    await activate_legacy_ofac(db_session)
    if factor == "database_risk_signal":
        rpc["available"] = False
        db_session.add(AddressRisk(address=HIT, chain="sepolia", tags=["sanctioned"]))
    custom = RiskRule(
        name=f"{factor}_internal", condition={"always_apply": True}, risk_score_impact=4, priority=4
    )
    db_session.add_all(
        [RiskRule(name=factor, condition={"always_apply": True}, risk_score_impact=7), custom]
    )
    await db_session.commit()
    response = await client.get(f"/api/v1/address/{HIT}/risk?chain=sepolia&force_refresh=true")
    assert response.status_code == 200, response.text
    row = response.json()
    assert row["record_scope"] == "live"
    result = row["screening"]
    assert result["triggered_rule_ids"] == [custom.id]
    assert [entry["name"] for entry in row["risk_factors"]] == [factor, custom.name]
    assert result["degraded"] and "unexecutable_rule" in result["reason_codes"]
    assert reason in result["reason_codes"] and result["known_address"]
    assert result["action"] == "block" and row["risk_score"] == 100
    assert result["decision_digest"] == checksum(
        {k: v for k, v in result.items() if k != "decision_digest"}
    )


@pytest.mark.usefixtures("client", "rpc")
async def test_reserved_rule_cannot_replay_a_cached_custom_score_as_evidence(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.cache_service import CacheService

    rule_id = await activate_legacy_ofac(db_session, manifest())
    name = "registry_risk_signal"
    db_session.add(RiskRule(name=name, condition={"always_apply": True}, risk_score_impact=100))
    await db_session.commit()

    async def old_score(_cache: CacheService, _key: str) -> dict[str, Any]:
        return {
            "evaluated_at": datetime.now(UTC).isoformat(),
            "score": 100,
            "level": "CRITICAL",
            "factors": [{"name": name, "weight": 1, "score": 100}],
        }

    monkeypatch.setattr(CacheService, "get_optional_json", old_score)
    engine = get_container().get_risk_engine(db_session)
    score, _, factors, miss = await engine.screen_address(MISS, "sepolia")
    assert score == 0 and not factors
    assert miss.degraded and miss.action == "review" and not miss.known_address
    assert miss.reason_codes == ["unexecutable_rule"] and not miss.triggered_rule_ids
    assert miss.policy_version is None
    score, _, factors, hit = await engine.screen_address(HIT, "sepolia")
    assert hit.degraded and hit.action == "block" and score == 100
    assert hit.triggered_rule_ids == [rule_id] and factors[0].name == "sanctioned_list"


async def test_exact_stored_source_requires_verified_ofac_membership_for_rule_attribution(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    data = manifest()
    hmt = "0x" + "dc" * 20
    data["members"][hmt] = {**data["members"][HIT], "sources": ["hmt"]}
    data["sources"]["hmt"].update(count=2, digest=checksum(sorted([HIT, hmt])))
    rpc["listed"].add(hmt)
    rule_id = await activate_legacy_ofac(db_session, data)
    batch = await client.post(
        "/api/v1/address/batch-check",
        json={
            "chainId": 11155111,
            "addresses": [HIT, hmt, MISS, COMMUNITY],
        },
    )
    assert batch.status_code == 200, batch.text
    verified, other, clean, community = batch.json()["results"]
    assert verified["screening"]["triggered_rule_ids"] == [rule_id]
    assert verified["screening"]["sources"] == ["hmt", "ofac"]
    assert verified["risk_factors"][0]["name"] == "sanctioned_list"
    assert verified["screening"]["reason_codes"] == []
    assert_signal(other, "registry_risk_signal", "registry_risk_signal")
    assert other["screening"]["sources"] == ["hmt"] and other["screening"]["list_status"] == "match"
    assert (
        clean["screening"]["action"] == "allow" and clean["screening"]["list_status"] == "no_match"
    )
    assert community["risk_score"] == 0 and community["screening"]["action"] == "review"
    assert not community["risk_factors"]
    assert community["screening"]["reason_codes"] == ["scam_sniffer_historical"]
    protected = await client.get(
        f"/api/v1/address/{MISS}/risk?chain=sepolia&asset=native&operation=transfer"
    )
    assert protected.json()["screening"]["action"] == "review"


async def test_legacy_ofac_requires_fresh_official_evidence_but_is_independent_of_community(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    from sqlalchemy import update

    data = manifest()
    rule_id = await activate_legacy_ofac(db_session, data)
    changes: list[tuple[dict[str, Any], str]] = [
        ({"complete": False, "pending_removals": [MISS]}, "incomplete_release"),
        (
            {"expires_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat()},
            "evidence_outside_window",
        ),
        (
            {"sources": {**data["sources"], "ofac": {**data["sources"]["ofac"], "healthy": False}}},
            "source_unavailable",
        ),
        ({"members": {HIT: {**data["members"][HIT], "review": True}}}, "source_review_required"),
        ({"community": {**data["community"], "healthy": False}}, "community_unavailable"),
    ]
    for patch, reason in changes:
        changed = {**data, **patch}
        await db_session.execute(
            update(DailySyncRelease).values(version=checksum(changed), manifest=changed)
        )
        await db_session.commit()
        response = await client.get(f"/api/v1/address/{HIT}/risk?chain=sepolia&force_refresh=true")
        assert response.status_code == 200, response.text
        result = response.json()
        assert reason in result["screening"]["reason_codes"]
        if reason == "community_unavailable":
            assert result["screening"]["triggered_rule_ids"] == [rule_id]
            assert result["risk_factors"][0]["name"] == "sanctioned_list"
        else:
            assert_signal(result, "registry_risk_signal", "registry_risk_signal")
    assert len(rpc["blocks"]) == 5


def observation_command() -> ReviewCommand:
    now = datetime.now(UTC)
    return ReviewCommand.model_validate(
        {
            "request_id": str(uuid4()),
            "action": "observe",
            "chain": "sepolia",
            "asset": ASSET,
            "address": MISS,
            "purpose": "fund_a",
            "observation": {
                "finalized": True,
                "block_number": 200,
                "block_hash": BLOCK,
                "balance": "0",
                "credential_version": "c" * 64,
                "credential_status": "valid",
                "credential_checked_at": now,
                "credential_valid_until": now + timedelta(minutes=30),
                "review_due_at": now + timedelta(hours=4),
            },
        }
    )


async def test_monitor_consumes_confirmed_outbox_per_tenant_and_detects_new_balance(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    assert client.is_closed is False
    data = manifest()
    await activate(db_session, data)
    command = observation_command()
    engine = get_container().get_risk_engine(db_session)
    reviews = MonitorReviews(engine, tenant_id=11, operator="reviewer")
    with pytest.raises(ConflictException, match="outbox"):
        await reviews.record(command)
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(data)))
    await db_session.commit()
    first = await reviews.record(command)
    assert first.status == "pending_review" and first.triggers == ["new_holder"]
    assert first.data_version == checksum(data)
    assert first.transaction_authorized is False
    assert (await reviews.record(command)).event_id == first.event_id
    other = MonitorReviews(engine, tenant_id=12, operator="reviewer")
    assert not await other.history(command)
    assert not await reviews.history(command.model_copy(update={"purpose": "fund_b"}))
    assert not await reviews.history(command.model_copy(update={"asset": "native"}))
    assert not await reviews.history(command.model_copy(update={"chain": "ethereum"}))
    assert command.observation is not None
    increased = command.model_copy(
        update={
            "request_id": uuid4(),
            "observation": command.observation.model_copy(
                update={
                    "balance": "500",
                    "block_number": 201,
                    "block_hash": "0x" + "91" * 32,
                }
            ),
        }
    )
    second = await reviews.record(increased)
    assert second.triggers == ["balance_changed"]
    assert second.event_id != first.event_id and second.case_id == first.case_id
    assert second.previous_digest == first.digest
    assert second.risk_level == first.risk_level
    assert len(await reviews.history(command)) == 2
    assert len(rpc["blocks"]) == 2
    assert MISS not in second.model_dump_json() and "reviewer" not in second.model_dump_json()
    assert await engine.address_repo.get_by_address(MISS, "sepolia") is None


def transition(command: ReviewCommand, action: str, previous_id: object) -> ReviewCommand:
    return ReviewCommand.model_validate(
        {
            **command.model_dump(exclude={"observation"}),
            "request_id": uuid4(),
            "action": action,
            "expected_event_id": previous_id,
            "evidence_digest": "a" * 64,
        }
    )


@pytest.mark.usefixtures("client")
async def test_review_cannot_advance_if_credential_expires_during_registry_read(
    db_session: AsyncSession,
    rpc: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import Mock

    from app.services import monitor_reviews

    data = manifest()
    await activate(db_session, data)
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(data)))
    await db_session.commit()
    service = MonitorReviews(
        get_container().get_risk_engine(db_session), tenant_id=31, operator="reviewer"
    )
    command = observation_command()
    first = await service.record(command)
    await db_session.commit()
    rpc.update(entered=asyncio.Event(), resume=asyncio.Event())
    review = asyncio.create_task(service.record(transition(command, "review", first.event_id)))
    await asyncio.wait_for(rpc["entered"].wait(), 2)
    clock = Mock(wraps=datetime)
    clock.now.return_value = first.credential_valid_until
    monkeypatch.setattr(monitor_reviews, "datetime", clock)
    rpc["resume"].set()
    with pytest.raises(ConflictException):
        await review
    assert [item.event_id for item in await service.history(command)] == [first.event_id]


async def test_review_appeal_and_correction_require_fresh_current_evidence(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    assert client.is_closed is False and rpc["available"]
    data = manifest()
    await activate(db_session, data)
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(data)))
    await db_session.commit()
    service = MonitorReviews(
        get_container().get_risk_engine(db_session), tenant_id=24, operator="admin"
    )
    cmd = observation_command()
    first = await service.record(cmd)
    reviewed = await service.record(transition(cmd, "review", first.event_id))
    assert reviewed.status == "reviewed"
    with pytest.raises(ConflictException, match="latest"):
        await service.record(transition(cmd, "close", first.event_id))
    appeal = await service.record(transition(cmd, "appeal", reviewed.event_id))
    assert appeal.status == "appealed"
    correction = await service.record(transition(cmd, "request_correction", appeal.event_id))
    assert correction.status == "correction_pending"
    with pytest.raises(ConflictException, match="updated evidence"):
        await service.record(transition(cmd, "confirm_correction", correction.event_id))
    assert cmd.observation
    revoked = cmd.model_copy(
        update={
            "request_id": uuid4(),
            "observation": cmd.observation.model_copy(
                update={
                    "credential_status": "revoked",
                    "credential_version": "e" * 64,
                    "credential_checked_at": datetime.now(UTC),
                }
            ),
        }
    )
    latest = await service.record(revoked)
    assert latest.status == "correction_pending" and "credential_changed" in latest.triggers
    with pytest.raises(ConflictException, match="review"):
        await service.record(transition(cmd, "confirm_correction", latest.event_id))
    corrected_evidence = await service.record(
        cmd.model_copy(
            update={
                "request_id": uuid4(),
                "observation": cmd.observation.model_copy(
                    update={
                        "credential_version": "f" * 64,
                        "credential_checked_at": datetime.now(UTC),
                    }
                ),
            }
        )
    )
    confirmed = await service.record(
        transition(cmd, "confirm_correction", corrected_evidence.event_id)
    )
    assert confirmed.status == "corrected"
    with pytest.raises(ConflictException):
        await service.record(transition(cmd, "close", confirmed.event_id))
    notice = await service.record(transition(cmd, "acknowledge_notice", confirmed.event_id))
    assert notice.status == "notified"
    closed = await service.record(transition(cmd, "close", notice.event_id))
    assert closed.status == "closed" and closed.transaction_authorized is False


async def test_operator_command_requires_both_a_live_tenant_key_and_an_admin(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    from app.core.exceptions import AuthenticationException
    from app.core.security import create_access_token
    from app.monitor_reviews import execute_review
    from tests.test_api import create_test_api_key

    assert client.is_closed is False and rpc["available"]
    data = manifest()
    await activate(db_session, data)
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(data)))
    await db_session.commit()
    tenant_key = "private-local-synthetic-tenant-key"
    key = await create_test_api_key(db_session, key=tenant_key)
    admin = create_access_token("reviewAdmin", role="admin")
    viewer = create_access_token("viewer", role="viewer")
    command = observation_command()
    with pytest.raises(AuthenticationException):
        await execute_review(command, db_session, tenant_key=tenant_key, operator_token=viewer)
    row = await execute_review(command, db_session, tenant_key=tenant_key, operator_token=admin)
    assert row["receipt"]["status"] == "pending_review"
    assert row["overdue"] is False
    assert all(secret not in json.dumps(row) for secret in (tenant_key, MISS, admin, "reviewAdmin"))
    key.is_active = False
    await db_session.commit()
    with pytest.raises(AuthenticationException):
        await execute_review(command, db_session, tenant_key=tenant_key, operator_token=admin)


async def test_monitor_rechecks_policy_release_and_credential_even_at_the_same_score(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    rpc: dict[str, Any],
) -> None:
    from sqlalchemy import update

    assert not client.is_closed and rpc["available"]
    data = manifest()
    await activate(db_session, data)
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(data)))
    await db_session.commit()
    service = MonitorReviews(
        get_container().get_risk_engine(db_session), tenant_id=4, operator="reviewer"
    )
    command = observation_command()
    first = await service.record(command)
    db_session.add(
        RiskRule(
            name="reported_address", condition={"min_reports": 1}, risk_score_impact=10, priority=3
        )
    )
    await db_session.commit()
    with pytest.raises(ConflictException, match="changed"):
        await service.record(transition(command, "review", first.event_id))
    policy = await service.record(command.model_copy(update={"request_id": uuid4()}))
    assert policy.triggers == ["policy_changed"] and policy.risk_level == first.risk_level

    next_data = manifest()
    next_release = DailySyncRelease(
        chain="sepolia",
        version=checksum(next_data),
        status="prepared",
        manifest=next_data,
    )
    db_session.add(next_release)
    await db_session.commit()
    with pytest.raises(ConflictException, match="changed"):
        await service.record(transition(command, "review", policy.event_id))
    await db_session.execute(
        update(DailySyncRelease)
        .where(DailySyncRelease.version == checksum(data))
        .values(status="superseded")
    )
    next_release.status = "active"
    next_release.activated_at = datetime.now(UTC)
    next_release.block_hash = "0x" + "65" * 32
    next_release.block_number = 190
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(next_data)))
    await db_session.commit()
    release = await service.record(command.model_copy(update={"request_id": uuid4()}))
    assert release.triggers == ["release_changed"] and release.risk_level == first.risk_level
    assert release.data_version == checksum(next_data)
    assert command.observation is not None
    # The observer cannot extend a credential's expiry without a fresh status check.
    stale = command.model_copy(
        update={
            "request_id": uuid4(),
            "observation": command.observation.model_copy(
                update={
                    "credential_valid_until": datetime.now(UTC) + timedelta(days=14),
                }
            ),
        }
    )
    with pytest.raises(ConflictException, match="conflicts"):
        await service.record(stale)


async def test_operator_cli_commits_only_receipts_and_redacts_invalid_input(
    db_session: AsyncSession,
) -> None:
    from app.core.security import create_access_token
    from tests.test_api import create_test_api_key

    data = manifest()
    await activate(db_session, data)
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(data)))
    await db_session.commit()
    tenant = "private-cli-synthetic-tenant-key"
    await create_test_api_key(db_session, key=tenant)
    token = create_access_token("caseAdmin", role="admin")
    command = observation_command()

    async def run(payload: str, expected_code: int) -> dict[str, Any]:
        from pathlib import Path

        proc = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "app.monitor_reviews",
            cwd=Path(__file__).resolve().parents[1],
            env={
                **os.environ,
                "TESTING": "true",
                "DATABASE_URL": os.environ["TEST_DATABASE_URL"],
                "CHAIN_READ_FALLBACK_ENABLED": "false",
                "FIDES_MONITOR_ADMIN_TOKEN": token,
                "FIDES_MONITOR_API_KEY": tenant,
                "REDIS_URL": "redis://127.0.0.1:1",
            },
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        out, err = await asyncio.wait_for(proc.communicate(payload.encode("utf-8")), timeout=30)
        assert all(
            secret.encode() not in out + err for secret in [token, tenant, MISS, "caseAdmin"]
        )
        assert proc.returncode == expected_code, (out[:100], err[:100])
        result = json.loads(out if not expected_code else err)
        assert isinstance(result, dict)
        return result

    recorded = await run(command.model_dump_json(), 0)
    assert recorded["receipt"]["status"] == "pending_review"
    history = command.model_copy(
        update={"action": "history", "observation": None, "request_id": uuid4()}
    )
    assert (await run(history.model_dump_json(), 0))["history"] == [recorded["receipt"]]
    assert (await run('{"unexpected":"' + tenant + '"}', 1))["error"] == "invalid_command"
