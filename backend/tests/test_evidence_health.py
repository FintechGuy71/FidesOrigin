"""Exercise the issuer's read-only evidence prerequisite against synthetic releases."""

from __future__ import annotations

import hashlib
import json
import time
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock
from uuid import uuid4

import pytest
from sqlalchemy import delete, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.security import get_request_signer
from app.models import DailySyncAttempt, DailySyncOutbox, DailySyncRelease, RiskRule
from app.services import evidence_health as health_service
from tests.test_api import create_test_api_key
from tests.test_versioned_screening import HIT, activate, checksum, manifest

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

HEALTH = "/api/v1/monitor/evidence-health?chain=sepolia"
CHECK = "/api/v1/monitor/issuance-check"
RUN_ID = "92345678901"
CHALLENGE = "a1" * 32


async def publish(db: AsyncSession, *, defect: str | None = None) -> dict[str, Any]:
    now = datetime.now(UTC)
    start = now.replace(hour=7, minute=17, second=0, microsecond=0)
    if now < start:
        start -= timedelta(days=1)
    data = manifest()
    data.update(
        run_id=RUN_ID,
        evidence_at=start.isoformat(),
        expires_at=(start + timedelta(hours=26)).isoformat(),
    )
    for source in data["sources"].values():
        source.update(observed_at=start.isoformat(), document_sha256="ae" * 32)
    data["community"]["observed_at"] = start.isoformat()
    if defect == "missing_document":
        del data["sources"]["ofac"]["document_sha256"]
    if defect in {"mismatched_digest", "mismatched_observation", "integrity"}:
        source = data["sources"]["ofac"]
        source["integrity"] = {
            "document_sha256": "ab" * 32
            if defect == "mismatched_digest"
            else source["document_sha256"],
            "observed_at": (start - timedelta(seconds=1)).isoformat()
            if defect == "mismatched_observation"
            else source["observed_at"],
        }
    if defect == "bad_time":
        data["sources"]["hmt"]["observed_at"] = (start - timedelta(minutes=1)).isoformat()
    if defect == "future":
        data["sources"]["openSanctions"]["observed_at"] = (start + timedelta(minutes=1)).isoformat()
    if defect == "prior_collection":
        prior = start - timedelta(seconds=1)
        data["sources"]["ofac"]["observed_at"] = prior.isoformat()
        data["expires_at"] = (prior + timedelta(hours=26)).isoformat()
    if defect == "source_failure":
        data["sources"]["ofac"]["healthy"] = False
    if defect == "community_failure":
        data["community"]["healthy"] = False
    if defect == "incomplete":
        data["complete"] = False
    if defect == "missing_source":
        del data["sources"]["hmt"]
    if defect == "wrong_run":
        data["run_id"] = "345678999"
    await activate(db, data)
    db.add_all(
        [
            DailySyncOutbox(chain="sepolia", version=checksum(data)),
            DailySyncAttempt(
                chain="sepolia",
                run_id=RUN_ID,
                status="published",
                schedule_day=start.date(),
                started_at=start,
                finished_at=datetime.now(UTC),
                version=checksum(data),
            ),
        ]
    )
    await db.commit()
    return data


@pytest.mark.noauth
async def test_issuance_check_binds_versions_expiry_and_one_time_challenge(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    data = await publish(db_session)
    health = await client.get(HEALTH)
    assert health.status_code == 200, health.text
    snapshot = health.json()
    assert snapshot["status"] == "current" and snapshot["source_complete"] is True
    assert snapshot["source_status"] == {
        "ofac": "recorded",
        "hmt": "recorded",
        "openSanctions": "recorded",
        "community": "historical_only",
    }
    assert snapshot["data_version"] == checksum(data)
    assert snapshot["attempt_id"] == hashlib.sha256(RUN_ID.encode()).hexdigest()
    assert snapshot["attempt_status"] == "published"
    assert snapshot["receipt_digest"] == checksum(
        {k: v for k, v in snapshot.items() if k != "receipt_digest"}
    )
    assert HIT not in health.text and RUN_ID not in health.text
    assert health.headers["cache-control"] == "no-store"
    payload = {
        "chain": "sepolia",
        "challenge_digest": CHALLENGE,
        "data_version": snapshot["data_version"],
        "policy_version": snapshot["policy_version"],
        "expires_at": snapshot["next_sync_at"],
    }
    response = await client.post(CHECK, json=payload)
    assert response.status_code == 200, response.text
    receipt = response.json()
    assert receipt["schema_version"] == "issuance-check.v1"
    assert receipt["challenge_digest"] == CHALLENGE
    assert receipt["requested_expires_at"] == payload["expires_at"]
    assert receipt["receipt_digest"] == checksum(
        {k: v for k, v in receipt.items() if k != "receipt_digest"}
    )
    assert receipt["status"] == "current" and receipt["reason_codes"] == []
    assert receipt["transaction_authorized"] is False
    assert HIT not in response.text and RUN_ID not in response.text
    assert response.headers["cache-control"] == "no-store"


def request_for(snapshot: dict[str, Any]) -> dict[str, str]:
    return {
        "chain": "sepolia",
        "challenge_digest": CHALLENGE,
        "data_version": snapshot["data_version"] or "11" * 32,
        "policy_version": snapshot["policy_version"] or "22" * 32,
        "expires_at": snapshot["next_sync_at"],
    }


async def test_anonymous_and_inactive_keys_cannot_read_the_gate_or_supply_tenant_scope(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await publish(db_session)
    await create_test_api_key(db_session, "synthetic-disabled", is_active=False)
    invalid_headers: list[dict[str, str]] = [{}, {"X-API-Key": "synthetic-disabled"}]
    for headers in invalid_headers:
        denied = await client.get(HEALTH, headers=headers)
        assert denied.status_code == 401 and "attempt_id" not in denied.text
        denied = await client.post(CHECK, headers=headers, json={})
        assert denied.status_code in {401, 403} and "attempt_id" not in denied.text
    await create_test_api_key(db_session, "synthetic-gate")
    valid = {"X-API-Key": "synthetic-gate"}
    snapshot = await client.get(HEALTH, headers=valid)
    assert snapshot.status_code == 200, snapshot.text
    payload = request_for(snapshot.json())

    def signed_headers(body: str) -> dict[str, str]:
        timestamp, nonce = str(int(time.time())), uuid4().hex
        return {
            **valid,
            "Content-Type": "application/json",
            "X-Request-Timestamp": timestamp,
            "X-Request-Nonce": nonce,
            "X-Request-Signature": get_request_signer().sign_request(
                "POST", CHECK, timestamp, body, nonce
            ),
        }

    body = json.dumps(payload)
    check = await client.post(CHECK, headers=signed_headers(body), content=body)
    assert check.status_code == 200, check.text
    assert "synthetic-gate" not in check.text and HIT not in check.text
    for extra in (
        {"tenant_id": "private-x"},
        {"challenge_digest": "0" * 64},
        {"chain": "ethereum"},
    ):
        body = json.dumps({**payload, **extra})
        invalid = await client.post(CHECK, headers=signed_headers(body), content=body)
        assert invalid.status_code == 422 and "private-x" not in invalid.text
    duplicate = json.dumps(payload).replace("{", '{"chain":"ethereum",', 1)
    invalid = await client.post(CHECK, headers=signed_headers(duplicate), content=duplicate)
    assert invalid.status_code == 422


@pytest.mark.parametrize(
    ("defect", "reason"),
    [
        ("missing_document", "source_evidence_incomplete"),
        ("mismatched_digest", "source_evidence_incomplete"),
        ("mismatched_observation", "source_evidence_incomplete"),
        ("bad_time", "source_evidence_incomplete"),
        ("future", "source_evidence_incomplete"),
        ("prior_collection", "source_evidence_incomplete"),
        ("source_failure", "source_unavailable"),
        ("community_failure", "community_unavailable"),
        ("incomplete", "incomplete_release"),
        ("missing_source", "invalid_manifest"),
        ("wrong_run", "attempt_mismatch"),
    ],
)
async def test_even_digest_consistent_releases_require_complete_source_records(
    db_session: AsyncSession, defect: str, reason: str
) -> None:
    await publish(db_session, defect=defect)
    result = await health_service.evidence_health(db_session)
    assert result.status == "stop" and result.alert_level == "critical"
    assert not result.source_complete and reason in result.reason_codes


@pytest.mark.noauth
@pytest.mark.parametrize("status", ["failed", "started"])
async def test_latest_attempt_stops_issuance_while_previous_snapshot_is_still_fresh(
    client: AsyncClient,
    db_session: AsyncSession,
    status: str,
) -> None:
    await publish(db_session)
    before = (await client.get(HEALTH)).json()
    db_session.add(
        DailySyncAttempt(
            chain="sepolia",
            run_id="999333",
            started_at=datetime.now(UTC),
            status=status,
        )
    )
    await db_session.commit()
    response = await client.post(CHECK, json=request_for(before))
    assert response.status_code == 503, response.text
    receipt = response.json()
    assert receipt["data_version"] == before["data_version"]
    assert receipt["attempt_status"] == status
    assert receipt["status"] == "stop" and not receipt["source_complete"]
    assert "attempt_" + status in receipt["reason_codes"]
    assert receipt["receipt_digest"] == checksum(
        {k: v for k, v in receipt.items() if k != "receipt_digest"}
    )


@pytest.mark.noauth
async def test_wrong_versions_duplicate_deadline_and_previous_approval_never_survive_refresh(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    await publish(db_session)
    original = (await client.get(HEALTH)).json()
    request = request_for(original)
    for extra, expected in (
        ({"data_version": "b2" * 32}, "data_version_mismatch"),
        ({"policy_version": "b3" * 32}, "policy_version_mismatch"),
        ({"expires_at": original["checked_at"]}, "invalid_issuance_window"),
        ({"expires_at": original["expires_at"]}, "invalid_issuance_window"),
    ):
        response = await client.post(CHECK, json={**request, **extra})
        assert response.status_code == 503 and expected in response.json()["reason_codes"]
    db_session.add(RiskRule(name="unsupported", condition={"other": True}, risk_score_impact=5))
    await db_session.commit()
    changed = await client.post(CHECK, json=request)
    assert changed.status_code == 503 and "unexecutable_rule" in changed.json()["reason_codes"]


@pytest.mark.parametrize(
    ("defect", "reason"),
    [
        ("missing_table", "attempt_unavailable"),
        ("missing_attempt", "attempt_unavailable"),
        ("missing_outbox", "activation_unconfirmed"),
        ("same_time", "attempt_ambiguous"),
        ("bad_version", "attempt_mismatch"),
        ("prepared", "release_in_progress"),
        ("manual_only", "daily_release_overdue"),
    ],
)
async def test_old_databases_and_inconsistent_journals_stop_issuance(
    db_session: AsyncSession, defect: str, reason: str
) -> None:
    await publish(db_session)
    if defect == "missing_table":
        await db_session.execute(
            text("ALTER TABLE daily_sync_attempts RENAME TO unavailable_attempts")
        )
    elif defect == "missing_attempt":
        await db_session.execute(delete(DailySyncAttempt))
    elif defect == "missing_outbox":
        await db_session.execute(delete(DailySyncOutbox))
    elif defect == "same_time":
        await db_session.execute(
            text("""
            INSERT INTO daily_sync_attempts(chain,run_id,started_at,status)
            SELECT chain,'903428',started_at,'failed' FROM daily_sync_attempts
        """)
        )
    elif defect == "manual_only":
        await db_session.execute(update(DailySyncAttempt).values(schedule_day=None))
    elif defect == "bad_version":
        await db_session.execute(update(DailySyncAttempt).values(version="ff" * 32))
    elif defect == "prepared":
        db_session.add(
            DailySyncRelease(chain="sepolia", version="dd" * 32, status="prepared", manifest={})
        )
        await db_session.flush()
    result = await health_service.evidence_health(db_session)
    assert result.status == "stop" and reason in result.reason_codes
    await db_session.rollback()


async def test_schedule_boundary_and_expiry_are_rechecked_in_utc(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = await publish(db_session)
    first = datetime.fromisoformat(data["evidence_at"])
    for offset, status, alert, reason in (
        (timedelta(days=1, microseconds=-1), "current", "warning", None),
        (timedelta(days=1), "stop", "critical", "daily_release_overdue"),
        (timedelta(hours=26), "stop", "critical", "evidence_outside_window"),
    ):
        clock = Mock(wraps=datetime)
        clock.now.return_value = first + offset
        monkeypatch.setattr(health_service, "datetime", clock)
        result = await health_service.evidence_health(db_session)
        assert (result.status, result.alert_level) == (status, alert)
        if reason:
            assert reason in result.reason_codes


async def test_successful_manual_publication_preserves_the_natural_run_requirement(
    db_session: AsyncSession,
) -> None:
    data = await publish(db_session, defect="integrity")
    first = datetime.fromisoformat(data["evidence_at"])
    await db_session.execute(update(DailySyncAttempt).values(schedule_day=None))
    assert (await health_service.evidence_health(db_session)).status == "stop"
    db_session.add(
        DailySyncAttempt(
            chain="sepolia",
            run_id="95000",
            status="published",
            schedule_day=first.date(),
            started_at=first,
            finished_at=first,
            version="b3" * 32,
        )
    )
    actual = first + timedelta(microseconds=1)
    await db_session.execute(
        update(DailySyncAttempt).where(DailySyncAttempt.run_id == RUN_ID).values(started_at=actual)
    )
    # A manual release has fresh observations of its own.
    data["evidence_at"] = actual.isoformat()
    for source in data["sources"].values():
        source["observed_at"] = actual.isoformat()
    data["community"]["observed_at"] = actual.isoformat()
    data["sources"]["ofac"]["integrity"]["observed_at"] = actual.isoformat()
    await db_session.execute(delete(DailySyncOutbox))
    await db_session.execute(update(DailySyncRelease).values(manifest=data, version=checksum(data)))
    db_session.add(DailySyncOutbox(chain="sepolia", version=checksum(data)))
    await db_session.execute(
        update(DailySyncAttempt)
        .where(DailySyncAttempt.run_id == RUN_ID)
        .values(version=checksum(data))
    )
    await db_session.commit()
    result = await health_service.evidence_health(db_session)
    assert (
        result.status == "current"
        and result.attempt_id == hashlib.sha256(RUN_ID.encode()).hexdigest()
    )


@pytest.mark.parametrize("lock", ["release", "policy"])
async def test_issuance_never_observes_a_partially_updated_snapshot(
    db_session: AsyncSession, lock: str
) -> None:
    await publish(db_session)
    sessions = async_sessionmaker(db_session.bind)
    async with sessions.begin() as writer:
        pair = (
            "hashtext('fidesorigin.daily.release'),hashtext('sepolia')"
            if lock == "release"
            else "hashtext('fidesorigin.risk_rules'),hashtext(current_schema())"
        )
        await writer.execute(text(f"SELECT pg_advisory_xact_lock({pair})"))
        result = await health_service.evidence_health(db_session)
        assert result.status == "stop" and "publication_busy" in result.reason_codes
        await db_session.rollback()
    assert (await health_service.evidence_health(db_session)).status == "current"
