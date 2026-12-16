"""Public figures must only count attributable Sepolia addresses."""
from __future__ import annotations

from decimal import Decimal
from typing import TYPE_CHECKING

import pytest

from app.controllers import public
from app.models import AddressRisk

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession


@pytest.mark.noauth
async def test_unsuccessful_match_is_not_intelligence(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Bypass the 30-second statistics cache so it cannot mask new rows.
    monkeypatch.setattr(public, "_get_cache", lambda: None)
    url = "/api/v1/public/stats"
    assert (await client.get(url)).json()["risk_addresses_total"] == 0
    address = "0x" + "9a" * 20
    lookup = await client.get(f"/api/v1/address/{address}/risk?chain=sepolia&force_refresh=true")
    assert lookup.status_code == 200
    assert lookup.json()["risk_level"] == "UNKNOWN"
    assert lookup.json()["known_address"] is False
    stats = (await client.get(url)).json()
    assert stats["risk_addresses_total"] == 0
    assert stats["risk_addresses_high"] == 0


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
    await db_session.commit()

    response = await client.get("/api/v1/public/stats")
    assert response.status_code == 200
    data = response.json()
    assert data["methodology"] == "sepolia-tagged-v1"
    assert data["risk_addresses_total"] == 3
    assert data["risk_addresses_high"] == 2
    assert data["sources"] == {"ofac": 1, "uksl": 1, "opensanctions": 2, "scam_sniffer": 2}
    assert data["sanctions_addresses"] == 2
    assert data["phishing_addresses"] == 2
    assert data["overlap_addresses"] == 1
    assert "0x" not in response.text


async def test_do_not_forward_unexpected_cache_fields(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Cache:
        value: dict[str, object] = {"methodology": "sepolia-tagged-v1", "addresses": ["private"]}

        async def get_json(self, _key: str) -> dict[str, object]:
            return self.value

        async def set_json(self, _key: str, value: dict[str, object], *, expire: int) -> None:
            assert expire > 0
            self.value = value

    cache = Cache()
    monkeypatch.setattr(public, "_get_cache", lambda: cache)
    url = "/api/v1/public/stats"
    first = (await client.get(url)).json()
    assert "addresses" not in first
    assert first["risk_addresses_total"] == 0
    assert (await client.get(url)).json() == first
    cache.value["sources"] = {**first["sources"], "private": True}
    assert (await client.get(url)).json()["sources"] == first["sources"]
