"""Versioned, read-only screening. No result is a transferable permission."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Literal

from app.core.exceptions import ValidationException
from app.policy import RESERVED_SIGNAL_NAMES, require_executable
from app.repositories.rule_repository import RuleRepository
from app.schemas import ScreeningDecision, ScreeningEvidence
from app.validators import validate_address

if TYPE_CHECKING:
    from app.models import RiskRule
    from app.schemas import RiskFactor

HISTORICAL_REASON = "scam_sniffer_historical"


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
    ofac_scoped: bool = False

    @classmethod
    def from_active(cls, rows: list[RiskRule]) -> ScreeningPolicy:
        rules = rows[: RuleRepository.MAX_ACTIVE_RULES]
        issues = []
        if len(rows) > RuleRepository.MAX_ACTIVE_RULES:
            issues.append("rules_truncated")
        rule_names = {r.name for r in rules}
        if not {"sanctioned_list", "scam_list"}.issubset(rule_names):
            issues.append("missing_required_rules")
        definitions = []
        ofac_scoped = False
        for rule in rules:
            # This one stored condition has an explicit source check below.
            # Publication remains strict and the original JSON is still hashed.
            scoped = rule.name == "sanctioned_list" and rule.condition == {"source": "OFAC SDN"}
            ofac_scoped |= scoped
            try:
                require_executable(
                    rule.name,
                    {} if scoped else rule.condition,
                    rule.risk_weight,
                    rule.risk_score_impact,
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
        # No attestation or score cache for a truncated or ambiguous policy.
        # A cached custom score with a reserved name could mimic source evidence.
        version = (
            None
            if "rules_truncated" in issues or rule_names & RESERVED_SIGNAL_NAMES
            else digest(
                {
                    "engine": "screening.v1",
                    "community_scope": "historical_only",
                    "rules": definitions,
                    "high": 80,
                    "critical": 95,
                }
            )
        )
        return cls(rules, version, issues, ofac_scoped)

    @staticmethod
    def _covers_ofac(chain: str, evidence: ScreeningEvidence, now: datetime) -> bool:
        return (
            chain == "sepolia"
            and evidence.quality == "valid"
            and "ofac" in evidence.covered_sources
            and bool(evidence.data_version and evidence.root and evidence.block_hash)
            and evidence.block_number is not None
            and evidence.registry_read_at is not None
            and evidence.evidence_at is not None
            and evidence.expires_at is not None
            and evidence.evidence_at <= now < evidence.expires_at
        )

    def sanction_factor(self, chain: str, evidence: ScreeningEvidence, now: datetime) -> str:
        """A risk flag can still prevent clearance without proving OFAC attribution."""
        if not self.ofac_scoped or (
            evidence.list_status == "match"
            and evidence.registry_flag is True
            and "ofac" in evidence.sources
            and self._covers_ofac(chain, evidence, now)
        ):
            return "sanctioned_list"
        if evidence.registry_flag is None:
            return "database_risk_signal"
        return "registry_risk_signal"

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
        historical = evidence.community_listed is True or HISTORICAL_REASON in evidence.reason_codes
        if evidence.expires_at and now >= evidence.expires_at and evidence.quality != "stale":
            evidence.quality = "stale"
            evidence.list_status = "unknown"
            evidence.community_listed = None
            evidence.reason_codes.append("evidence_outside_window")
        if (
            self.ofac_scoped
            and evidence.list_status == "no_match"
            and (
                not self._covers_ofac(chain, evidence, now)
                or evidence.registry_flag is not False
                or evidence.sources
            )
        ):
            evidence.quality = "unavailable"
            evidence.list_status = "unknown"
            evidence.reason_codes.append("ofac_coverage_unavailable")
        if evidence.quality != "valid" or self.issues:
            evidence.degraded = True
        reasons = [*evidence.reason_codes, *self.issues]
        if historical and HISTORICAL_REASON not in reasons:
            reasons.append(HISTORICAL_REASON)
        # A snapshot may expire while writing the score. Recheck attribution
        # before emitting factors, rule IDs and the digest, including on cache hits.
        source_factor = self.sanction_factor(chain, evidence, now)
        for factor in factors:
            if factor.name == "sanctioned_list":
                factor.name = source_factor
        matched_names = {f.name for f in factors}
        matched_rules = matched_names - RESERVED_SIGNAL_NAMES
        if source_factor == "registry_risk_signal" and source_factor in matched_names:
            reasons.append("registry_risk_signal")
        if source_factor in matched_names and evidence.registry_flag is None:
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
            if matched_names:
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
                or historical
                or bool(
                    matched_names.intersection({"reported_address", "scam_list", source_factor})
                )
            ),
            triggered_rule_ids=[r.id for r in self.rules if r.name in matched_rules],
            risk_score=str(score),
            evaluated_at=evaluated_at,
            read_at=now,
        )
        decision.decision_digest = digest(
            decision.model_dump(mode="json", exclude={"decision_digest"})
        )
        return decision
