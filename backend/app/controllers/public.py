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
from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.di import get_db
from app.core.logging import get_logger
from app.models import AddressRisk, RiskEvent, RiskLevel, Transaction

if TYPE_CHECKING:
    from app.services.cache_service import CacheService

logger = get_logger(__name__)
router = APIRouter(prefix="/api/v1/public", tags=["public"])

_HIGH_RISK_LEVELS = ("HIGH", "CRITICAL")
_HIGH_RISK_SEVERITIES = (RiskLevel.HIGH, RiskLevel.CRITICAL)


async def _count(db: AsyncSession, stmt: Select[tuple[int]]) -> int:
    result = await db.execute(stmt)
    return int(result.scalar() or 0)


# [AUDIT FIX 2026-12-09 P1] 免鉴权全表 COUNT 无缓存。
#   本端点此前对 address_risks 与 transactions 各做一次无 WHERE 的全表 COUNT 且
#   无任何缓存 —— 匿名请求可反复触发全表扫描。索引已在 models.py + 迁移 007 补齐
#   （ix_address_risks_risk_level / ix_address_risks_risk_score），但索引只加速
#   带 WHERE 的查询，不能消除全表 COUNT 的成本。
#   统计口径本身是「量级数字」，30 秒陈旧度可接受。
_STATS_CACHE_TTL_SECONDS = 30
_STATS_CACHE_KEY = "fidesorigin:public:stats:v1"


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
    description="官网展示用聚合计数：风险地址总数、高危地址数、监控交易总数、今日拦截数",
    responses={200: {"description": "成功"}},
)
async def get_public_stats(db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """
    公开聚合统计（免鉴权）

    数据来源（全部为现有真实表，与 dashboard.summary 同口径）：
    - risk_addresses_total: address_risks 表全部地址数
    - risk_addresses_high: address_risks 表中 HIGH/CRITICAL 地址数
    - monitored_transactions: transactions 表总数
    - blocked_today: risk_events 表今日 HIGH/CRITICAL 事件数
    """
    cache = _get_cache()
    if cache is not None:
        try:
            cached = await cache.get_json(_STATS_CACHE_KEY)
            if isinstance(cached, dict) and "risk_addresses_total" in cached:
                return cached
        except Exception as e:  # 缓存读失败不应让统计端点 500
            logger.warning("public_stats_cache_read_failed", error=str(e))

    now = datetime.now(UTC)
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)

    risk_total = await _count(db, select(func.count(AddressRisk.id)))
    risk_high = await _count(
        db,
        select(func.count(AddressRisk.id)).where(
            AddressRisk.risk_level.in_(_HIGH_RISK_LEVELS)
        ),
    )
    monitored_total = await _count(db, select(func.count(Transaction.id)))
    blocked_today = await _count(
        db,
        select(func.count(RiskEvent.id)).where(
            RiskEvent.detected_at >= today_start,
            RiskEvent.severity.in_(_HIGH_RISK_SEVERITIES),
        ),
    )

    payload = {
        "risk_addresses_total": risk_total,
        "risk_addresses_high": risk_high,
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
