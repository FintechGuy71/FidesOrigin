"""Publishing a rule must imply a deterministic, executable policy."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import database
from app.core.exceptions import ConflictException, ValidationException
from app.models import RiskRule
from app.repositories.rule_repository import RuleRepository

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


async def test_fifty_first_mandatory_rule_cannot_be_published(
    db_session: AsyncSession,
) -> None:
    db_session.add_all(
        RiskRule(
            name=f"custom_{i}",
            condition={"always_apply": True},
            risk_score_impact=1,
            priority=1,
            is_active=True,
        )
        for i in range(50)
    )
    await db_session.commit()
    repo = RuleRepository(db_session)
    with pytest.raises(ConflictException, match="50"):
        await repo.create(
            name="sanctioned_list",
            rule_type="PATTERN",
            risk_score_impact=100,
            priority=2,
        )
    assert await repo.get_by_name("sanctioned_list") is None


@pytest.mark.parametrize(
    ("name", "condition"),
    [
        ("custom_rule", {"pattern": "0xdeadbeef"}),
        ("custom_rule", {"always_apply": "false"}),
        ("custom_rule", {"always_apply": True, "unsupported": True}),
        ("registry_risk_signal", {"always_apply": True}),
        ("database_risk_signal", {"always_apply": True}),
        ("new_address", {"min_days": False}),
        ("large_amount_transfer", {"threshold_eth": -1}),
        ("reported_address", {"min_reports": 0}),
        ("sanctioned_list", {"allowlist": True}),
        ("sanctioned_list", {"source": "OFAC SDN"}),
    ],
)
async def test_unexecutable_rule_may_be_a_draft_but_cannot_be_activated(
    db_session: AsyncSession,
    name: str,
    condition: dict[str, object],
) -> None:
    repo = RuleRepository(db_session)
    with pytest.raises(ValidationException, match="executable"):
        await repo.create(name=name, rule_type="PATTERN", condition=condition, risk_score_impact=75)
    draft = await repo.create(
        name=name,
        rule_type="PATTERN",
        condition=condition,
        risk_score_impact=75,
        is_active=False,
    )
    with pytest.raises(ValidationException, match="executable"):
        await repo.toggle(draft.id)
    with pytest.raises(ValidationException, match="executable"):
        await repo.update(draft.id, is_active=True)
    assert draft.is_active is False


@pytest.mark.parametrize("reserved", ["registry_risk_signal", "database_risk_signal"])
async def test_active_custom_rule_cannot_be_renamed_to_a_reserved_signal(
    db_session: AsyncSession, reserved: str
) -> None:
    repo = RuleRepository(db_session)
    name = f"{reserved}_internal"
    rule = await repo.create(name=name, condition={"always_apply": True}, risk_score_impact=4)
    with pytest.raises(ValidationException, match="executable"):
        await repo.update(rule.id, name=reserved)
    assert rule.is_active and rule.name == name


async def test_only_one_concurrent_activation_can_take_the_final_slot(
    db_session: AsyncSession,
) -> None:
    db_session.add_all(
        RiskRule(
            name=f"existing_{i}",
            condition={"always_apply": True},
            risk_score_impact=1,
            priority=7,
            is_active=True,
        )
        for i in range(49)
    )
    await db_session.commit()
    sessions = async_sessionmaker(db_session.bind)

    async def activate(name: str) -> bool:
        async with sessions.begin() as session:
            try:
                await RuleRepository(session).create(
                    name=name, rule_type="PATTERN", risk_score_impact=75, priority=7
                )
            except ConflictException:
                return False
            return True

    results = await asyncio.gather(activate("sanctioned_list"), activate("scam_list"))
    assert sorted(results) == [False, True]
    active = await RuleRepository(db_session).get_active_rules()
    assert len(active) == 50
    assert [r.id for r in active] == sorted(r.id for r in active)


async def test_default_rule_seed_cannot_overflow_an_existing_policy(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        database, "get_async_session_maker", lambda: async_sessionmaker(db_session.bind)
    )
    db_session.add_all(
        RiskRule(name=f"old_{i}", condition={"always_apply": True}, risk_score_impact=1)
        for i in range(50)
    )
    await db_session.commit()
    await database.ensure_default_rules()
    total, _ = await RuleRepository(db_session).list()
    assert total == 50


def test_legacy_source_read_exception_is_exact_and_binds_historical_scope_to_policy() -> None:
    from decimal import Decimal

    from app.services.screening import ScreeningPolicy

    rule = RiskRule(
        id=1,
        name="sanctioned_list",
        condition={"source": "OFAC SDN"},
        priority=1,
        rule_type="PATTERN",
        risk_weight=Decimal("1.00"),
        risk_score_impact=Decimal("100.00"),
    )
    community = RiskRule(
        id=2,
        name="scam_list",
        condition={},
        priority=2,
        rule_type="PATTERN",
        risk_weight=Decimal("1.00"),
        risk_score_impact=Decimal("75.00"),
    )
    policy = ScreeningPolicy.from_active([rule, community])
    assert not policy.issues
    assert rule.condition == {"source": "OFAC SDN"}
    # The exact stored OFAC condition is hashed along with the new community scope.
    assert policy.version == "f92e4719bae1074b995c5e3c4200e3403939012edcf4d9a428569d3f4898946f"
    invalid_conditions: list[dict[str, object] | None] = [
        None,
        {"source": "ofac sdn"},
        {"source": "OFAC SDN", "allow": True},
        {"source": "hmt"},
        {"weight": 1},
    ]
    for condition in invalid_conditions:
        rule.condition = condition
        assert ScreeningPolicy.from_active([rule, community]).issues == ["unexecutable_rule"]
    rule.condition = {"source": "OFAC SDN"}
    rule.risk_score_impact = Decimal(0)
    assert ScreeningPolicy.from_active([rule, community]).issues == ["unexecutable_rule"]


def test_ofac_scoped_no_match_without_coverage_must_never_allow() -> None:
    from datetime import UTC, datetime, timedelta

    from app.schemas import ScreeningEvidence
    from app.services.screening import ScreeningPolicy

    policy = ScreeningPolicy.from_active(
        [
            RiskRule(
                name="sanctioned_list",
                condition={"source": "OFAC SDN"},
                risk_weight=1,
                risk_score_impact=100,
            ),
            RiskRule(name="scam_list", condition={}, risk_weight=1, risk_score_impact=75),
        ]
    )
    now = datetime.now(UTC)
    evidence = ScreeningEvidence(
        list_status="no_match",
        quality="valid",
        covered_sources=["hmt", "openSanctions"],
        evidence_at=now - timedelta(hours=1),
        expires_at=now + timedelta(hours=1),
        block_number=10,
        block_hash="0x" + "1" * 64,
        data_version="2" * 64,
        root="0x" + "3" * 64,
        registry_read_at=now,
        registry_flag=False,
        community_listed=False,
    )
    decision = policy.decide("0x" + "ab" * 20, "sepolia", None, "screen", evidence, 0, [], now)
    assert decision.action == "review" and decision.degraded
    assert "ofac_coverage_unavailable" in decision.reason_codes


@pytest.mark.parametrize("mutation", ["update", "toggle", "delete", "create"])
async def test_versioned_screening_refuses_a_partially_published_policy(
    db_session: AsyncSession,
    mutation: str,
) -> None:
    repo = RuleRepository(db_session)
    existing = await repo.create(name="sanctioned_list", risk_score_impact=100)
    await db_session.commit()
    sessions = async_sessionmaker(db_session.bind)
    async with sessions.begin() as writer:
        rules = RuleRepository(writer)
        if mutation == "update":
            await rules.update(existing.id, risk_score_impact=90)
        elif mutation == "toggle":
            await rules.toggle(existing.id)
        elif mutation == "delete":
            await rules.delete(existing.id)
        else:
            await rules.create(name="scam_list", risk_score_impact=75)
        with pytest.raises(ConflictException, match="Policy is updating"):
            await repo.lock_for_screening()
    await repo.lock_for_screening()
