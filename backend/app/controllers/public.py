"""
FidesOrigin 公开只读统计 Controller

面向官网（fidesorigin.com）构建期/运行期拉取的免鉴权公开指标。
只暴露聚合计数（总量级数字），不含任何地址级、事件级明细。

安全边界：
- 只读 COUNT 聚合，无参数、无写入面；
- 网关侧另有 CORS 白名单 + 限流（apps/api/api/v1/public/stats.js），
  本端点本身不返回任何可识别个体信息。
"""
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, Depends
from sqlalchemy import Select, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.di import get_db
from app.core.logging import get_logger
from app.models import RiskEvent, RiskLevel, Transaction

if TYPE_CHECKING:
    from app.services.cache_service import CacheService

logger = get_logger(__name__)
router = APIRouter(prefix="/api/v1/public", tags=["public"])

_HIGH_RISK_SEVERITIES = (RiskLevel.HIGH, RiskLevel.CRITICAL)


async def _count(db: AsyncSession, stmt: Select[tuple[int]]) -> int:
    result = await db.execute(stmt)
    return int(result.scalar() or 0)


# The public count is a union of attributed addresses, not a count of
# address cache rows. Keep all components in a single PostgreSQL snapshot.
# Source tags are case-sensitive and require their corresponding category.
# A new tag or fallback feed requires an explicit methodology revision.
_METHODOLOGY = "sepolia-tagged-v1"
_STATS_CACHE_TTL_SECONDS = 30
_STATS_CACHE_KEY = f"fidesorigin:public:stats:{_METHODOLOGY}"
_INTELLIGENCE = text("""
WITH tagged AS (
    SELECT lower(address) AS account,
           risk_level IN ('HIGH', 'CRITICAL') AS high,
           tags::jsonb @> '["sanctioned","OFAC_SDN_ADVANCED"]' AS ofac,
           tags::jsonb @> '["sanctioned","HMT_OFSI"]' AS uksl,
           tags::jsonb @> '["sanctioned","OPEN_SANCTIONS"]' AS opensanctions,
           tags::jsonb @> '["scam","SCAM_SNIFFER"]' AS scam_sniffer
    FROM address_risks
    WHERE chain = 'sepolia' AND status = 'CONFIRMED'
      AND risk_score > 0 AND risk_score <= 100
      AND risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')
      AND lower(address) ~ '^0x[0-9a-f]{40}$'
), accounts AS (
    SELECT account, bool_or(high) AS high, bool_or(ofac) AS ofac,
           bool_or(uksl) AS uksl, bool_or(opensanctions) AS opensanctions,
           bool_or(ofac OR uksl OR opensanctions) AS sanctions,
           bool_or(scam_sniffer) AS phishing
    FROM tagged
    WHERE ofac OR uksl OR opensanctions OR scam_sniffer
    GROUP BY account
)
SELECT count(*) AS risk_addresses_total,
       count(*) FILTER (WHERE high) AS risk_addresses_high,
       count(*) FILTER (WHERE sanctions) AS sanctions_addresses,
       count(*) FILTER (WHERE phishing) AS phishing_addresses,
       count(*) FILTER (WHERE sanctions AND phishing) AS overlap_addresses,
       count(*) FILTER (WHERE ofac) AS ofac,
       count(*) FILTER (WHERE uksl) AS uksl,
       count(*) FILTER (WHERE opensanctions) AS opensanctions,
       count(*) FILTER (WHERE phishing) AS scam_sniffer
FROM accounts
""")


_SOURCE_KEYS = ("ofac", "uksl", "opensanctions", "scam_sniffer")
_COUNT_KEYS = (
    "risk_addresses_total", "risk_addresses_high", "sanctions_addresses",
    "phishing_addresses", "overlap_addresses", "monitored_transactions", "blocked_today",
)


def _valid_snapshot(data: dict[str, Any]) -> bool:
    """Never forward arbitrary cache data through the anonymous endpoint."""
    if set(data) != {*_COUNT_KEYS, "sources", "methodology", "generated_at"}:
        return False
    if data["methodology"] != _METHODOLOGY:
        return False
    sources = data["sources"]
    if not isinstance(sources, dict) or set(sources) != set(_SOURCE_KEYS):
        return False
    try:
        if datetime.fromisoformat(data["generated_at"]).tzinfo is None:
            return False
    except (TypeError, ValueError):
        return False
    values = [data[k] for k in _COUNT_KEYS] + list(sources.values())
    if any(type(n) is not int or n < 0 for n in values):
        return False
    total, high, sanctions, phishing, overlap = values[:5]
    feeds = [sources[k] for k in _SOURCE_KEYS[:3]]
    return bool(
        high <= total and max(feeds) <= sanctions <= sum(feeds)
        and phishing == sources["scam_sniffer"] and overlap <= min(sanctions, phishing)
        and total == sanctions + phishing - overlap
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
async def get_public_stats(db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """
    公开聚合统计（免鉴权）

    - risk_addresses_total: 已确认且含有效来源与类别的 Sepolia 地址，按小写地址去重
    - risk_addresses_high: 上述地址中的 HIGH/CRITICAL 地址数
    - sources: 归属可重叠，制裁与钓鱼分项之和减交集等于总数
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

    now = datetime.now(UTC)
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)

    counts = dict((await db.execute(_INTELLIGENCE)).mappings().one())
    sources = {key: counts.pop(key) for key in _SOURCE_KEYS}
    monitored_total = await _count(db, select(func.count(Transaction.id)))
    blocked_today = await _count(
        db,
        select(func.count(RiskEvent.id)).where(
            RiskEvent.detected_at >= today_start,
            RiskEvent.severity.in_(_HIGH_RISK_SEVERITIES),
        ),
    )

    payload = {
        "methodology": _METHODOLOGY,
        **counts,
        "sources": sources,
        "monitored_transactions": monitored_total,
        "blocked_today": blocked_today,
        "generated_at": now.isoformat(),
    }
    if cache is not None:
        try:
            await cache.set_json(_STATS_CACHE_KEY, payload, expire=_STATS_CACHE_TTL_SECONDS)
        except Exception as e:  # 缓存写失败不应让统计端点 500
            logger.warning("public_stats_cache_write_failed", error=str(e))
    return payload
