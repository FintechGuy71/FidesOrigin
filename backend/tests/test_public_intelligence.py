"""Public figures must only count attributable Sepolia addresses."""
from __future__ import annotations

from decimal import Decimal
from hashlib import sha256
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import update

from app.controllers import public
from app.models import AddressRisk, DailySyncRelease
from tests.test_versioned_screening import COMMUNITY, HIT, REVIEW, activate, checksum, manifest

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession


def archived_release(*, healthy: bool = False) -> dict[str, Any]:
    data = manifest()
    data["community"].update(
        scope="historical_only", excluded=[], healthy=healthy,
        archive={
            "updated_at": "2024-02-28T16:32:49Z", "address_count": 1,
            "sha256": sha256(COMMUNITY.encode()).hexdigest(), "private": "omit",
        },
    )
    return data


async def test_official_and_review_counts_follow_one_release(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    release = archived_release(healthy=True)
    members = release["members"]
    aggregator = "0x" + "10" * 20
    flagged = "0x" + "20" * 20
    members[HIT]["sources"].append("openSanctions")
    members[aggregator] = {**members[HIT], "sources": ["openSanctions"]}
    members[flagged] = {**members[HIT], "sources": ["ofac"], "review": True}
    release["sources"]["ofac"].update(count=2, digest=checksum(sorted([HIT, flagged])))
    release["sources"]["openSanctions"].update(
        count=3, digest=checksum(sorted([HIT, aggregator, REVIEW])),
    )
    await activate(db_session, release)

    response = await client.get("/api/v1/public/stats?methodology=sepolia-attributed-v2")
    assert response.status_code == 200
    data = response.json()
    assert data["risk_addresses_total"] == data["sanctions_addresses"] == 4
    assert data["official_list_addresses"] == 1
    # Aggregator only, explicitly flagged member and not-yet-scored candidate.
    assert data["review_required_addresses"] == 3
    assert data["risk_addresses_high"] == 3
    legacy = (await client.get("/api/v1/public/stats")).json()
    assert legacy["risk_addresses_total"] == 4
    assert "official_list_addresses" not in legacy


@pytest.mark.noauth
async def test_union_intersects_the_verified_daily_set_without_exposing_members(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from datetime import UTC, datetime, timedelta
    from unittest.mock import AsyncMock

    from app.services.issuer_union import IssuerIndex, issuer_reader

    now = datetime.now(UTC)
    index = IssuerIndex(frozenset({HIT, REVIEW, "0x" + "da" * 20}),
                        "0x" + "ab" * 32, 4, now, now + timedelta(hours=1), 500)
    fetch = AsyncMock(side_effect=[index, None])
    monkeypatch.setattr(issuer_reader, "current", fetch)
    await activate(db_session, archived_release(healthy=True))
    url = "/api/v1/public/stats?methodology=sepolia-attributed-v2"
    headers = {"X-FidesOrigin-Risk-Union": "evm-v1"}
    stats = (await client.get(url, headers=headers)).json()
    assert stats["risk_addresses_total"] == 2
    assert stats["risk_union"]["total"] == 3
    assert stats["risk_union"]["overlap"] == 2
    # The fixture's 32-byte commitment begins with the same 20 bytes as HIT.
    # Reject full account values anywhere in the response, including nested keys.
    import json

    assert set(stats["risk_union"]) == {
        "methodology", "total", "screening", "issuer_addresses", "issuer_labels",
        "overlap", "issuer_root", "issuer_block", "issuer_generated_at", "expires_at",
    }
    assert stats["risk_union"]["issuer_root"] == index.root
    payload = json.dumps(stats).lower()
    for address in index.accounts:
        assert json.dumps(address) not in payload
    empty: dict[str, str] = {}
    for opts in (empty, headers):
        fallback = (await client.get(url, headers=opts)).json()
        assert "risk_union" not in fallback
        assert fallback["risk_addresses_total"] == 2


@pytest.mark.noauth
async def test_unsuccessful_match_is_not_intelligence(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Bypass the 30-second statistics cache so it cannot mask new rows.
    monkeypatch.setattr(public, "_get_cache", lambda: None)
    url = "/api/v1/public/stats?methodology=sepolia-attributed-v2"
    assert (await client.get(url)).status_code == 503
    await activate(db_session, archived_release())
    assert (await client.get(url)).json()["risk_addresses_total"] == 2
    address = "0x" + "9a" * 20
    lookup = await client.get(f"/api/v1/address/{address}/risk?chain=sepolia&force_refresh=true")
    assert lookup.status_code == 200
    assert lookup.json()["risk_level"] == "UNKNOWN"
    assert lookup.json()["known_address"] is False
    stats = (await client.get(url)).json()
    assert stats["risk_addresses_total"] == 2
    assert stats["risk_addresses_high"] == 1


async def test_only_supported_sources_are_counted_once(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(public, "_get_cache", lambda: None)

    def add(
        account: str, tags: list[str], *, chain: str = "sepolia", status: str = "CONFIRMED",
        level: str = "CRITICAL", score: int = 100,
    ) -> None:
        db_session.add(AddressRisk(
            address="0x" + account * 20, chain=chain, risk_score=Decimal(score),
            status=status, risk_level=level, tags=tags,
        ))

    sanctions = ["OFAC_SDN_ADVANCED", "sanctioned"]
    phishing = ["scam", "SCAM_SNIFFER"]
    add("aa", [*sanctions, "HMT_OFSI", "OPEN_SANCTIONS"])
    add("aa", sanctions, chain="ethereum")
    add("AA", phishing, level="MEDIUM", score=75)
    add("bb", ["OPEN_SANCTIONS", "sanctioned"])
    add("cc", phishing, level="MEDIUM", score=75)
    add("dd", sanctions, chain="ethereum")
    add("ee", sanctions, status="PENDING")
    add("ff", sanctions, status="FALSE_POSITIVE")
    add("01", ["OFAC_SDN_ADVANCED_STATIC", "sanctioned"])
    add("02", ["SCAM_SNIFFER", "sanctioned"])
    add("03", ["HMT_OFSI"])
    add("04", ["scam"])
    add("05", sanctions, score=0)
    add("06", [], level="LOW", score=0)
    add("07", phishing, level="UNKNOWN")
    add("XX", sanctions)
    data_set = archived_release(healthy=True)
    await activate(db_session, data_set)

    response = await client.get("/api/v1/public/stats?methodology=sepolia-attributed-v2")
    assert response.status_code == 200
    data = response.json()
    assert data["methodology"] == "sepolia-attributed-v2"
    assert data["risk_addresses_total"] == data["sanctions_addresses"] == 2
    assert data["risk_addresses_high"] == 1
    assert data["sources"] == {"ofac": 1, "uksl": 1, "opensanctions": 1, "scam_sniffer": 0}
    assert data["phishing_addresses"] == data["overlap_addresses"] == 0
    assert data["evidence_at"] == data_set["evidence_at"]
    assert data["expires_at"] == data_set["expires_at"]
    assert data["archive"] == {
        "status": "historical", "source": "scam_sniffer", "address_count": 1,
        "updated_at": "2024-02-28T16:32:49Z", "checked_at": data_set["community"]["observed_at"],
        "sha256": sha256(COMMUNITY.encode()).hexdigest(),
    }
    assert data["data_version"] == checksum(data_set)
    assert data["block_number"] == 188
    assert data["root"] == data_set["root"]
    for address in (HIT, REVIEW, COMMUNITY, "0x" + "aa" * 20):
        assert address not in response.text
    legacy = (await client.get("/api/v1/public/stats")).json()
    assert legacy["methodology"] == "sepolia-tagged-v1"
    assert legacy["risk_addresses_total"] == 2 and legacy["phishing_addresses"] == 0
    assert "archive" not in legacy
    assert "root" not in legacy and "data_version" not in legacy and "block_number" not in legacy


async def test_do_not_forward_unexpected_cache_fields(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Cache:
        value: dict[str, object] = {"methodology": "sepolia-tagged-v1", "addresses": ["private"]}

        async def get_json(self, _key: str) -> dict[str, object]:
            return self.value

        async def set_json(self, _key: str, value: dict[str, object], *, expire: int) -> None:
            assert expire > 0
            self.value = value

    await activate(db_session, archived_release())
    cache = Cache()
    monkeypatch.setattr(public, "_get_cache", lambda: cache)
    url = "/api/v1/public/stats?methodology=sepolia-attributed-v2"
    first = (await client.get(url)).json()
    assert "addresses" not in first
    assert first["risk_addresses_total"] == 2
    assert first["archive"]["checked_at"] is None
    assert (await client.get(url)).json() == first
    cache.value["archive"] = {**first["archive"], "private": True}
    assert (await client.get(url)).json()["archive"] == first["archive"]
    cache.value["sources"] = {**first["sources"], "private": True}
    assert (await client.get(url)).json()["sources"] == first["sources"]
    for field, invalid in (
        ("official_list_addresses", 2),
        ("review_required_addresses", None),
        ("root", "0x" + "00" * 32),
        ("data_version", "f" * 64),
        ("data_version", "bad version"),
        ("block_number", 0),
    ):
        cache.value[field] = invalid
        assert (await client.get(url)).json()[field] == first[field]
    # A still-warm response cannot stand in for a withdrawn release.
    await db_session.execute(update(DailySyncRelease).values(status="superseded"))
    await db_session.commit()
    assert (await client.get(url)).status_code == 503
