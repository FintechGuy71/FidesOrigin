"""The public audit must compute real decisions without changing risk records."""

from __future__ import annotations

from decimal import Decimal
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import select

from app.models import AddressRisk
from tests.test_versioned_screening import HIT, activate, manifest
from tests.test_versioned_screening import rpc as rpc

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession


MARKER = "X-FidesOrigin-Read-Only"
RISK = f"/api/v1/address/{HIT}/risk"
OBSERVATION = f"/api/v1/address/{HIT}/risk-observation"
SCREEN = "?chain=sepolia&operation=screen"


@pytest.mark.noauth
@pytest.mark.usefixtures("rpc")
@pytest.mark.parametrize("path", [RISK, OBSERVATION])
@pytest.mark.parametrize("existing", [False, True])
async def test_read_only_hit_leaves_new_and_existing_scores_untouched(
    client: AsyncClient, db_session: AsyncSession, path: str, existing: bool,
) -> None:
    if existing:
        db_session.add(AddressRisk(
            address=HIT, chain="sepolia", status="CONFIRMED",
            risk_score=Decimal(7), risk_level="LOW", tags=[],
        ))
    await activate(db_session, manifest())
    score = select(AddressRisk.risk_score).where(AddressRisk.address == HIT, AddressRisk.chain == "sepolia")
    audit = await client.get(path + SCREEN + "&read_only=true")
    assert await db_session.scalar(score) == (Decimal(7) if existing else None)
    assert audit.status_code == 200, audit.text
    assert audit.json()["risk_score"] == 100
    assert audit.json()["screening"]["transaction_authorized"] is False
    assert audit.headers[MARKER] == "true"
    assert audit.headers["cache-control"] == "no-store"

    transfer = await client.get(
        path + "?chain=sepolia&operation=transfer&asset=native&read_only=true"
    )
    assert transfer.status_code == 200, transfer.text
    assert transfer.headers[MARKER] == "true"
    assert transfer.json()["screening"]["asset"] == "native"
    assert transfer.json()["screening"]["transaction_authorized"] is False
    assert await db_session.scalar(score) == (Decimal(7) if existing else None)

    # A read-only request must not prime the ordinary score cache or turn off
    # the existing materialization path for a later user request.
    ordinary = await client.get(RISK + SCREEN)
    assert ordinary.status_code == 200, ordinary.text
    assert MARKER not in ordinary.headers
    assert await db_session.scalar(score) == Decimal(100)


@pytest.mark.noauth
@pytest.mark.usefixtures("rpc")
@pytest.mark.parametrize("path", [RISK, OBSERVATION])
async def test_invalid_read_only_requests_cannot_silently_run_a_writing_lookup(
    client: AsyncClient, db_session: AsyncSession, path: str,
) -> None:
    await activate(db_session, manifest())
    for flag in (
        "read_only=false", "read_only=1", "read_only=True", "read_only=",
        "read_only%5B%5D=true", "read_only=true&read_only=true",
        "read_only=false&read_only=true", "read_only=true&force_refresh=true",
        "read_only=true&force_refresh=false",
    ):
        rejected = await client.get(path + SCREEN + "&" + flag)
        assert rejected.status_code == 400, flag
        assert MARKER not in rejected.headers
    assert await db_session.scalar(select(AddressRisk.id).where(AddressRisk.address == HIT)) is None


@pytest.mark.noauth
@pytest.mark.usefixtures("rpc")
async def test_observation_cannot_fall_back_to_a_writing_lookup_without_the_flag(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    await activate(db_session, manifest())
    for suffix in ("", "&force_refresh=true"):
        response = await client.get(OBSERVATION + SCREEN + suffix)
        assert response.status_code == 400
        assert MARKER not in response.headers
    assert await db_session.scalar(select(AddressRisk.id).where(AddressRisk.address == HIT)) is None


@pytest.mark.parametrize("path", [RISK, OBSERVATION])
async def test_read_only_still_requires_backend_authentication(client: AsyncClient, path: str) -> None:
    response = await client.get(path + SCREEN + "&read_only=true")
    assert response.status_code == 401
    assert MARKER not in response.headers
