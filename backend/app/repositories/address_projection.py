"""One read-only projection for stored risk rows, including legacy imports."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

from sqlalchemy import Text, and_, case, cast, func, literal, or_, select
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, JSONPATH

from app.models import AddressReport, AddressRisk, RiskEvent, RiskLevel, RiskStatus
from app.schemas import AddressRiskResponse

if TYPE_CHECKING:
    from decimal import Decimal

    from sqlalchemy.ext.asyncio import AsyncSession
    from sqlalchemy.sql.selectable import CTE

ARCHIVE_SOURCES = ("SCAM_SNIFFER", "SCAM_SNIFFER_STATIC")
_LIST_FACTORS = (
    '$[*] ? (@.type() == "object" && @.name.type() == "string" && '
    '(@.name == "sanctioned_list" || @.name == "scam_list"))'
)
RecordScope = Literal["live", "historical_only"]


def visible_tags(tags: list[str] | None) -> list[str]:
    if not tags or not any(tag in ARCHIVE_SOURCES for tag in tags):
        return tags or []
    return [tag for tag in tags if tag not in ARCHIVE_SOURCES and tag != "scam"]


async def _membership(db: AsyncSession) -> tuple[set[str], set[str]]:
    # Load lazily because daily evidence also uses the rule repository.
    from app.services.daily_evidence import DailyEvidence

    daily = await DailyEvidence.load(db, "sepolia")
    await daily.lock_projection(db, "sepolia")
    manifest = daily.manifest
    if manifest is None:
        return set(), set()
    listed = set(manifest.members).union(manifest.review_candidates, manifest.pending_removals)
    archive = set(daily.historical)
    if archive and isinstance(manifest.community, dict):
        # The archive digest covers both risk_only and the excluded addresses.
        archive.update(manifest.community.get("excluded", []))
    return listed, archive


async def project_records(
    db: AsyncSession,
    *,
    chain: str | None = None,
    address: str | None = None,
    prefix: str | None = None,
) -> CTE:
    """Classify before filtering. Match the release by chain and address, never by score alone."""
    listed, archive = await _membership(db) if chain in (None, "sepolia") else (set(), set())
    if address:
        listed.intersection_update([address])
        archive.intersection_update([address])
    account = func.lower(AddressRisk.address)
    tags = cast(AddressRisk.tags, JSONB)
    factors = cast(AddressRisk.risk_factors, JSONB)
    no_tags = or_(tags.is_(None), tags == JSONB.NULL, tags == [])
    no_factors = or_(factors.is_(None), factors == JSONB.NULL, factors == [])
    protected = or_(
        func.coalesce(AddressRisk.report_count, 0) > 0,
        select(AddressReport.id)
        .where(
            AddressReport.chain == AddressRisk.chain,
            func.lower(AddressReport.address) == account,
        )
        .exists(),
        select(RiskEvent.id)
        .where(
            func.lower(RiskEvent.address) == account,
            or_(
                RiskEvent.details["chain"].as_string().is_(None),
                RiskEvent.details["chain"].as_string() == AddressRisk.chain,
            ),
        )
        .exists(),
        and_(
            AddressRisk.chain == "sepolia",
            account.in_(select(func.unnest(literal(sorted(listed), ARRAY(Text))))),
        ),
    )
    archived_address = and_(
        AddressRisk.chain == "sepolia",
        account.in_(select(func.unnest(literal(sorted(archive), ARRAY(Text))))),
    )
    archive_marker = or_(*(tags.contains([marker]) for marker in ARCHIVE_SOURCES))
    # A later report or event keeps the record visible but cannot perpetuate
    # the old importer's 75 points. A distinct fraud tag or factor survives.
    archive_import = and_(
        AddressRisk.risk_score.in_([0, 75]),
        # The importer paired "scam" with its source. Without that marker
        # it is independent evidence, even on an address in the archive.
        or_(
            and_(archived_address, no_tags),
            and_(archive_marker, tags.contained_by([*ARCHIVE_SOURCES, "scam"])),
        ),
        or_(
            no_factors,
            and_(factors[0]["name"].astext == "scam_list", factors[1].is_(None)),
        ),
    )
    # A removed list entry can retain the last computed factors after its tags
    # and score have been cleared. Require every factor to be list-derived.
    # Current members, reports and events still take precedence below.
    retired_list = and_(
        func.upper(AddressRisk.status) == "CONFIRMED",
        func.jsonb_path_query_array(factors, cast(literal(_LIST_FACTORS), JSONPATH)) == factors,
    )
    empty = and_(
        AddressRisk.risk_score == 0,
        AddressRisk.first_seen_at.is_(None),
        func.upper(AddressRisk.risk_level).in_(["LOW", "UNKNOWN"]),
        func.upper(AddressRisk.status).in_(["PENDING", "CONFIRMED"]),
        no_tags,
        or_(no_factors, retired_list),
    )
    # After delisting, a former overlap can return to the archive with stale
    # list factors. Keep the historical record without surfacing those factors.
    imported = or_(archive_import, and_(archived_address, empty))
    query = select(
        AddressRisk.id,
        AddressRisk.risk_score,
        AddressRisk.risk_level,
        AddressRisk.status,
        # The database key is case sensitive. Detect legacy collisions before
        # hiding rows or applying any score, scope or pagination filters.
        (func.count().over(partition_by=(AddressRisk.chain, account)) > 1).label("conflict"),
        func.coalesce(protected, False).label("protected"),
        func.coalesce(imported, False).label("imported"),
        empty.label("empty"),
    )
    if chain is not None:
        query = query.where(AddressRisk.chain == chain)
    if address:
        query = query.where(account == address)
    if prefix:
        query = query.where(account.startswith(prefix.lower(), autoescape=True))
    # Evaluate correlated evidence checks once, even when counting an empty page.
    rows = query.cte("evidence").prefix_with("MATERIALIZED")
    return (
        select(
            rows.c.id,
            rows.c.imported,
            rows.c.conflict,
            case((and_(rows.c.imported, ~rows.c.protected), "historical_only"), else_="live").label(
                "scope"
            ),
            case((rows.c.imported, 0), else_=rows.c.risk_score).label("score"),
            case((rows.c.imported, RiskLevel.UNKNOWN.value), else_=rows.c.risk_level).label(
                "level"
            ),
        )
        .where(
            rows.c.risk_score.is_not(None),
            rows.c.risk_level.is_not(None),
            rows.c.status.is_not(None),
            or_(rows.c.protected, rows.c.imported, ~rows.c.empty),
        )
        .cte("visible")
    )


def present_record(
    row: AddressRisk,
    scope: RecordScope,
    imported: bool,
    score: Decimal,
    level: str,
    *,
    conflict: bool = False,
) -> AddressRiskResponse:
    """Transform only the response. Never attach derived values to a mutable ORM row."""
    return AddressRiskResponse.model_validate(
        {
            **vars(row),
            "record_scope": scope,
            "status": RiskStatus.UNDER_REVIEW.value if conflict else row.status,
            "tags": [] if imported else visible_tags(row.tags),
            "risk_score": score,
            "risk_level": level,
            "risk_factors": [] if imported else row.risk_factors or [],
            "report_count": row.report_count or 0,
        }
    )
