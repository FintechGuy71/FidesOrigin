"""Rules that the production scoring engine can evaluate without ignored clauses."""

from __future__ import annotations

from decimal import Decimal

from app.core.exceptions import ValidationException

# These factor names identify evidence independently of any published rule.
RESERVED_SIGNAL_NAMES = frozenset({"registry_risk_signal", "database_risk_signal"})

_THRESHOLDS = {
    "reported_address": "min_reports",
    "high_frequency_transactions": "max_transactions_per_hour",
    "new_address": "min_days",
    "large_amount_transfer": "threshold_eth",
}


def executable_condition(name: str, condition: object) -> bool:
    if name in RESERVED_SIGNAL_NAMES or not isinstance(condition, dict):
        return False
    if name in {"sanctioned_list", "scam_list"}:
        return not condition
    key = _THRESHOLDS.get(name)
    if key is None:
        return set(condition) == {"always_apply"} and condition["always_apply"] is True
    if not condition:
        return True  # The built-in default applies.
    if set(condition) != {key}:
        return False
    value = condition[key]
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    if key == "min_reports" and not isinstance(value, int):
        return False
    return bool(1e-18 <= value <= 10**18)


def require_executable(
    name: str,
    condition: object,
    weight: Decimal | float | None,
    impact: Decimal | float | None,
) -> None:
    # Both columns use NUMERIC(5,2). Reject no-op and silently rounded scores.
    if not executable_condition(name, condition):
        raise ValidationException("Rule condition is not executable", field="condition")
    for field, number, limit in (("risk_weight", weight, 1), ("risk_score_impact", impact, 100)):
        value = Decimal(str(number)) if number is not None else Decimal(0)
        if (
            not value.is_finite()
            or not 0 < value <= limit
            or value != value.quantize(Decimal("0.01"))
        ):
            raise ValidationException(
                f"An executable rule requires positive {field} with at most two decimals",
                field=field,
            )
