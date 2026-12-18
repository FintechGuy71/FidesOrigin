"""Share only conflict markers between workers that verify the same Sepolia block."""

from __future__ import annotations

import asyncio
import hmac
import math
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from app.config import get_settings
from app.core.logging import get_logger

if TYPE_CHECKING:
    from app.schemas import ScreeningEvidence
    from app.services.cache_service import CacheService

logger = get_logger(__name__)


def _deny_clearance(evidence: ScreeningEvidence, *, conflict: bool) -> None:
    # Keep any affirmative registry flag. Neither a marker nor a store error
    # creates an attribution, raises a score or erases a reason to block.
    evidence.quality = "conflict" if conflict else "unavailable"
    evidence.list_status = "unknown"
    evidence.degraded = True
    reason = "registry_conflict" if conflict else "registry_conflict_check_unavailable"
    if reason not in evidence.reason_codes:
        evidence.reason_codes.append(reason)


async def check_registry_conflicts(
    cache: CacheService, chain: str, observations: dict[str, ScreeningEvidence]
) -> None:
    """Record a disagreement or look for one in a single bounded Redis round trip."""
    if chain != "sepolia" or not observations:
        return
    settings = get_settings()
    now = datetime.now(UTC)
    checks: list[tuple[str, ScreeningEvidence, bool]] = []
    for address, evidence in observations.items():
        conflict = evidence.quality == "conflict" and "registry_conflict" in evidence.reason_codes
        if (
            (not conflict and evidence.quality != "valid")
            or not evidence.block_hash
            or not evidence.expires_at
            or now >= evidence.expires_at
        ):
            continue
        scope = "|".join(
            (
                "registry-conflict.v1",
                chain,
                settings.RISK_REGISTRY_ADDRESS.lower(),
                evidence.block_hash.lower(),
                address.lower(),
            )
        )
        token = hmac.digest(settings.SECRET_KEY.encode(), scope.encode(), "sha256").hex()
        checks.append((f"fides:registry-conflict:v1:{token}", evidence, conflict))
    if not checks:
        return

    try:
        # No L1 negative caching. One command per address, no clean-read writes.
        async with asyncio.timeout(1), cache.redis.pipeline(transaction=False) as pipe:
            for key, evidence, conflict in checks:
                if conflict:
                    assert evidence.expires_at is not None
                    pipe.set(key, "1", exat=math.ceil(evidence.expires_at.timestamp()))
                else:
                    pipe.get(key)
            replies = await pipe.execute()
        if len(replies) != len(checks):
            raise ValueError("Incomplete conflict checks")
        for (_, evidence, conflict), value in zip(checks, replies, strict=True):
            if conflict and value is not True:
                raise ValueError("Conflict marker not persisted")
            if not conflict and value is not None:
                _deny_clearance(evidence, conflict=True)
    except Exception as exc:
        logger.warning("registry_conflict_store_unavailable", category=type(exc).__name__)
        for _, evidence, _ in checks:
            if evidence.quality == "valid":
                _deny_clearance(evidence, conflict=False)
