"""Exercise the authenticated CLI boundary using synthetic observations and isolated SQL."""

from __future__ import annotations

import asyncio
import hmac
import json
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.config import get_settings
from app.core.di import get_container
from app.core.exceptions import AuthenticationException, ConflictException
from app.core.security import create_access_token, verify_api_key_record
from app.models import DailySyncOutbox, MonitorReviewEvent
from app.monitor_reviews import execute_review
from app.services import monitor_reviews
from app.services.monitor_reviews import ReviewCommand, ReviewReceipt
from tests.test_api import create_test_api_key
from tests.test_versioned_screening import (
    activate,
    checksum,
    manifest,
    observation_command,
    transition,
)
from tests.test_versioned_screening import rpc as rpc

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

TENANT = "synthetic-monitor-tenant-one"
OTHER = "synthetic-monitor-tenant-two"
TEST_SECRET = "offline-only-monitor-receipt-fixture"
pytestmark = pytest.mark.usefixtures("client", "rpc")


@pytest.fixture(autouse=True)
async def ready(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "SECRET_KEY", TEST_SECRET)
    data = manifest()
    await activate(db_session, data)
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(data)))
    for key in (TENANT, OTHER):
        await create_test_api_key(db_session, key=key)


async def execute(
    db: AsyncSession, command: ReviewCommand, key: str = TENANT, role: str = "admin"
) -> dict[str, Any]:
    return await execute_review(
        command, db, tenant_key=key, operator_token=create_access_token("testReviewer", role=role)
    )


async def record(db: AsyncSession, command: ReviewCommand) -> ReviewReceipt:
    return ReviewReceipt.model_validate((await execute(db, command))["receipt"])


def read(command: ReviewCommand, action: str = "pending") -> ReviewCommand:
    return ReviewCommand.model_validate(
        {**command.model_dump(exclude={"observation"}), "request_id": uuid4(), "action": action}
    )


async def request_correction(db: AsyncSession, command: ReviewCommand) -> ReviewReceipt:
    first = await record(db, command)
    appeal = await record(db, transition(command, "appeal", first.event_id))
    return await record(db, transition(command, "request_correction", appeal.event_id))


async def observe_version(db: AsyncSession, command: ReviewCommand, version: str) -> ReviewReceipt:
    assert command.observation
    changed = command.observation.model_copy(
        update={"credential_checked_at": datetime.now(UTC), "credential_version": version}
    )
    return await record(
        db, command.model_copy(update={"request_id": uuid4(), "observation": changed})
    )


async def corrected(db: AsyncSession, command: ReviewCommand) -> ReviewReceipt:
    await request_correction(db, command)
    observed = await observe_version(db, command, "d" * 64)
    return await record(db, transition(command, "confirm_correction", observed.event_id))


@pytest.mark.parametrize("reverted", [False, True], ids=["repeat", "rollback"])
async def test_confirmation_compares_to_the_request_not_the_latest_poll(
    db_session: AsyncSession, reverted: bool
) -> None:
    cmd = observation_command()
    request = await request_correction(db_session, cmd)
    changed = await observe_version(db_session, cmd, "d" * 64)
    latest = await observe_version(
        db_session, cmd, request.credential_version if reverted else changed.credential_version
    )
    confirm = transition(cmd, "confirm_correction", latest.event_id)
    if reverted:
        assert latest.triggers == ["credential_changed"]
        with pytest.raises(ConflictException, match="updated evidence"):
            await record(db_session, confirm)
        assert (await execute(db_session, read(cmd)))["pending"]["notice"] is None
    else:
        assert latest.triggers == ["periodic_review"]
        receipt = await record(db_session, confirm)
        assert receipt.status == "corrected" and receipt.notice
        assert receipt.notice.notice_id == receipt.event_id


async def test_new_request_in_the_same_case_resets_baseline_and_escalation_keeps_it(
    db_session: AsyncSession,
) -> None:
    cmd = observation_command()
    assert cmd.observation
    due = cmd.observation.model_copy(update={"review_due_at": datetime.now(UTC)})
    cmd = cmd.model_copy(update={"observation": due})
    first = await corrected(db_session, cmd)
    received = await record(db_session, transition(cmd, "acknowledge_notice", first.event_id))
    appeal = await record(db_session, transition(cmd, "appeal", received.event_id))
    second = await record(db_session, transition(cmd, "request_correction", appeal.event_id))
    assert second.case_id == first.case_id and second.correction_baseline
    await observe_version(db_session, cmd, "e" * 64)
    reverted = await observe_version(db_session, cmd, first.credential_version)
    escalated = await record(db_session, transition(cmd, "escalate_due", reverted.event_id))
    assert escalated.correction_baseline == second.correction_baseline
    with pytest.raises(ConflictException, match="updated evidence"):
        await record(db_session, transition(cmd, "confirm_correction", escalated.event_id))
    fresh = await observe_version(db_session, cmd, "e" * 64)
    confirmed = await record(db_session, transition(cmd, "confirm_correction", fresh.event_id))
    assert confirmed.notice and confirmed.notice != first.notice
    assert confirmed.overdue_event_id == escalated.event_id


async def test_pending_is_private_and_receipt_bound_until_acknowledged(
    db_session: AsyncSession,
) -> None:
    cmd = observation_command()
    original = await corrected(db_session, cmd)
    poll = read(cmd)
    pending = (await execute(db_session, poll))["pending"]
    assert pending["notice"]["notice_id"] == str(original.event_id)
    assert pending["notice"]["correction_digest"] == original.evidence_digest
    assert pending["event_id"] == str(original.event_id)
    assert pending["receipt_digest"] == original.digest
    assert pending["transaction_authorized"] is False
    assert (await execute(db_session, poll))["pending"] == pending
    for private in (cmd.address, cmd.asset, "testReviewer", TENANT, original.credential_version):
        assert private not in json.dumps(pending)
    assert (await execute(db_session, poll, OTHER))["pending"] is None
    assert (await execute(db_session, poll.model_copy(update={"purpose": "other"})))[
        "pending"
    ] is None
    with pytest.raises(AuthenticationException):
        await execute(db_session, poll, role="viewer")
    with pytest.raises(AuthenticationException):
        await execute(db_session, poll, key="invalid")
    assert cmd.observation
    refreshed = cmd.observation.model_copy(
        update={"credential_checked_at": datetime.now(UTC), "credential_version": "d" * 64}
    )
    latest = await record(
        db_session, cmd.model_copy(update={"request_id": uuid4(), "observation": refreshed})
    )
    assert latest.event_id != original.event_id
    assert (await execute(db_session, poll))["pending"]["notice"] == pending["notice"]
    with pytest.raises(ConflictException):
        await record(db_session, transition(cmd, "close", latest.event_id))
    ack = transition(cmd, "acknowledge_notice", latest.event_id).model_copy(
        update={"evidence_digest": "e" * 64, "request_id": original.event_id}
    )
    with pytest.raises(ConflictException):
        await execute(db_session, ack, OTHER)
    with pytest.raises(ConflictException):
        await record(db_session, ack.model_copy(update={"expected_event_id": original.event_id}))
    received = await record(db_session, ack)
    assert received.status == "notified" and received.evidence_digest == "e" * 64
    assert received.model_dump(mode="json")["notice"] == pending["notice"]
    assert (await record(db_session, ack)).event_id == received.event_id
    with pytest.raises(ConflictException):
        await record(db_session, ack.model_copy(update={"evidence_digest": "f" * 64}))
    assert (await execute(db_session, poll))["pending"]["notice"] is None
    assert (
        await record(db_session, transition(cmd, "close", received.event_id))
    ).status == "closed"
    assert (await execute(db_session, poll))["pending"] is None


async def test_due_escalation_preserves_the_outstanding_notice_and_never_extends_a_deadline(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    cmd = observation_command()
    original = await corrected(db_session, cmd)
    poll = read(cmd)
    before = (await execute(db_session, poll))["pending"]
    assert not before["escalation_required"] and not before["credential_refresh_required"]
    due = transition(cmd, "escalate_due", original.event_id)
    with pytest.raises(ConflictException):
        await record(db_session, due)
    clock = Mock(wraps=datetime)
    clock.now.return_value = original.review_due_at
    monkeypatch.setattr(monitor_reviews, "datetime", clock)
    pending = (await execute(db_session, poll))["pending"]
    assert pending["escalation_required"] and pending["overdue"]
    assert pending["credential_refresh_required"]
    escalated = await record(db_session, due)
    assert escalated.status == "corrected" and "escalate_due" in escalated.triggers
    assert (await record(db_session, due)).event_id == escalated.event_id
    with pytest.raises(ConflictException):
        await record(db_session, transition(cmd, "escalate_due", escalated.event_id))
    assert cmd.observation
    updated = cmd.observation.model_copy(
        update={
            "credential_checked_at": original.review_due_at,
            "credential_valid_until": original.review_due_at + timedelta(minutes=30),
            "review_due_at": original.review_due_at + timedelta(days=1),
        }
    )
    observed = await record(
        db_session, cmd.model_copy(update={"request_id": uuid4(), "observation": updated})
    )
    assert observed.review_due_at == original.review_due_at
    after = (await execute(db_session, poll))["pending"]
    assert after["notice"] == before["notice"] and after["overdue"]
    assert not after["escalation_required"] and not after["credential_refresh_required"]
    assert after["overdue_event_id"] == str(escalated.event_id)
    assert not observed.transaction_authorized


async def test_due_review_escalates_once_with_expected_event_and_evidence(
    db_session: AsyncSession,
) -> None:
    cmd = observation_command()
    assert cmd.observation
    due = cmd.observation.model_copy(update={"review_due_at": datetime.now(UTC)})
    first = await record(db_session, cmd.model_copy(update={"observation": due}))
    with pytest.raises(ConflictException):
        await record(db_session, transition(cmd, "escalate_due", uuid4()))
    action = transition(cmd, "escalate_due", first.event_id)
    result = await record(db_session, action)
    assert result.status == "escalated"
    assert (
        result.previous_digest == first.digest and result.evidence_digest == action.evidence_digest
    )
    assert result.overdue and not result.transaction_authorized
    with pytest.raises(ConflictException):
        await record(db_session, transition(cmd, "escalate_due", result.event_id))
    events = (await execute(db_session, read(cmd, "history")))["history"]
    assert len(events) == 2


async def test_damaged_review_chain_cannot_issue_or_accept_a_notice(
    db_session: AsyncSession,
) -> None:
    cmd = observation_command()
    original = await corrected(db_session, cmd)
    predecessor = await db_session.scalar(
        select(MonitorReviewEvent).order_by(MonitorReviewEvent.sequence.desc()).offset(1).limit(1)
    )
    assert predecessor and predecessor.receipt["digest"] == original.previous_digest
    await db_session.delete(predecessor)
    await db_session.flush()
    with pytest.raises(ConflictException, match="Missing receipt"):
        await execute(db_session, read(cmd))
    with pytest.raises(ConflictException, match="Missing receipt"):
        await record(db_session, transition(cmd, "acknowledge_notice", original.event_id))


async def legacy_latest(db_session: AsyncSession) -> dict[str, Any]:
    tenant = await verify_api_key_record(TENANT, db_session)
    event = await db_session.scalar(
        select(MonitorReviewEvent).order_by(MonitorReviewEvent.sequence.desc())
    )
    assert event and tenant
    # Produce the previous wire format under a synthetic tenant-scoped key.
    legacy = {
        k: v
        for k, v in event.receipt.items()
        if k not in {"notice", "overdue_event_id", "correction_baseline", "digest"}
    }
    key = hmac.digest(TEST_SECRET.encode(), f"monitor.v1:{tenant.id}".encode(), "sha256")
    checksum_input = checksum([event.scope_id, legacy]).encode()
    signed = {**legacy, "digest": hmac.digest(key, checksum_input, "sha256").hex()}
    event.receipt = signed
    await db_session.flush()
    return signed


async def test_legacy_pending_request_recovers_its_own_baseline_without_rewriting(
    db_session: AsyncSession,
) -> None:
    cmd = observation_command()
    await request_correction(db_session, cmd)
    legacy = await legacy_latest(db_session)
    first = await observe_version(db_session, cmd, "d" * 64)
    assert first.correction_baseline and first.previous_digest == legacy["digest"]
    # An issuer may already have polled before the upgrade, too.
    prior = await legacy_latest(db_session)
    confirmed = await record(db_session, transition(cmd, "confirm_correction", first.event_id))
    assert confirmed.previous_digest == prior["digest"]
    assert "correction_baseline" not in confirmed.model_dump(mode="json")
    history = (await execute(db_session, read(cmd, "history")))["history"]
    assert history[1:3] == [prior, legacy]


async def test_legacy_confirmation_is_read_without_rewriting_its_v1_hmac(
    db_session: AsyncSession,
) -> None:
    cmd = observation_command()
    original = await corrected(db_session, cmd)
    signed = await legacy_latest(db_session)
    pending = (await execute(db_session, read(cmd)))["pending"]
    assert pending["notice"]["notice_id"] == str(original.event_id)
    assert pending["notice"]["correction_digest"] == original.evidence_digest
    assert (await execute(db_session, read(cmd, "history")))["history"][0] == signed
    acknowledged = await record(
        db_session, transition(cmd, "acknowledge_notice", original.event_id)
    )
    assert acknowledged.previous_digest == signed["digest"]


async def test_concurrent_receipt_submissions_append_once(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    cmd = observation_command()
    original = await corrected(db_session, cmd)
    await db_session.commit()
    # The HTTP fixture pins services to its own session. Let each CLI caller
    # use its own transaction here so the advisory lock is actually exercised.
    monkeypatch.delattr(get_container(), "get_risk_engine")
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)
    ack = transition(cmd, "acknowledge_notice", original.event_id)

    async def receive() -> ReviewReceipt:
        async with factory.begin() as session:
            return await record(session, ack)

    first, second = await asyncio.wait_for(asyncio.gather(receive(), receive()), 5)
    assert first.event_id == second.event_id
    events = (await execute(db_session, read(cmd, "history")))["history"]
    assert [entry["event_id"] for entry in events if entry["status"] == "notified"] == [
        str(first.event_id)
    ]
