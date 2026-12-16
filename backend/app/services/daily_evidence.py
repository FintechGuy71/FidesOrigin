"""Validate one activated daily release, then read each address at its block hash."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Annotated, Literal

from pydantic import AwareDatetime, BaseModel, Field, StrictBool, StrictInt
from sqlalchemy import Text, cast, func, select
from sqlalchemy.orm import aliased, defer

from app.models import DailySyncRelease
from app.schemas import ScreeningEvidence
from app.services.chain_registry_service import (
    ChainRegistryUnavailableError,
    chain_registry_service,
)
from app.services.screening import digest

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

_SOURCES = {"ofac": "official", "hmt": "official", "openSanctions": "aggregator"}
_Address = Annotated[str, Field(pattern=r"^0x[0-9a-f]{40}$")]


class _Source(BaseModel):
    authority: str
    healthy: StrictBool
    count: StrictInt
    digest: str


class _Member(BaseModel):
    sources: list[str] = Field(min_length=1)
    score: StrictInt = Field(ge=0, le=100)
    tier: StrictInt = Field(ge=0, le=4)
    review: StrictBool


class _Manifest(BaseModel):
    format_id: Literal["fidesorigin.daily.v1"] = Field(alias="schema")
    chain: Literal["sepolia"]
    chain_id: Literal[11155111]
    evidence_at: AwareDatetime
    expires_at: AwareDatetime
    root: str = Field(pattern=r"^0x[0-9a-fA-F]{64}$")
    complete: StrictBool
    sources: dict[str, _Source]
    members: dict[_Address, _Member] = Field(min_length=1)
    pending_removals: list[_Address]
    removed: list[_Address]
    review_candidates: list[_Address]
    risk_only: list[_Address]

    def validate_scope(self) -> None:
        interval = self.expires_at - self.evidence_at
        if int(self.root, 16) == 0 or not timedelta(0) < interval <= timedelta(hours=26):
            raise ValueError("invalid evidence window or root")
        addresses = [*self.members, *self.pending_removals, *self.removed, *self.review_candidates]
        if len(set(addresses)) != len(addresses) or "0x" + "0" * 40 in addresses:
            raise ValueError("ambiguous member")
        if set(self.sources) != set(_SOURCES):
            raise ValueError("source coverage")
        indexed: dict[str, list[str]] = {source: [] for source in _SOURCES}
        for address, member in self.members.items():
            if not set(member.sources).issubset(_SOURCES):
                raise ValueError("unrecognized source")
            for source_id in member.sources:
                indexed[source_id].append(address)
        indexed["openSanctions"].extend(self.review_candidates)
        for name, source in self.sources.items():
            rows = sorted(indexed[name])
            if (
                source.authority != _SOURCES[name]
                or not rows
                or source.count != len(rows)
                or source.digest != digest(rows)
            ):
                raise ValueError("invalid source membership digest")


@dataclass(frozen=True)
class DailyEvidence:
    base: ScreeningEvidence
    manifest: _Manifest | None = None

    @classmethod
    async def load(cls, db: AsyncSession, chain: str) -> DailyEvidence:
        if chain != "sepolia":
            return cls(ScreeningEvidence(reason_codes=["chain_not_covered"]))
        # Older databases can serve the compatibility path without journal tables.
        table = await db.scalar(select(cast(func.to_regclass("daily_sync_releases"), Text)))
        if not isinstance(table, str):
            return cls(ScreeningEvidence(reason_codes=["no_confirmed_version"]))
        next_release = aliased(DailySyncRelease)
        preparing = (
            select(next_release.version)
            .where(
                next_release.chain == chain,
                next_release.status == "prepared",
            )
            .exists()
        )
        result = await db.execute(
            select(DailySyncRelease, preparing)
            .options(defer(DailySyncRelease.journal))
            .where(DailySyncRelease.chain == chain, DailySyncRelease.status == "active")
            .execution_options(populate_existing=True)
        )
        row = result.one_or_none()
        if row is None:
            return cls(ScreeningEvidence(reason_codes=["no_confirmed_version"]))
        release, pending = row
        try:
            if (
                release.version != digest(release.manifest)
                or release.activated_at is None
                or release.block_number is None
                or not re.fullmatch(r"0x[0-9a-fA-F]{64}", release.block_hash or "")
            ):
                raise ValueError("unconfirmed manifest")
            manifest = _Manifest.model_validate(release.manifest)
            manifest.validate_scope()
        except (ValueError, TypeError, OverflowError):
            return cls(
                ScreeningEvidence(
                    quality="conflict", degraded=True, reason_codes=["invalid_manifest"]
                )
            )
        evidence = ScreeningEvidence(
            data_version=release.version,
            evidence_at=manifest.evidence_at,
            expires_at=manifest.expires_at,
            block_number=release.block_number,
            block_hash=release.block_hash,
            root=manifest.root,
            covered_sources=sorted(
                name for name, source in manifest.sources.items() if source.healthy
            ),
            quality="valid",
        )
        if pending:
            evidence.reason_codes.append("release_in_progress")
        if len(evidence.covered_sources) != len(_SOURCES):
            evidence.reason_codes.append("source_unavailable")
        if not manifest.complete or manifest.pending_removals:
            evidence.reason_codes.append("incomplete_release")
        if evidence.reason_codes:
            evidence.quality = "unavailable"
            evidence.degraded = True
        return cls(evidence, manifest)

    async def for_address(
        self,
        address: str,
        chain: str,
        *,
        read_registry: bool,
        refresh: bool,
    ) -> ScreeningEvidence:
        evidence = self.base.model_copy(deep=True)
        if chain != "sepolia":
            return evidence
        if read_registry or self.manifest is not None:
            try:
                (
                    evidence.registry_flag,
                    evidence.registry_read_at,
                ) = await chain_registry_service.observe(
                    address,
                    chain,
                    block_hash=evidence.block_hash,
                    refresh=refresh,
                )
            except ChainRegistryUnavailableError:
                evidence.reason_codes.append("rpc_unavailable")
            else:
                if evidence.registry_flag is None:
                    evidence.reason_codes.append("registry_disabled")
            if evidence.registry_flag is None:
                evidence.degraded = True
                if evidence.quality == "valid":
                    evidence.quality = "unavailable"
        if self.manifest is None:
            return evidence

        manifest = self.manifest
        member = manifest.members.get(address)
        evidence.community_listed = address in manifest.risk_only
        if member is not None:
            evidence.sources = sorted(member.sources)
        if not manifest.evidence_at <= datetime.now(UTC) < manifest.expires_at:
            evidence.quality = "stale"
            evidence.degraded = True
            evidence.reason_codes.append("evidence_outside_window")
        elif address in manifest.pending_removals:
            evidence.reason_codes.append("pending_removal")
        elif address in manifest.review_candidates or (
            member is not None
            and (member.review or not {"ofac", "hmt"}.intersection(member.sources))
        ):
            evidence.reason_codes.append("source_review_required")
        elif evidence.registry_flag is not None and evidence.registry_flag != (member is not None):
            evidence.quality = "conflict"
            evidence.degraded = True
            evidence.reason_codes.append("registry_conflict")
        elif evidence.quality == "valid":
            evidence.list_status = "match" if member is not None else "no_match"
        return evidence
