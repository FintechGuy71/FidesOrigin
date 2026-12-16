from unittest.mock import MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import RiskRule
from app.services import chain_registry_service as module
from app.services.blockscout_service import BlockscoutService
from app.services.risk_engine_service import SanctionedListStrategy

ADDRESS = "0x175d44451403Edf28469dF03A9280c1197ADb92c"
RULE = RiskRule(name="sanctioned_list", risk_score_impact=100, risk_weight=1)


def make_db(tags: list[str]) -> AsyncSession:
    db = MagicMock(spec_set=AsyncSession)
    result = MagicMock()
    result.scalar.return_value = tags
    db.execute.return_value = result
    return db


@pytest.mark.asyncio
async def test_chain_delisting_overrides_stale_database_hit(monkeypatch: pytest.MonkeyPatch) -> None:
    async def chain_false(_address: str, _chain: str) -> bool:
        return False

    monkeypatch.setattr(module.chain_registry_service, "is_sanctioned", chain_false)
    score, _ = await SanctionedListStrategy().evaluate(
        ADDRESS, "sepolia", RULE, make_db(["sanctioned"]), BlockscoutService()
    )
    assert score == 0


@pytest.mark.asyncio
async def test_chain_sanctioned_wins_when_database_misses(monkeypatch: pytest.MonkeyPatch) -> None:
    async def chain_true(_address: str, _chain: str) -> bool:
        return True

    monkeypatch.setattr(module.chain_registry_service, "is_sanctioned", chain_true)
    score, description = await SanctionedListStrategy().evaluate(
        ADDRESS, "sepolia", RULE, make_db([]), BlockscoutService()
    )
    assert score == 100
    assert "链上回读" in description


@pytest.mark.asyncio
async def test_database_is_fallback_when_chain_read_is_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    async def chain_unavailable(_address: str, _chain: str) -> None:
        return None

    monkeypatch.setattr(module.chain_registry_service, "is_sanctioned", chain_unavailable)
    score, _ = await SanctionedListStrategy().evaluate(
        ADDRESS, "sepolia", RULE, make_db(["sanctioned"]), BlockscoutService()
    )
    assert score == 100
