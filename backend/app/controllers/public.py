"""
FidesOrigin 公开只读统计 Controller

面向官网（fidesorigin.com）构建期/运行期拉取的免鉴权公开指标。
只暴露聚合计数（总量级数字），不含任何地址级、事件级明细。

安全边界：
- 只读已验证的发布清单及计数，无参数、无写入面。
- 网关侧另有 CORS 白名单 + 限流（apps/api/api/v1/public/stats.js），
  本端点本身不返回任何可识别个体信息。
"""
import re
from datetime import UTC, datetime
from hashlib import sha256
from typing import TYPE_CHECKING, Any, Literal

from fastapi import APIRouter, Depends
from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.di import get_db
from app.core.exceptions import ServiceUnavailableException
from app.core.logging import get_logger
from app.models import RiskEvent, RiskLevel, Transaction
from app.services.daily_evidence import DailyEvidence

if TYPE_CHECKING:
    from app.services.cache_service import CacheService

logger = get_logger(__name__)
router = APIRouter(prefix="/api/v1/public", tags=["public"])

_HIGH_RISK_SEVERITIES = (RiskLevel.HIGH, RiskLevel.CRITICAL)


async def _count(db: AsyncSession, stmt: Select[tuple[int]]) -> int:
    result = await db.execute(stmt)
    return int(result.scalar() or 0)


# Read the same version-checked membership as screening, never the projection
# of old risk scores, query caches or user reports. Expired evidence keeps its
# own timestamp so an outage cannot turn a past release into a new one.
_METHODOLOGY = "sepolia-attributed-v2"
_STATS_CACHE_TTL_SECONDS = 30
_STATS_CACHE_KEY = f"fidesorigin:public:stats:{_METHODOLOGY}"
_SOURCE_KEYS = ("ofac", "uksl", "opensanctions", "scam_sniffer")
_COUNT_KEYS = (
    "risk_addresses_total", "risk_addresses_high", "sanctions_addresses",
    "phishing_addresses", "overlap_addresses", "monitored_transactions", "blocked_today",
)
# The original release predates archive metadata. Identify it by the complete
# address digest, never by its cardinality or by the date of the HTTP request.
_LEGACY_FILE = "f98357d00bce95aaedcd0585449571b868da8775b5af36bca3284464265d5226"
_LEGACY_UPDATE = "2024-02-28T16:32:49Z"


def _archive(daily: DailyEvidence) -> dict[str, Any]:
    # DailyEvidence has already checked the complete membership, file hash,
    # dates and eligible subset. A missing result must not imply an empty feed.
    raw = daily.manifest.community if daily.manifest else None
    if not daily.historical or not isinstance(raw, dict):
        raise ValueError("Missing verified archive membership")
    accounts = sorted([*daily.historical, *raw.get("excluded", [])])
    fingerprint = sha256("\n".join(accounts).encode("ascii")).hexdigest()
    archive = raw.get("archive")
    if isinstance(archive, dict):
        updated = archive.get("updated_at")
    elif fingerprint == _LEGACY_FILE:
        updated = _LEGACY_UPDATE
    else:
        raise ValueError("Unidentified archive file")
    return {
        "source": "scam_sniffer", "status": "historical", "address_count": len(accounts),
        "updated_at": updated, "sha256": fingerprint,
        "checked_at": raw.get("observed_at") if raw.get("healthy") is True else None,
    }


def _snapshot(daily: DailyEvidence) -> dict[str, Any]:
    m = daily.manifest
    if not m or not all(s.healthy for s in m.sources.values()):
        raise ServiceUnavailableException("No verified screening snapshot")
    try:
        archive = _archive(daily)
    except (TypeError, ValueError) as exc:
        raise ServiceUnavailableException("Invalid archive evidence") from exc
    # validate_scope has verified the disjoint sets and each source's digest.
    total = len(m.members) + len(m.review_candidates)
    return {
        "methodology": _METHODOLOGY, "risk_addresses_total": total,
        "risk_addresses_high": sum(member.score >= 80 for member in m.members.values()),
        "sanctions_addresses": total, "phishing_addresses": 0, "overlap_addresses": 0,
        "sources": {
            "ofac": m.sources["ofac"].count, "uksl": m.sources["hmt"].count,
            "opensanctions": m.sources["openSanctions"].count, "scam_sniffer": 0,
        },
        "evidence_at": m.evidence_at.isoformat(), "expires_at": m.expires_at.isoformat(),
        "archive": archive,
    }


def _instant(value: object) -> datetime:
    if not isinstance(value, str) or not re.fullmatch(
        r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)", value
    ):
        raise ValueError("Invalid instant")
    return datetime.fromisoformat(value)


def _valid_snapshot(data: dict[str, Any]) -> bool:
    """Never forward arbitrary cache data through the anonymous endpoint."""
    if set(data) != {
        *_COUNT_KEYS, "sources", "methodology", "generated_at", "archive", "evidence_at", "expires_at"
    } or data["methodology"] != _METHODOLOGY:
        return False
    sources, archive = data["sources"], data["archive"]
    if not isinstance(sources, dict) or set(sources) != set(_SOURCE_KEYS):
        return False
    if not isinstance(archive, dict) or set(archive) != {
        "source", "status", "address_count", "updated_at", "checked_at", "sha256"
    }:
        return False
    if (
        archive["source"] != "scam_sniffer" or archive["status"] != "historical"
        or not isinstance(archive["sha256"], str)
        or not re.fullmatch("[0-9a-f]{64}", archive["sha256"])
    ):
        return False
    try:
        evidence = _instant(data["evidence_at"])
        generated = _instant(data["generated_at"])
        updated = _instant(archive["updated_at"])
        checked = archive["checked_at"]
        if not updated <= evidence <= generated or evidence >= _instant(data["expires_at"]):
            return False
        if checked is not None and not updated <= _instant(checked) <= evidence:
            return False
    except (ValueError, OverflowError):
        return False
    values = [data[k] for k in _COUNT_KEYS] + list(sources.values()) + [archive["address_count"]]
    if any(type(n) is not int or n < 0 for n in values):
        return False
    total, high, sanctions, phishing, overlap = values[:5]
    feeds = [sources[k] for k in _SOURCE_KEYS[:3]]
    return bool(
        high <= total == sanctions and max(feeds) <= sanctions <= sum(feeds)
        and phishing == sources["scam_sniffer"] == overlap == 0 and archive["address_count"] > 0
    )


def _get_cache() -> "CacheService | None":
    """取共享 CacheService；容器未就绪时返回 None，调用方降级为直查。"""
    try:
        from app.core.di import get_container
        return get_container().cache
    except Exception:  # pragma: no cover - 容器未就绪
        return None


@router.get(
    "/stats",
    summary="公开聚合统计",
    description="含来源的 Sepolia 地址并集及来源分项、监控交易数、今日高危事件数",
    responses={200: {"description": "成功"}},
)
async def get_public_stats(
    db: AsyncSession = Depends(get_db),
    methodology: Literal["sepolia-attributed-v2", "sepolia-tagged-v1"] = "sepolia-tagged-v1",
) -> dict[str, Any]:
    """The previous gateway can still consume its compact field set during rollout."""
    data = await _release_stats(db)
    if methodology == _METHODOLOGY:
        return data
    return {
        "methodology": "sepolia-tagged-v1",
        **{key: data[key] for key in (*_COUNT_KEYS, "sources", "generated_at")},
    }


async def _release_stats(db: AsyncSession) -> dict[str, Any]:
    """
    公开聚合统计（免鉴权）

    - risk_addresses_total: 最近发布的来源地址及待复核地址去重，排除历史社区档案
    - risk_addresses_high: 上述地址中的 HIGH/CRITICAL 地址数
    - sources: 归属可重叠。archive 单独展示历史名单、上游更新时间和核验时间。
    - monitored_transactions: transactions 表总数
    - blocked_today: risk_events 表今日 HIGH/CRITICAL 事件数
    """
    cache = _get_cache()
    if cache is not None:
        try:
            cached = await cache.get_json(_STATS_CACHE_KEY)
            if isinstance(cached, dict) and _valid_snapshot(cached):
                return cached
        except Exception as e:  # 缓存读失败不应让统计端点 500
            logger.warning("public_stats_cache_read_failed", error=str(e))

    counts = _snapshot(await DailyEvidence.load(db, "sepolia"))
    now = datetime.now(UTC)
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    monitored_total = await _count(db, select(func.count(Transaction.id)))
    blocked_today = await _count(
        db,
        select(func.count(RiskEvent.id)).where(
            RiskEvent.detected_at >= today_start,
            RiskEvent.severity.in_(_HIGH_RISK_SEVERITIES),
        ),
    )

    payload = {
        **counts,
        "monitored_transactions": monitored_total,
        "blocked_today": blocked_today,
        "generated_at": now.isoformat(),
    }
    if not _valid_snapshot(payload):
        raise ServiceUnavailableException("Inconsistent screening snapshot")
    if cache is not None:
        try:
            await cache.set_json(_STATS_CACHE_KEY, payload, expire=_STATS_CACHE_TTL_SECONDS)
        except Exception as e:  # 缓存写失败不应让统计端点 500
            logger.warning("public_stats_cache_write_failed", error=str(e))
    return payload
