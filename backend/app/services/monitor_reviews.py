"""Manual review receipts for an authenticated integration. This service moves no assets."""

from __future__ import annotations

import hmac
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Annotated, Literal, Self
from uuid import UUID, uuid4

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    model_validator,
)
from sqlalchemy import and_, func, select

from app.config import get_settings
from app.core.exceptions import ConflictException, ValidationException
from app.models import DailySyncOutbox, DailySyncRelease, MonitorReviewEvent
from app.services.screening import digest
from app.validators import SUPPORTED_CHAINS

if TYPE_CHECKING:
    from app.services.risk_engine_service import RiskEngineService

_Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
_Credential = Literal["valid", "suspended", "revoked", "unknown"]
_Status = Literal[
    "pending_review",
    "escalated",
    "reviewed",
    "appealed",
    "correction_pending",
    "corrected",
    "notified",
    "closed",
]
_TRANSITIONS: dict[str, tuple[set[str], _Status]] = {
    "review": ({"pending_review", "escalated"}, "reviewed"),
    "escalate": ({"pending_review", "reviewed"}, "escalated"),
    "appeal": ({"pending_review", "escalated", "reviewed", "closed", "notified"}, "appealed"),
    "request_correction": ({"appealed", "reviewed", "escalated"}, "correction_pending"),
    "confirm_correction": ({"correction_pending"}, "corrected"),
    "acknowledge_notice": ({"corrected"}, "notified"),
    "close": ({"reviewed", "notified"}, "closed"),
}


class HolderObservation(BaseModel):
    """A trusted observer supplies a finalized position and a minimal credential assertion."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    finalized: StrictBool
    block_number: StrictInt = Field(ge=0)
    block_hash: str = Field(pattern=r"^0x[0-9a-f]{64}$")
    balance: str = Field(pattern=r"^(0|[1-9][0-9]{0,77})$")
    credential_version: _Digest
    credential_status: _Credential
    credential_checked_at: AwareDatetime
    credential_valid_until: AwareDatetime
    review_due_at: AwareDatetime

    @model_validator(mode="after")
    def check_position(self) -> Self:
        if not self.finalized or self.block_hash == "0x" + "0" * 64 or int(self.balance) >= 2**256:
            raise ValueError("A finalized uint256 position is required")
        return self


class ReviewCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    request_id: UUID
    action: Literal[
        "observe",
        "history",
        "pending",
        "review",
        "escalate",
        "escalate_due",
        "appeal",
        "request_correction",
        "confirm_correction",
        "acknowledge_notice",
        "close",
    ]
    expected_event_id: UUID | None = None
    evidence_digest: _Digest | None = None
    chain: str
    asset: str = Field(pattern=r"^(native|0x[0-9a-fA-F]{40})$")
    address: str = Field(pattern=r"^0x[0-9a-fA-F]{40}$")
    purpose: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    observation: HolderObservation | None = None

    @model_validator(mode="after")
    def validate_scope(self) -> Self:
        if self.chain not in SUPPORTED_CHAINS:
            raise ValueError("Unsupported chain")
        if (self.action == "observe") != (self.observation is not None):
            raise ValueError("Only observations include position data")
        if (self.action in _TRANSITIONS or self.action == "escalate_due") and (
            not self.expected_event_id or not self.evidence_digest
        ):
            raise ValueError("A transition requires the latest event ID and evidence digest")
        return self


class CorrectionNotice(BaseModel):
    """Stable reference to the confirmed correction. No delivery claim."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    notice_id: UUID
    correction_digest: _Digest
    confirmed_at: AwareDatetime


class ReviewReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    case_id: UUID
    event_id: UUID = Field(default_factory=uuid4)
    status: _Status = "pending_review"
    evidence_digest: _Digest | None = None
    triggers: list[str]
    reason_codes: list[str]
    risk_level: str
    decision_digest: _Digest
    data_version: _Digest
    policy_version: _Digest | None
    position_block: int
    position_hash: str
    balance_digest: _Digest
    credential_version: _Digest
    credential_status: _Credential
    credential_checked_at: AwareDatetime
    credential_valid_until: AwareDatetime
    review_due_at: AwareDatetime
    recorded_at: AwareDatetime
    operator_digest: _Digest
    previous_digest: _Digest | None
    # Absent fields must stay absent when re-verifying existing v1 HMACs.
    correction_baseline: _Digest | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    notice: CorrectionNotice | None = Field(default=None, exclude_if=lambda value: value is None)
    overdue_event_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    digest: str = ""
    transaction_authorized: Literal[False] = False

    @property
    def overdue(self) -> bool:
        return self.status != "closed" and self.review_due_at <= datetime.now(UTC)


class MonitorReviews:
    """One tenant's private cursor over the release outbox, independent of other consumers."""

    def __init__(self, engine: RiskEngineService, *, tenant_id: int, operator: str) -> None:
        self.engine = engine
        self.db = engine.db
        if not operator or tenant_id < 1:
            raise ValidationException("Authenticated operator and tenant required")
        secret = get_settings().SECRET_KEY
        if not secret:
            raise ValidationException("Missing monitoring key material")
        self.key = hmac.digest(secret.encode(), f"monitor.v1:{tenant_id}".encode(), "sha256")
        self.operator = self._private_digest(["operator", operator])

    def _private_digest(self, value: object) -> str:
        return hmac.digest(self.key, digest(value).encode(), "sha256").hex()

    def _scope(self, command: ReviewCommand) -> str:
        return self._private_digest(
            [
                command.chain,
                command.asset.lower(),
                command.purpose,
                command.address.lower(),
            ]
        )

    def _verify(self, scope: str, record: dict[str, object]) -> ReviewReceipt:
        receipt = ReviewReceipt.model_validate(record)
        expected = self._private_digest(
            [scope, receipt.model_dump(mode="json", exclude={"digest"})]
        )
        if not hmac.compare_digest(receipt.digest, expected):
            raise ConflictException("Invalid receipt digest")
        return receipt

    async def history(self, command: ReviewCommand, *, limit: int = 100) -> list[ReviewReceipt]:
        scope = self._scope(command)
        limit = max(1, min(limit, 100))
        # Include the predecessor even when a poll or transition needs only
        # the latest event. A truncated chain must not become a valid receipt.
        records = await self.db.scalars(
            select(MonitorReviewEvent.receipt)
            .where(MonitorReviewEvent.scope_id == scope)
            .order_by(MonitorReviewEvent.sequence.desc())
            .limit(limit + 1)
        )
        receipts = [self._verify(scope, record) for record in records]
        if (0 < len(receipts) <= limit and receipts[-1].previous_digest is not None) or any(
            a.previous_digest != b.digest for a, b in zip(receipts, receipts[1:], strict=False)
        ):
            raise ConflictException("Missing receipt in monitoring history")
        return receipts[:limit]

    def _correction_facts(self, receipt: ReviewReceipt) -> str:
        # Bind the case and substantive facts, excluding poll times, event IDs
        # and block progression. Equivalent UTC instants have the same digest.
        return self._private_digest(
            [
                "correction.v1",
                str(receipt.case_id),
                receipt.balance_digest,
                receipt.credential_version,
                receipt.credential_status,
                receipt.credential_valid_until.astimezone(UTC).isoformat(),
                receipt.data_version,
                receipt.policy_version,
                receipt.risk_level,
            ]
        )

    async def _correction_baseline(
        self, command: ReviewCommand, current: ReviewReceipt
    ) -> str | None:
        if current.status != "correction_pending":
            return None
        if current.correction_baseline:
            return current.correction_baseline
        # Never infer a pre-upgrade baseline from the latest change, or
        # borrow one from an earlier appeal in the same case.
        for event in await self.history(command):
            if event.case_id != current.case_id or event.status != "correction_pending":
                break
            if event.triggers == ["request_correction"]:
                return self._correction_facts(event)
        raise ConflictException("Missing correction request")

    async def _notice(
        self, command: ReviewCommand, current: ReviewReceipt
    ) -> CorrectionNotice | None:
        if current.status != "corrected":
            return None
        if current.notice:
            return current.notice
        # An older observation may retain 'corrected' but have no evidence
        # of its own. Only a verified confirmation in this case can supply it.
        for event in await self.history(command):
            if event.case_id != current.case_id or event.status != "corrected":
                break
            if event.triggers == ["confirm_correction"] and event.evidence_digest:
                return CorrectionNotice(
                    notice_id=event.event_id,
                    correction_digest=event.evidence_digest,
                    confirmed_at=event.recorded_at,
                )
        raise ConflictException("Missing correction confirmation")

    async def pending(self, command: ReviewCommand) -> dict[str, object] | None:
        history = await self.history(command, limit=1)
        if not history or history[0].status == "closed":
            return None
        current = history[0]
        notice = await self._notice(command, current)
        overdue = current.overdue
        return {
            **current.model_dump(
                mode="json", include={"case_id", "event_id", "status", "review_due_at"}
            ),
            "receipt_digest": current.digest,
            "notice": notice.model_dump(mode="json") if notice else None,
            "overdue": overdue,
            "escalation_required": overdue and current.overdue_event_id is None,
            "overdue_event_id": str(current.overdue_event_id) if current.overdue_event_id else None,
            "credential_refresh_required": current.credential_status != "valid"
            or not self._fresh(current.credential_checked_at, current.credential_valid_until),
            "transaction_authorized": False,
        }

    async def _active_outbox(self, chain: str) -> str:
        version = await self.db.scalar(
            select(DailySyncOutbox.version)
            .join(
                DailySyncRelease,
                and_(
                    DailySyncRelease.chain == DailySyncOutbox.chain,
                    DailySyncRelease.version == DailySyncOutbox.version,
                ),
            )
            .where(DailySyncRelease.chain == chain, DailySyncRelease.status == "active")
        )
        if version is None:
            raise ConflictException("No confirmed release outbox event for this network")
        return version

    async def record(self, command: ReviewCommand) -> ReviewReceipt:
        scope = self._scope(command)
        await self.db.execute(
            select(
                func.pg_advisory_xact_lock(
                    func.hashtext("fidesorigin.monitor"), func.hashtext(scope)
                )
            )
        )
        request_digest = self._private_digest([command.model_dump(mode="json"), self.operator])
        replay = await self.db.scalar(
            select(MonitorReviewEvent).where(
                MonitorReviewEvent.scope_id == scope,
                MonitorReviewEvent.request_id == command.request_id,
            )
        )
        if replay:
            if not hmac.compare_digest(request_digest, replay.input_digest):
                raise ConflictException("Request ID already used with a different input")
            return self._verify(scope, replay.receipt)
        history = await self.history(command, limit=1)
        previous = history[0] if history else None
        if command.action == "observe":
            receipt = await self._observe(command, previous)
        else:
            receipt = await self._transition(command, previous)
        receipt.digest = self._private_digest(
            [scope, receipt.model_dump(mode="json", exclude={"digest"})]
        )
        self.db.add(
            MonitorReviewEvent(
                scope_id=scope,
                request_id=command.request_id,
                input_digest=request_digest,
                receipt=receipt.model_dump(mode="json"),
            )
        )
        await self.db.flush()
        return receipt

    async def _transition(
        self, command: ReviewCommand, previous: ReviewReceipt | None
    ) -> ReviewReceipt:
        if previous is None or previous.event_id != command.expected_event_id:
            raise ConflictException("Expected the latest review event")
        triggers: list[str] = [command.action]
        if command.action == "escalate_due":
            if not previous.overdue or previous.overdue_event_id is not None:
                raise ConflictException("No outstanding overdue escalation")
            # Escalation must not replace an appeal or the proof of a correction.
            status = previous.status
            if status in {"pending_review", "reviewed"}:
                status = "escalated"
            elif status == "correction_pending":
                triggers = [*previous.triggers, command.action]
        else:
            transition = _TRANSITIONS.get(command.action)
            if not transition or previous.status not in transition[0]:
                raise ConflictException("Invalid review transition")
            status = transition[1]
        baseline = await self._correction_baseline(command, previous)
        if command.action == "request_correction":
            baseline = self._correction_facts(previous)
        elif command.action == "confirm_correction":
            if not baseline or hmac.compare_digest(baseline, self._correction_facts(previous)):
                raise ConflictException("A correction requires updated evidence")
            baseline = None
        if command.action in {"review", "confirm_correction", "close"}:
            await self._check_current(command, previous)
        event_id, now = uuid4(), datetime.now(UTC)
        notice = await self._notice(command, previous)
        if command.action == "confirm_correction" and command.evidence_digest:
            notice = CorrectionNotice(
                notice_id=event_id, correction_digest=command.evidence_digest, confirmed_at=now
            )
        overdue_event_id = previous.overdue_event_id
        if command.action in {"escalate", "escalate_due"} and previous.overdue:
            overdue_event_id = overdue_event_id or event_id
        return previous.model_copy(
            update={
                "event_id": event_id,
                "correction_baseline": baseline,
                "notice": notice,
                "previous_digest": previous.digest,
                "status": status,
                "overdue_event_id": overdue_event_id,
                "operator_digest": self.operator,
                "triggers": triggers,
                "recorded_at": now,
                "evidence_digest": command.evidence_digest,
            }
        )

    async def _check_current(self, command: ReviewCommand, previous: ReviewReceipt) -> None:
        if previous.reason_codes or not self._fresh(
            previous.credential_checked_at, previous.credential_valid_until
        ):
            raise ConflictException("Unresolved review or stale credential")
        _, _, _, current = await self.engine.screen_address(
            command.address,
            command.chain,
            asset=command.asset.lower(),
            force_refresh=True,
            principal=self._scope(command),
            read_only=True,
        )
        if (
            current.action != "allow"
            or current.policy_version != previous.policy_version
            or current.data_version != previous.data_version
            or await self._active_outbox(command.chain) != previous.data_version
            # The registry read and final outbox check can span either deadline.
            or not self._fresh(previous.credential_checked_at, previous.credential_valid_until)
            or not current.expires_at
            or datetime.now(UTC) >= current.expires_at
        ):
            raise ConflictException("Screening changed. A new observation is required for review")

    @staticmethod
    def _fresh(checked: datetime, valid_until: datetime) -> bool:
        limit = timedelta(seconds=get_settings().MONITOR_CREDENTIAL_MAX_AGE_SECONDS)
        return checked <= datetime.now(UTC) < min(checked + limit, valid_until)

    async def _observe(
        self, command: ReviewCommand, previous: ReviewReceipt | None
    ) -> ReviewReceipt:
        observation = command.observation
        if observation is None:
            raise ValidationException("A position observation is required")
        version = await self._active_outbox(command.chain)
        balance = self._private_digest([self._scope(command), observation.balance])
        if observation.credential_checked_at > datetime.now(UTC):
            raise ValidationException("Future credential status")
        if previous and (
            previous.position_block > observation.block_number
            or (
                previous.position_block == observation.block_number
                and (
                    previous.position_hash != observation.block_hash
                    or previous.balance_digest != balance
                )
            )
            or previous.credential_checked_at > observation.credential_checked_at
            or (
                previous.credential_checked_at == observation.credential_checked_at
                and (
                    previous.credential_version != observation.credential_version
                    or previous.credential_status != observation.credential_status
                    or previous.credential_valid_until != observation.credential_valid_until
                )
            )
        ):
            raise ConflictException(
                "Observation is older than, or conflicts with, the latest receipt"
            )
        _, level, _, decision = await self.engine.screen_address(
            command.address,
            command.chain,
            asset=command.asset.lower(),
            force_refresh=True,
            principal=self._scope(command),
            read_only=True,
        )
        if version != decision.data_version or version != await self._active_outbox(command.chain):
            raise ConflictException("Release changed or its manifest could not be verified")
        triggers = ["new_holder"] if previous is None else []
        if previous:
            if previous.balance_digest != balance:
                triggers.append("balance_changed")
            if (
                previous.credential_version != observation.credential_version
                or previous.credential_status != observation.credential_status
                or previous.credential_valid_until != observation.credential_valid_until
            ):
                triggers.append("credential_changed")
            if previous.data_version != version:
                triggers.append("release_changed")
            if previous.policy_version != decision.policy_version:
                triggers.append("policy_changed")
            if previous.risk_level != level.value:
                triggers.append("risk_changed")
        now = datetime.now(UTC)
        reasons = list(decision.reason_codes)
        if decision.action != "allow":
            reasons.append("screening_requires_review")
        if observation.credential_status != "valid":
            reasons.append("credential_" + observation.credential_status)
        if not self._fresh(observation.credential_checked_at, observation.credential_valid_until):
            reasons.append("credential_outside_window")
        open_case = previous if previous and previous.status != "closed" else None
        return ReviewReceipt(
            case_id=open_case.case_id if open_case else uuid4(),
            correction_baseline=await self._correction_baseline(command, open_case)
            if open_case
            else None,
            notice=await self._notice(command, open_case) if open_case else None,
            overdue_event_id=open_case.overdue_event_id if open_case else None,
            status=open_case.status
            if open_case
            and open_case.status
            in {
                "escalated",
                "appealed",
                "correction_pending",
                "corrected",
            }
            else "pending_review",
            recorded_at=now,
            operator_digest=self.operator,
            previous_digest=previous.digest if previous else None,
            triggers=triggers or ["periodic_review"],
            reason_codes=reasons,
            risk_level=level.value,
            decision_digest=decision.decision_digest,
            data_version=version,
            policy_version=decision.policy_version,
            balance_digest=balance,
            position_block=observation.block_number,
            position_hash=observation.block_hash,
            credential_version=observation.credential_version,
            credential_status=observation.credential_status,
            credential_checked_at=observation.credential_checked_at,
            credential_valid_until=observation.credential_valid_until,
            review_due_at=min(observation.review_due_at, open_case.review_due_at)
            if open_case
            else observation.review_due_at,
        )
