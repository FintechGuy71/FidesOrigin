"""Read-only checks of persisted collection, publication and policy evidence."""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import Text, cast, func, select

from app.core.exceptions import ConflictException
from app.core.logging import get_logger
from app.models import DailySyncAttempt, DailySyncOutbox
from app.repositories.rule_repository import RuleRepository
from app.services.daily_evidence import DailyEvidence
from app.services.screening import ScreeningPolicy, digest

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

logger = get_logger(__name__)
_Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
_WINDOW = timedelta(hours=26)
_VERIFIED_SOURCES = {
    "ofac": "recorded",
    "hmt": "recorded",
    "openSanctions": "recorded",
    "community": "historical_only",
}


class IssuanceCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chain: Literal["sepolia"]
    challenge_digest: _Digest
    data_version: _Digest
    policy_version: _Digest
    expires_at: AwareDatetime

    @field_validator("challenge_digest", "data_version", "policy_version")
    @classmethod
    def nonzero(cls, value: str) -> str:
        if value == "0" * 64:
            raise ValueError("Empty digest")
        return value

    @field_validator("expires_at", mode="before")
    @classmethod
    def utc_expiry(cls, value: object) -> datetime:
        return _utc(value)


def _utc(value: object) -> datetime:
    if not isinstance(value, str) or not re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|\+00:00)",
        value,
    ):
        raise ValueError("Expected UTC timestamp")
    return datetime.fromisoformat(value)


class EvidenceState(BaseModel):
    chain: Literal["sepolia"] = "sepolia"
    status: Literal["current", "stop"] = "stop"
    checked_at: AwareDatetime
    next_sync_at: AwareDatetime
    evidence_at: AwareDatetime | None = None
    expires_at: AwareDatetime | None = None
    data_version: _Digest | None = None
    policy_version: _Digest | None = None
    block_hash: str | None = None
    root: str | None = None
    attempt_id: _Digest | None = None
    attempt_status: Literal["started", "published", "failed"] | None = None
    attempt_finished_at: AwareDatetime | None = None
    source_complete: bool = False
    reason_codes: list[str]
    transaction_authorized: Literal[False] = False


class IssuanceReceipt(EvidenceState):
    schema_version: Literal["issuance-check.v1"] = "issuance-check.v1"
    challenge_digest: _Digest
    requested_expires_at: AwareDatetime
    receipt_digest: str = ""


class EvidenceHealth(EvidenceState):
    schema_version: Literal["evidence-health.v1"] = "evidence-health.v1"
    alert_level: Literal["normal", "warning", "critical"] = "critical"
    evidence_age_seconds: int | None = None
    publication_delay_seconds: int | None = None
    source_status: dict[str, str] = Field(default_factory=dict)
    receipt_digest: str = ""


def _next_sync(now: datetime) -> datetime:
    scheduled = now.replace(hour=7, minute=17, second=0, microsecond=0)
    return scheduled if now < scheduled else scheduled + timedelta(days=1)


def _source_status(daily: DailyEvidence, latest: DailySyncAttempt | None) -> dict[str, str]:
    manifest = daily.manifest
    if not manifest:
        return {}
    results = {}
    for name, verified_status in _VERIFIED_SOURCES.items():
        source = manifest.sources.get(name)
        if source is not None:
            if not source.healthy:
                results[name] = "unhealthy"
                continue
            checksum = source.document_sha256
            if (
                not isinstance(checksum, str)
                or not re.fullmatch("[a-f0-9]{64}", checksum)
                or checksum == "0" * 64
            ):
                results[name] = "invalid_document_digest"
                continue
            integrity = source.integrity
            if integrity is not None and (
                not isinstance(integrity, dict)
                or integrity.get("document_sha256") != checksum
                or integrity.get("observed_at") != source.observed_at
            ):
                results[name] = "inconsistent_record"
                continue
        elif daily.community is None:
            results[name] = "unavailable"
            continue
        try:
            observed = _utc(source.observed_at if source else daily.community_observed_at)
            if not latest or observed < latest.started_at:
                results[name] = "prior_attempt"
                continue
            if observed > manifest.evidence_at or manifest.expires_at - observed > _WINDOW:
                raise ValueError("Invalid observation window")
        except ValueError:
            results[name] = "invalid_observation"
            continue
        results[name] = verified_status
    return results


async def _attempts(db: AsyncSession) -> tuple[list[DailySyncAttempt], DailySyncAttempt | None]:
    if not await db.scalar(select(cast(func.to_regclass("daily_sync_attempts"), Text))):
        return [], None
    query = (
        select(DailySyncAttempt)
        .where(DailySyncAttempt.chain == "sepolia")
        .execution_options(populate_existing=True)
    )
    latest = await db.scalars(query.order_by(DailySyncAttempt.started_at.desc()).limit(2))
    natural = await db.scalar(
        query.where(DailySyncAttempt.schedule_day.is_not(None))
        .order_by(DailySyncAttempt.schedule_day.desc())
        .limit(1)
    )
    return list(latest), natural


def _published(attempt: DailySyncAttempt, now: datetime) -> bool:
    return (
        attempt.status == "published"
        and attempt.finished_at is not None
        and attempt.started_at <= attempt.finished_at <= now
        and bool(re.fullmatch("[0-9]+", attempt.run_id))
        and bool(re.fullmatch("[a-f0-9]{64}", attempt.version or ""))
    )


async def _read(db: AsyncSession) -> EvidenceHealth:
    daily = await DailyEvidence.load(db, "sepolia")
    await daily.lock_projection(db, "sepolia")
    rules = RuleRepository(db)
    await rules.lock_for_screening()
    policy = ScreeningPolicy.from_active(await rules.get_active_rules(include_overflow=True))
    base = daily.base
    outbox = (
        await db.scalar(
            select(DailySyncOutbox.version).where(
                DailySyncOutbox.chain == "sepolia", DailySyncOutbox.version == base.data_version
            )
        )
        if base.data_version
        else None
    )
    rows, natural = await _attempts(db)
    latest = rows[0] if rows else None
    now = datetime.now(UTC)
    next_sync = _next_sync(now)
    scheduled = next_sync - timedelta(days=1)
    reasons = list(base.reason_codes)
    sources = _source_status(daily, latest)
    if sources != _VERIFIED_SOURCES:
        reasons.append("source_evidence_incomplete")
    if not base.evidence_at or not base.expires_at or not base.evidence_at <= now < base.expires_at:
        reasons.append("evidence_outside_window")
    if (
        not outbox
        or not daily.activated_at
        or not base.evidence_at
        or not base.evidence_at <= daily.activated_at <= now
    ):
        reasons.append("activation_unconfirmed")
    if (
        not natural
        or natural.schedule_day != scheduled.date()
        or natural.started_at < scheduled
        or not _published(natural, now)
    ):
        reasons.append("daily_release_overdue")
    if not latest:
        reasons.append("attempt_unavailable")
    elif len(rows) > 1 and latest.started_at == rows[1].started_at:
        reasons.append("attempt_ambiguous")
    elif latest.status in {"started", "failed"}:
        reasons.append("attempt_" + latest.status)
    elif (
        not _published(latest, now)
        or not daily.manifest
        or daily.manifest.run_id != latest.run_id
        or latest.version != base.data_version
        or not daily.activated_at
        or not latest.finished_at
        or not latest.started_at <= daily.activated_at <= latest.finished_at
    ):
        reasons.append("attempt_mismatch")
    source_complete = not reasons and daily.confirmed is not None
    reasons.extend(policy.issues)
    if not policy.version:
        reasons.append("policy_unavailable")
    result = EvidenceHealth(
        checked_at=now,
        next_sync_at=next_sync,
        evidence_at=base.evidence_at,
        expires_at=base.expires_at,
        data_version=base.data_version,
        policy_version=policy.version,
        block_hash=base.block_hash,
        root=base.root,
        attempt_id=hashlib.sha256(latest.run_id.encode()).hexdigest() if latest else None,
        attempt_status=latest.status if latest else None,
        attempt_finished_at=latest.finished_at if latest else None,
        source_complete=source_complete,
        reason_codes=reasons,
        source_status=sources,
    )
    if base.evidence_at and base.evidence_at <= now:
        result.evidence_age_seconds = int((now - base.evidence_at).total_seconds())
        if daily.activated_at and base.evidence_at <= daily.activated_at <= now:
            result.publication_delay_seconds = int(
                (daily.activated_at - base.evidence_at).total_seconds()
            )
    if source_complete and not reasons and base.expires_at:
        result.status = "current"
        remaining = min(base.expires_at, next_sync) - now
        result.alert_level = "warning" if remaining <= timedelta(hours=1) else "normal"
    return result


async def evidence_health(db: AsyncSession) -> EvidenceHealth:
    try:
        snapshot = await _read(db)
    except Exception as exc:
        now = datetime.now(UTC)
        reason = (
            "publication_busy" if isinstance(exc, ConflictException) else "evidence_unavailable"
        )
        snapshot = EvidenceHealth(
            checked_at=now, next_sync_at=_next_sync(now), reason_codes=[reason]
        )
    if snapshot.alert_level != "normal":
        logger.warning(
            "daily_evidence_alert",
            severity=snapshot.alert_level,
            reasons=snapshot.reason_codes or ["window_closing"],
        )
    snapshot.receipt_digest = digest(snapshot.model_dump(mode="json", exclude={"receipt_digest"}))
    return snapshot


async def check_issuance(db: AsyncSession, request: IssuanceCheck) -> IssuanceReceipt:
    health = await evidence_health(db)
    result = IssuanceReceipt(
        **health.model_dump(include=set(EvidenceState.model_fields)),
        challenge_digest=request.challenge_digest,
        requested_expires_at=request.expires_at,
    )
    if request.data_version != result.data_version:
        result.reason_codes.append("data_version_mismatch")
    if request.policy_version != result.policy_version:
        result.reason_codes.append("policy_version_mismatch")
    if not result.expires_at or not result.checked_at < request.expires_at <= min(
        result.expires_at, result.next_sync_at
    ):
        result.reason_codes.append("invalid_issuance_window")
    if result.reason_codes or not result.source_complete:
        result.status = "stop"
    result.receipt_digest = digest(result.model_dump(mode="json", exclude={"receipt_digest"}))
    return result
