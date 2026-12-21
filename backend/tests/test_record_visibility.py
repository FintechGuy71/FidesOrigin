"""Search and audit use the same cross-chain visibility fixtures."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import update

from app.models import AddressReport, AddressRisk, DailySyncRelease, RiskEvent
from tests.test_versioned_screening import (
    COMMUNITY,
    HIT,
    MISS,
    REVIEW,
    activate,
    checksum,
    manifest,
)

if TYPE_CHECKING:
    import httpx
    from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = pytest.mark.noauth

CASES = Path(__file__).resolve().parents[2] / "data-sync/test/fixtures/risk-visibility.json"


async def seed_cases(db: AsyncSession) -> dict[str, dict[str, Any]]:
    cases = {
        f"0x{index:040x}": case
        for index, case in enumerate(json.loads(CASES.read_text(encoding="utf-8")), 1)
    }
    data = manifest()
    data["risk_only"] = []
    excluded: list[str] = []
    for address, case in cases.items():
        membership = case.get("membership")
        if membership == "member":
            data["members"][address] = data["members"][HIT]
        elif membership == "review":
            data["review_candidates"].append(address)
        elif membership == "pending":
            data["pending_removals"].append(address)
        elif membership == "archive":
            data["risk_only"].append(address)
        elif membership == "excluded":
            excluded.append(address)
        else:
            assert membership is None
        chain = case.get("chain", "sepolia")
        db.add(
            AddressRisk(
                chain=chain,
                address=address,
                risk_score=case.get("score", 0),
                risk_level=case.get("level", "UNKNOWN"),
                status=case.get("status", "PENDING"),
                risk_factors=case.get("factors", []),
                tags=case.get("tags", []),
                report_count=case.get("report_count", 0),
                first_seen_at=datetime.now(UTC) if case.get("first_seen") else None,
            )
        )
        if case.get("has_report"):
            db.add(
                AddressReport(
                    address=address, chain=case.get("report_chain", chain), report_type="scam"
                )
            )
        if case.get("has_event"):
            details = {"chain": case["event_chain"]} if case.get("event_chain") else {}
            db.add(RiskEvent(event_type="review", address=address, details=details))
    for source, entry in data["sources"].items():
        addresses = data["review_candidates"] if source == "openSanctions" else data["members"]
        entry.update(count=len(addresses), digest=checksum(sorted(addresses)))
    assert REVIEW in data["review_candidates"]
    accounts = sorted(data["risk_only"] + excluded)
    data["community"].update(
        excluded=excluded,
        count=len(data["risk_only"]),
        digest=checksum(sorted(data["risk_only"])),
        archive={
            "address_count": len(accounts),
            "sha256": hashlib.sha256("\n".join(accounts).encode()).hexdigest(),
        },
    )
    await activate(db, data)
    # INSERT substitutes model defaults for None. Test real NULL columns too.
    for address, case in cases.items():
        for key, column in (("score", "risk_score"), ("level", "risk_level"), ("status", "status")):
            if key in case and case[key] is None:
                await db.execute(
                    update(AddressRisk).where(AddressRisk.address == address).values({column: None})
                )
    await db.commit()
    return cases


async def test_search_filters_before_counting_and_paging(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    cases = await seed_cases(db_session)
    url = "/api/v1/address/search"
    for scope in ("live", "historical_only"):
        params = {} if scope == "live" else {"record_scope": scope}
        wanted = {
            address: case for address, case in cases.items() if case["expected"]["scope"] == scope
        }
        found = []
        pages = (len(wanted) + 3) // 4
        for number in range(1, pages + 2):
            response = await client.get(url, params={**params, "page": number, "page_size": 4})
            assert response.status_code == 200, response.text
            data = response.json()
            assert data["total"] == len(wanted)
            assert data["pages"] == pages
            if number > pages:
                assert data["items"] == []
            found.extend(data["items"])
        assert len(found) == len(wanted)
        assert {item["address"] for item in found} == set(wanted)
        for item in found:
            case = wanted[item["address"]]
            assert item["record_scope"] == scope, case["id"]
            assert item["risk_score"] == case["expected"].get("score", case.get("score", 0)), case[
                "id"
            ]
            if scope == "historical_only" or case["expected"].get("score") == 0:
                assert item["risk_factors"] == [] and item["tags"] == [], case["id"]
                assert item["risk_level"] == "UNKNOWN", case["id"]
            if case["id"].startswith("archive-independent-"):
                expected_tags = (
                    ["phishing"] if "phishing" in case.get("tags", []) else case.get("tags", [])
                )
                assert item["tags"] == expected_tags, case["id"]
                assert [f["name"] for f in item["risk_factors"]] == [
                    f["name"] for f in case.get("factors", [])
                ], case["id"]

    history = await client.get(url, params={"record_scope": "historical_only", "min_score": 1})
    assert history.json()["total"] == 0
    invalid = await client.get(url, params={"record_scope": "typo"})
    assert invalid.status_code == 422


@pytest.mark.parametrize("retired", [False, True])
async def test_empty_legacy_row_is_absent_from_detail_without_rewriting_storage(
    client: httpx.AsyncClient, db_session: AsyncSession, retired: bool
) -> None:
    address = "0x" + "91" * 20
    status = "CONFIRMED" if retired else "PENDING"
    factors = [{"name": "sanctioned_list", "weight": 1, "score": 100}] if retired else []
    prior = AddressRisk(
        address=address, chain="ethereum", status=status, risk_level="LOW", risk_factors=factors
    )
    db_session.add(prior)
    await db_session.commit()
    before = prior.last_updated_at
    result = await client.get(f"/api/v1/address/{address}/risk?chain=ethereum")
    assert result.status_code == 200, result.text
    detail = result.json()
    assert detail["status"] == "NOT_STORED"
    assert detail["risk_level"] == "UNKNOWN"
    assert detail["known_address"] is False
    assert detail["report_count"] == 0
    await db_session.refresh(prior)
    assert prior.risk_level == "LOW" and prior.last_updated_at == before
    assert prior.risk_factors == factors
    # A later independent report must make this record accessible again.
    db_session.add(AddressReport(address=address, chain="ethereum", report_type="fraud"))
    await db_session.commit()
    result = await client.get(f"/api/v1/address/{address}/risk?chain=ethereum&force_refresh=true")
    assert result.json()["status"] == status
    assert result.json()["risk_score"] == 0
    assert result.json()["id"] == str(prior.id)
    await db_session.refresh(prior)
    assert prior.risk_factors == factors and prior.last_updated_at == before


@pytest.mark.parametrize("with_report", [False, True])
async def test_empty_lookup_preserves_independent_zero_score_evidence(
    client: httpx.AsyncClient, db_session: AsyncSession, with_report: bool
) -> None:
    address = "0x" + "92" * 20
    factors = [{"name": "sanctioned_list", "weight": 1, "score": 100}]
    if with_report:
        db_session.add(AddressReport(address=address, chain="ethereum", report_type="fraud"))
    else:
        factors.append({"name": "reported_address", "weight": 1, "score": 0})
    prior = AddressRisk(
        address=address, chain="ethereum", status="CONFIRMED", risk_level="LOW", risk_factors=factors
    )
    db_session.add(prior)
    await db_session.commit()
    before = prior.last_updated_at
    url = "/api/v1/address/search"
    found = await client.get(url, params={"query": address})
    assert found.json()["total"] == 1
    lookup = await client.get(f"/api/v1/address/{address}/risk?chain=ethereum&force_refresh=true")
    assert lookup.status_code == 200, lookup.text
    assert lookup.json()["risk_score"] == 0
    assert lookup.json()["risk_factors"] == []
    await db_session.refresh(prior)
    assert prior.risk_factors == factors and prior.last_updated_at == before
    assert prior.risk_level == "LOW" and prior.risk_score == 0
    result = await client.get(url, params={"query": address})
    assert result.status_code == 200, result.text
    assert any(row["id"] == str(prior.id) for row in result.json()["items"])


async def test_archive_stays_historical_without_scoring_rules_or_current_sources(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    address = "0x" + "92" * 20
    db_session.add(
        AddressRisk(
            address=address,
            chain="ethereum",
            risk_score=75,
            risk_level="MEDIUM",
            tags=["SCAM_SNIFFER", "scam"],
            first_seen_at=datetime.now(UTC),
        )
    )
    await db_session.commit()
    result = await client.get(f"/api/v1/address/{address}/risk?chain=ethereum")
    assert result.status_code == 200, result.text
    detail = result.json()
    assert detail["record_scope"] == "historical_only"
    assert detail["risk_level"] == "UNKNOWN" and detail["risk_score"] == 0
    assert "scam_sniffer_historical" in detail["screening"]["reason_codes"]
    assert detail["screening"]["action"] == "review"
    search = await client.get(f"/api/v1/address/search?query={address}")
    assert search.json()["total"] == 0
    history = await client.get(
        f"/api/v1/address/search?query={address}&record_scope=historical_only"
    )
    assert history.json()["total"] == 1


async def test_history_tracks_verified_release_without_mixing_same_address_on_other_chain(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    data = manifest()
    await activate(db_session, data)
    db_session.add_all(
        [
            AddressRisk(address=COMMUNITY, chain="sepolia", status="CONFIRMED"),
            AddressRisk(
                address=COMMUNITY,
                chain="ethereum",
                tags=["fraud"],
                risk_score=75,
                risk_level="MEDIUM",
            ),
            AddressRisk(address=MISS, chain="sepolia", status="CONFIRMED"),
        ]
    )
    await db_session.commit()

    async def visible(scope: str) -> list[tuple[str, str, float]]:
        response = await client.get("/api/v1/address/search", params={"record_scope": scope})
        assert response.status_code == 200, response.text
        return [
            (row["chain"], row["address"], row["risk_score"]) for row in response.json()["items"]
        ]

    assert await visible("live") == [("ethereum", COMMUNITY, 75)]
    assert await visible("historical_only") == [("sepolia", COMMUNITY, 0)]

    data["risk_only"] = [MISS]
    data["community"]["digest"] = checksum([MISS])
    # A changed manifest under the old release version cannot establish membership.
    await db_session.execute(update(DailySyncRelease).values(manifest=data))
    await db_session.commit()
    assert await visible("historical_only") == []
    assert await visible("live") == [("ethereum", COMMUNITY, 75)]

    await db_session.execute(update(DailySyncRelease).values(version=checksum(data)))
    await db_session.commit()
    assert await visible("historical_only") == [("sepolia", MISS, 0)]
    assert await visible("live") == [("ethereum", COMMUNITY, 75)]


@pytest.fixture
def conflicting_records() -> list[AddressRisk]:
    return [
        AddressRisk(
            address="0x" + "ab" * 20,
            chain="ethereum",
            tags=["fraud"],
            risk_score=75,
            risk_level="MEDIUM",
            status="CONFIRMED",
        ),
        AddressRisk(
            address="0x" + "AB" * 20,
            chain="ethereum",
            tags=["sanctioned"],
            risk_score=100,
            risk_level="CRITICAL",
            status="CONFIRMED",
        ),
    ]


async def test_case_conflict_stops_screening_before_writes_and_keeps_other_batch_items(
    client: httpx.AsyncClient, db_session: AsyncSession, conflicting_records: list[AddressRisk]
) -> None:
    db_session.add_all(conflicting_records)
    await db_session.commit()
    address = conflicting_records[0].address
    detail = await client.get(f"/api/v1/address/{address}/risk?chain=ethereum")
    assert detail.status_code == 409, detail.text
    assert detail.json()["error"]["details"]["reason"] == "address_record_conflict"
    response = await client.post(
        "/api/v1/address/batch-check", json={"addresses": [address, MISS], "chainId": 1}
    )
    assert response.status_code == 200, response.text
    failed, completed = response.json()["results"]
    assert failed["error_code"] == "evaluation_failed"
    assert failed["evaluation_status"] == failed["record_scope"] == "unavailable"
    assert "address_record_conflict" in failed["screening"]["reason_codes"]
    assert failed["screening"]["action"] == "review"
    assert completed["evaluation_status"] == "completed"
    for row in conflicting_records:
        await db_session.refresh(row)
    assert [r.risk_score for r in conflicting_records] == [75, 100]
    assert [r.status for r in conflicting_records] == ["CONFIRMED", "CONFIRMED"]


async def test_search_marks_case_conflicts_before_filters_and_preserves_each_record(
    client: httpx.AsyncClient, db_session: AsyncSession, conflicting_records: list[AddressRisk]
) -> None:
    address = conflicting_records[0].address
    other = AddressRisk(
        address=address,
        chain="sepolia",
        tags=["fraud"],
        risk_score=60,
        risk_level="MEDIUM",
        status="CONFIRMED",
    )
    db_session.add_all([*conflicting_records, other])
    await db_session.commit()
    url = f"/api/v1/address/search?query={address}&page_size=1"
    for page, row in enumerate([*reversed(conflicting_records), other], 1):
        result = (await client.get(f"{url}&page={page}")).json()
        assert result["total"] == result["pages"] == 3
        (item,) = result["items"]
        assert item["id"] == str(row.id) and item["risk_score"] == row.risk_score
        assert item["tags"] == row.tags
        assert item["status"] == ("CONFIRMED" if row is other else "UNDER_REVIEW")
    critical = (await client.get(f"{url}&min_score=90")).json()
    assert critical["total"] == 1 and critical["items"][0]["status"] == "UNDER_REVIEW"


async def test_transaction_conflict_is_409_on_fresh_and_cached_reads(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    conflicting_records: list[AddressRisk],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import AsyncMock

    from app.core.di import get_container

    db_session.add_all(conflicting_records)
    await db_session.commit()
    address = conflicting_records[1].address
    container = get_container()
    monkeypatch.setattr(
        container.blockscout, "get_transaction", AsyncMock(return_value={"from": {"hash": address}})
    )
    url = "/api/v1/transaction/0x" + "12" * 32 + "/risk"
    for cached in (None, {"from_address": address, "indicators": []}):
        monkeypatch.setattr(container.cache, "get_optional_json", AsyncMock(return_value=cached))
        result = await client.get(url)
        assert result.status_code == 409, result.text
        assert result.json()["error"]["details"]["reason"] == "address_record_conflict"
