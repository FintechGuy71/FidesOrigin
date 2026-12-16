"""Versioned, read-only screening. No result is a transferable permission."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Literal

from app.core.exceptions import ValidationException
from app.policy import require_executable
from app.repositories.rule_repository import RuleRepository
from app.schemas import ScreeningDecision, ScreeningEvidence
from app.validators import validate_address

if TYPE_CHECKING:
    from app.models import RiskRule
    from app.schemas import RiskFactor


def digest(value: object) -> str:
    payload = json.dumps(
        value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def validate_asset(
    chain: str | None, operation: Literal["screen", "transfer"], asset: str | None
) -> str | None:
    if operation == "transfer" and (chain is None or asset is None):
        raise ValidationException("A transfer screening requires an explicit chain and asset")
    if asset is None or asset == "native":
        return asset
    return validate_address(asset, chain or "ethereum")


@dataclass(frozen=True)
class ScreeningPolicy:
    rules: list[RiskRule]
    version: str | None
    issues: list[str]

    @classmethod
    def from_active(cls, rows: list[RiskRule]) -> ScreeningPolicy:
        rules = rows[: RuleRepository.MAX_ACTIVE_RULES]
        issues = []
        if len(rows) > RuleRepository.MAX_ACTIVE_RULES:
            issues.append("rules_truncated")
        if not {"sanctioned_list", "scam_list"}.issubset({r.name for r in rules}):
            issues.append("missing_required_rules")
        definitions = []
        for rule in rules:
            try:
                require_executable(
                    rule.name, rule.condition, rule.risk_weight, rule.risk_score_impact
                )
            except ValidationException:
                if "unexecutable_rule" not in issues:
                    issues.append("unexecutable_rule")
            definitions.append(
                {
                    "id": rule.id,
                    "name": rule.name,
                    "type": rule.rule_type,
                    "condition": rule.condition,
                    "priority": rule.priority,
                    "weight": str(rule.risk_weight),
                    "impact": str(rule.risk_score_impact),
                }
            )
        # An incomplete window cannot attest to a full policy.
        version = (
            None
            if "rules_truncated" in issues
            else digest(
                {
                    "engine": "screening.v1",
                    "rules": definitions,
                    "high": 80,
                    "critical": 95,
                }
            )
        )
        return cls(rules, version, issues)

    def decide(
        self,
        address: str,
        chain: str,
        asset: str | None,
        operation: Literal["screen", "transfer"],
        evidence: ScreeningEvidence,
        score: float,
        factors: list[RiskFactor],
        evaluated_at: datetime,
    ) -> ScreeningDecision:
        now = datetime.now(UTC)
        if evidence.expires_at and now >= evidence.expires_at and evidence.quality != "stale":
            evidence.quality = "stale"
            evidence.list_status = "unknown"
            evidence.community_listed = None
            evidence.reason_codes.append("evidence_outside_window")
        if evidence.quality != "valid" or self.issues:
            evidence.degraded = True
        reasons = [*evidence.reason_codes, *self.issues]
        matched_names = {f.name for f in factors}
        if "sanctioned_list" in matched_names and evidence.registry_flag is None:
            reasons.append("database_tag_fallback")
            evidence.degraded = True
        action: Literal["block", "review", "allow"] = "review"
        if evidence.list_status == "match" or evidence.registry_flag is True:
            action = "block"
        elif score >= 80:
            reasons.append("high_risk_score")
            action = "block"
        elif operation == "transfer":
            reasons.append("transfer_policy_not_attested")
        elif not reasons and evidence.list_status == "no_match" and evidence.quality == "valid":
            if matched_names or evidence.community_listed is True:
                reasons.append("risk_signals")
            else:
                action = "allow"
        decision = ScreeningDecision(
            **evidence.model_dump(exclude={"reason_codes"}),
            address=address,
            chain=chain,
            asset=asset,
            operation=operation,
            action=action,
            reason_codes=reasons,
            policy_version=self.version,
            known_address=(
                evidence.registry_flag is True
                or evidence.community_listed is True
                or bool(
                    matched_names.intersection({"reported_address", "scam_list", "sanctioned_list"})
                )
            ),
            triggered_rule_ids=[r.id for r in self.rules if r.name in matched_names],
            risk_score=str(score),
            evaluated_at=evaluated_at,
            read_at=now,
        )
        decision.decision_digest = digest(
            decision.model_dump(mode="json", exclude={"decision_digest"})
        )
        return decision
