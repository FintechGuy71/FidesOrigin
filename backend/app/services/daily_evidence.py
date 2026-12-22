"""Validate one activated daily release, then read each address at its block hash."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Annotated, Literal

from pydantic import AwareDatetime, BaseModel, Field, StrictBool, StrictInt
from sqlalchemy import Text, cast, func, literal_column, select
from sqlalchemy.orm import aliased, defer

from app.core.exceptions import ConflictException
from app.models import DailySyncRelease
from app.schemas import ScreeningEvidence
from app.services.chain_registry_service import (
    ChainRegistryConflictError,
    ChainRegistryUnavailableError,
    ConfirmedRegistry,
    chain_registry_service,
)
from app.services.screening import HISTORICAL_REASON, digest

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession
    from sqlalchemy.sql.selectable import Exists

_SOURCES = {"ofac": "official", "hmt": "official", "openSanctions": "aggregator"}
_Address = Annotated[str, Field(pattern=r"^0x[0-9a-f]{40}$")]


class _Source(BaseModel):
    authority: str
    healthy: StrictBool
    count: StrictInt
    digest: str
    # Optional on older screening releases. The issuer gate checks these separately.
    observed_at: object = None
    document_sha256: object = None
    integrity: object = None


class _Member(BaseModel):
    sources: list[str] = Field(min_length=1)
    score: StrictInt = Field(ge=0, le=100)
    tier: StrictInt = Field(ge=0, le=4)
    review: StrictBool


class _Archive(BaseModel):
    address_count: StrictInt
    sha256: str


class _CommunitySource(BaseModel):
    # Older manifests carried no scope. They describe the same historical list.
    scope: Literal["historical_only"] = "historical_only"
    healthy: StrictBool
    count: StrictInt = Field(gt=0)
    digest: str
    observed_at: AwareDatetime
    archive: _Archive | None = None
    excluded: list[_Address] = Field(default_factory=list)


class _CommunityEvidence(BaseModel):
    community: _CommunitySource
    risk_only: list[_Address]

    @classmethod
    def verified_members(
        cls, raw: object, evidence_at: datetime, expires_at: datetime
    ) -> tuple[frozenset[str] | None, frozenset[str]]:
        # An intact prior snapshot may still justify review after expiry. Only
        # a successful, in-window check can assert membership or absence.
        try:
            proof = cls.model_validate(raw)
            source = proof.community
            members = frozenset(proof.risk_only)
            accounts = sorted(proof.risk_only + source.excluded)
            now = datetime.now(UTC)
            if (
                source.count == len(proof.risk_only) == len(members)
                and source.digest == digest(sorted(members))
                and len(accounts) == len(set(accounts))
                and "0x" + "0" * 40 not in accounts
                and source.observed_at <= evidence_at <= now
                and (not source.healthy or expires_at <= source.observed_at + timedelta(hours=26))
            ):
                if source.archive is not None:
                    fingerprint = hashlib.sha256("\n".join(accounts).encode("ascii")).hexdigest()
                    if (
                        source.archive.address_count != len(accounts)
                        or source.archive.sha256 != fingerprint
                    ):
                        return None, frozenset()
                elif source.excluded or "archive" in source.model_fields_set:
                    return None, frozenset()
                return (members if source.healthy and now < expires_at else None), members
        except (ValueError, TypeError, OverflowError):
            pass
        return None, frozenset()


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
    run_id: object = None
    # Validate the optional feed separately so bad archive metadata cannot
    # invalidate the independently verified sanctions lists.
    community: object = None
    risk_only: object = None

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
    community: frozenset[str] | None = None
    revision: tuple[str, str, bool] | None = None
    confirmed: ConfirmedRegistry | None = None
    activated_at: datetime | None = None
    community_observed_at: object = None
    historical: frozenset[str] = frozenset()

    def allows_score_write(
        self, address: str, evidence: ScreeningEvidence, score: float, now: datetime
    ) -> bool:
        """A Sepolia lookup cannot replace the publisher's score with a partial evaluation."""
        manifest = self.manifest
        if (
            manifest is None
            or evidence.degraded
            or evidence.quality != "valid"
            or not manifest.evidence_at <= now < manifest.expires_at
        ):
            return False
        member = manifest.members.get(address)
        if member is not None:
            # Includes already published, review-only aggregator members.
            return evidence.registry_flag is True and score == member.score
        # Only a verified absence can clear an old score. New candidates and
        # pending removals have unknown list status and cannot change the row.
        return evidence.list_status == "no_match" and evidence.registry_flag is False

    @staticmethod
    def _preparing(chain: str) -> Exists:
        pending = aliased(DailySyncRelease)
        return (
            select(pending.version)
            .where(pending.chain == chain, pending.status == "prepared")
            .exists()
        )

    async def lock_projection(self, db: AsyncSession, chain: str) -> None:
        """Validate after network I/O, then exclude activation until the request commits."""
        if chain != "sepolia":
            return
        locked = await db.scalar(
            select(
                func.pg_try_advisory_xact_lock_shared(
                    func.hashtext("fidesorigin.daily.release"), func.hashtext(chain)
                )
            )
        )
        if locked is not True:
            raise ConflictException("Daily release is updating. Retry screening")
        table = await db.scalar(select(cast(func.to_regclass("daily_sync_releases"), Text)))
        current = None
        if isinstance(table, str):
            # PostgreSQL xmin detects a rewritten row even if its version key is reused.
            # This is a separate statement after the lock to obtain a fresh READ COMMITTED snapshot.
            result = await db.execute(
                select(
                    DailySyncRelease.version,
                    cast(literal_column("daily_sync_releases.xmin"), Text),
                    self._preparing(chain),
                ).where(DailySyncRelease.chain == chain, DailySyncRelease.status == "active")
            )
            row = result.one_or_none()
            if row is not None:
                current = (row[0], row[1], row[2])
        if current != self.revision:
            raise ConflictException("Daily release changed. Retry screening")

    @classmethod
    async def load(cls, db: AsyncSession, chain: str) -> DailyEvidence:
        if chain != "sepolia":
            return cls(ScreeningEvidence(reason_codes=["chain_not_covered"]))
        # Older databases can serve the compatibility path without journal tables.
        table = await db.scalar(select(cast(func.to_regclass("daily_sync_releases"), Text)))
        if not isinstance(table, str):
            return cls(ScreeningEvidence(reason_codes=["no_confirmed_version"]))
        result = await db.execute(
            select(
                DailySyncRelease,
                cast(literal_column("daily_sync_releases.xmin"), Text),
                cls._preparing(chain),
            )
            .options(defer(DailySyncRelease.journal))
            .where(DailySyncRelease.chain == chain, DailySyncRelease.status == "active")
            .execution_options(populate_existing=True)
        )
        row = result.one_or_none()
        if row is None:
            return cls(ScreeningEvidence(reason_codes=["no_confirmed_version"]))
        release, xmin, pending = row
        revision = (release.version, xmin, pending)
        try:
            if (
                release.version != digest(release.manifest)
                or release.activated_at is None
                or release.block_number is None
                or not re.fullmatch(r"0x[0-9a-fA-F]{64}", release.block_hash or "")
                or release.block_hash == "0x" + "0" * 64
            ):
                raise ValueError("unconfirmed manifest")
            manifest = _Manifest.model_validate(release.manifest)
            manifest.validate_scope()
        except (ValueError, TypeError, OverflowError):
            return cls(
                ScreeningEvidence(
                    quality="conflict", degraded=True, reason_codes=["invalid_manifest"]
                ),
                revision=revision,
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
        community, historical = _CommunityEvidence.verified_members(
            release.manifest, manifest.evidence_at, manifest.expires_at
        )
        if community is None:
            evidence.reason_codes.append("community_unavailable")
            evidence.degraded = True
        confirmed = None
        if not evidence.degraded and evidence.quality == "valid":
            confirmed = ConfirmedRegistry(
                release.block_hash,
                frozenset(manifest.members),
                manifest.evidence_at,
                manifest.expires_at,
            )
        metadata = release.manifest.get("community")
        return cls(
            evidence,
            manifest,
            community,
            revision,
            confirmed,
            release.activated_at,
            metadata.get("observed_at") if isinstance(metadata, dict) else None,
            historical,
        )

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
        manifest = self.manifest
        member = manifest.members.get(address) if manifest else None
        needs_review = manifest is not None and (
            address in manifest.review_candidates
            or (
                member is not None
                and (member.review or not {"ofac", "hmt"}.intersection(member.sources))
            )
        )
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
                    confirmed=self.confirmed if read_registry and not needs_review else None,
                )
            except ChainRegistryConflictError:
                evidence.quality = "conflict"
                evidence.reason_codes.append("registry_conflict")
            except ChainRegistryUnavailableError:
                evidence.reason_codes.append("rpc_unavailable")
            else:
                if evidence.registry_flag is None:
                    evidence.reason_codes.append("registry_disabled")
            if evidence.registry_flag is None:
                evidence.degraded = True
                if evidence.quality == "valid":
                    evidence.quality = "unavailable"
        if manifest is None:
            return evidence

        if self.community is not None:
            evidence.community_listed = address in self.community
        if member is not None:
            evidence.sources = sorted(member.sources)
        if not manifest.evidence_at <= datetime.now(UTC) < manifest.expires_at:
            evidence.community_listed = None
            evidence.quality = "stale"
            evidence.degraded = True
            evidence.reason_codes.append("evidence_outside_window")
        elif address in manifest.pending_removals:
            evidence.reason_codes.append("pending_removal")
        elif needs_review:
            evidence.reason_codes.append("source_review_required")
        elif evidence.registry_flag is not None and evidence.registry_flag != (member is not None):
            evidence.quality = "conflict"
            evidence.degraded = True
            evidence.reason_codes.append("registry_conflict")
        elif evidence.quality == "valid":
            evidence.list_status = "match" if member is not None else "no_match"
        if evidence.community_listed is None and address in self.historical:
            evidence.reason_codes.append(HISTORICAL_REASON)
        return evidence
