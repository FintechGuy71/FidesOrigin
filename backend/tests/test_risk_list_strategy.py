"""Independent risk signals and historical Scam Sniffer tags."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.models import AddressRisk, RiskLevel, RiskRule
from app.repositories.address_repository import AddressRepository
from app.repositories.rule_repository import RuleRepository
from app.schemas import ScreeningEvidence
from app.services.blockscout_service import BlockscoutService
from app.services.risk_engine_service import (
    RiskEngineService,
    RiskListStrategy,
    SanctionedListStrategy,
)
from app.services.screening import ScreeningPolicy

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


def _make_db(tags: list[str]) -> AsyncSession:
    """构造 mock db：execute 返回 scalar() = tags"""
    db = MagicMock()
    result = MagicMock()
    result.scalar.return_value = tags
    db.execute = AsyncMock(return_value=result)
    return db


def _make_rule(name: str, impact: float) -> RiskRule:
    return RiskRule(name=name, risk_score_impact=impact, risk_weight=1.0)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("extra", "reports", "expected"),
    [([], 0, 0), (["fraud"], 0, 75), ([], 2, 75)],
)
async def test_related_address_hides_only_legacy_archive_scores(
    monkeypatch: pytest.MonkeyPatch, extra: list[str], reports: int, expected: int
) -> None:
    from app.controllers import transactions

    address = "0x" + "ab" * 20
    tags = ["SCAM_SNIFFER", "scam", *extra]
    row = AddressRisk(
        id=uuid4(),
        address=address,
        chain="ethereum",
        risk_score=75,
        risk_level="MEDIUM",
        status="CONFIRMED",
        tags=tags,
        report_count=reports,
        risk_factors=[{"name": "scam_list", "weight": 1, "score": 75}],
    )
    container = MagicMock()
    container.get_address_repository.return_value.get_by_address = AsyncMock(return_value=row)
    monkeypatch.setattr(transactions, "get_container", lambda: container)
    engine = AsyncMock()
    engine.analyze_transaction.return_value = {
        "indicators": [{"type": "high_risk_sender", "address": address}],
    }
    result = await transactions.get_transaction_risk(
        "0x" + "24" * 32, "ethereum", MagicMock(), engine, "test"
    )
    profile = result.related_addresses[0]
    assert profile.record_scope == ("historical_only" if not extra and not reports else "live")
    assert profile.risk_score == expected and profile.tags == extra
    assert profile.risk_level == ("MEDIUM" if expected else "UNKNOWN")
    assert bool(profile.risk_factors) == bool(expected)
    assert profile.report_count == reports
    assert row.tags == tags and row.risk_score == 75 and row.risk_factors


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("extra_tags", "old_score", "expected"),
    [([], None, 0), ([], 75, 0), (["fraud"], 0, 75)],
)
async def test_unversioned_import_preserves_review_and_ignores_legacy_cache(
    extra_tags: list[str], old_score: int | None, expected: int
) -> None:
    db = MagicMock()
    db.flush = AsyncMock()
    db.refresh = AsyncMock()
    rows = MagicMock()
    rows.scalars.return_value.all.return_value = [
        RiskRule(id=1, name="sanctioned_list", condition={}, risk_score_impact=100, risk_weight=1),
        RiskRule(id=2, name="scam_list", condition={}, risk_score_impact=75, risk_weight=1),
    ]
    tags = ["SCAM_SNIFFER", "scam", *extra_tags]
    rows.scalar.return_value = tags
    rows.scalar_one_or_none.return_value = AddressRisk(address="0xabc", chain="ethereum", tags=tags)
    db.execute = AsyncMock(return_value=rows)
    cache = MagicMock()
    cache.get_optional_json = AsyncMock(
        return_value={
            "evaluated_at": datetime.now(UTC).isoformat(),
            "score": old_score,
            "level": "MEDIUM" if old_score else "UNKNOWN",
            "factors": [{"name": "scam_list", "weight": 1, "score": 75}] if old_score else [],
        }
    )
    engine = RiskEngineService(
        db,
        BlockscoutService(),
        cache,
        AsyncMock(),
        AddressRepository(db),
        MagicMock(),
        RuleRepository(db),
    )
    score, level, factors, decision = await engine.screen_address(
        "0xabc",
        "ethereum",
        read_only=old_score is None,
    )
    assert score == expected
    assert level == (RiskLevel.MEDIUM if expected else RiskLevel.UNKNOWN)
    assert [factor.name for factor in factors] == (["scam_list"] if expected else [])
    assert decision.community_listed is None and decision.degraded
    assert decision.action == "review" and decision.known_address
    assert "scam_sniffer_historical" in decision.reason_codes


@pytest.mark.parametrize(
    ("listed", "score", "action"),
    [(False, 0, "review"), (True, 100, "block"), (False, 80, "block")],
)
def test_historical_match_requests_review_without_overriding_independent_blocks(
    listed: bool, score: int, action: str
) -> None:
    policy = ScreeningPolicy([], "test", [])
    evidence = ScreeningEvidence(
        community_listed=True,
        registry_flag=listed,
        list_status="match" if listed else "no_match",
        quality="valid",
    )
    result = policy.decide(
        "0xabc", "sepolia", None, "screen", evidence, score, [], datetime.now(UTC)
    )
    assert result.community_listed and result.known_address
    assert result.action == action and not result.transaction_authorized
    assert "scam_sniffer_historical" in result.reason_codes
    assert result.community_scope == "historical_only"
    assert not result.triggered_rule_ids


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "tags",
    [["SCAM_SNIFFER"], ["SCAM_SNIFFER", "scam"], ["SCAM_SNIFFER_STATIC", "scam"]],
)
async def test_historical_scam_sniffer_tags_never_contribute_points(tags: list[str]) -> None:
    s = RiskListStrategy()
    score, desc = await s.evaluate(
        "0xabc",
        "ethereum",
        _make_rule("scam_list", 75.0),
        _make_db(tags),
        BlockscoutService(),
    )
    assert (score, desc) == (0, "")


@pytest.mark.asyncio
@pytest.mark.parametrize("signal", ["phishing", "hack", "fraud"])
async def test_independent_risk_signals_retain_their_score(signal: str) -> None:
    s = RiskListStrategy()
    score, _ = await s.evaluate(
        "0xabc",
        "ethereum",
        _make_rule("scam_list", 75.0),
        _make_db(["SCAM_SNIFFER", "scam", signal]),
        BlockscoutService(),
    )
    assert score == 75.0


@pytest.mark.asyncio
async def test_risk_list_does_not_hit_sanctioned_address() -> None:
    """制裁地址（带 sanctioned 标记）不应被 scam 策略命中"""
    s = RiskListStrategy()
    score, _ = await s.evaluate(
        '0xabc', 'ethereum', _make_rule('scam_list', 75.0),
        _make_db(['OFAC_SDN_ADVANCED', 'sanctioned']), BlockscoutService(),
    )
    assert score == 0, "制裁地址不应被 scam 策略误判"


@pytest.mark.asyncio
async def test_sanctioned_list_does_not_hit_scam_address() -> None:
    """scam 地址（带 scam 标记）不应被制裁策略命中（防误封）"""
    s = SanctionedListStrategy()
    score, _ = await s.evaluate(
        '0xabc', 'ethereum', _make_rule('sanctioned_list', 100.0),
        _make_db(['SCAM_SNIFFER', 'scam']), BlockscoutService(),
    )
    assert score == 0, "scam 地址不应被制裁策略命中（会误封）"


@pytest.mark.asyncio
async def test_risk_list_impact_caps_at_100() -> None:
    """impact 上限封顶 100"""
    s = RiskListStrategy()
    score, _ = await s.evaluate(
        '0xabc', 'ethereum', _make_rule('scam_list', 150.0),
        _make_db(['scam']), BlockscoutService(),
    )
    assert score == 100.0
