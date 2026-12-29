"""
FidesOrigin 业务仪表盘 Controller
汇总已验证筛查清单、风险事件和监控交易。没有可靠分母的指标返回 null。
"""
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, Depends
from sqlalchemy import Select, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.controllers.public import SCREENING_METHODOLOGY, screening_snapshot
from app.core.di import get_db
from app.core.exceptions import ServiceUnavailableException
from app.core.logging import get_logger
from app.core.security import get_current_admin_user
from app.models import RiskEvent, RiskLevel, Transaction
from app.services.daily_evidence import DailyEvidence

if TYPE_CHECKING:
    from app.services.cache_service import CacheService

logger = get_logger(__name__)
router = APIRouter(prefix="/api/v1/dashboard", tags=["dashboard"])

# RiskEvent.severity 为 PG ENUM（risk_level），过滤时使用枚举成员
_HIGH_RISK_SEVERITIES = (RiskLevel.HIGH, RiskLevel.CRITICAL)


def _metric(value: Any, change: float | None = None) -> dict[str, Any]:
    """统一指标响应结构：value + change（与前一日差值，不可比时为 null）"""
    return {"value": value, "change": change}


async def _count(db: AsyncSession, stmt: Select[tuple[int]]) -> int:
    """执行 COUNT 查询并返回整数（SQLAlchemy 参数化，禁止字符串拼接 SQL）"""
    result = await db.execute(stmt)
    return int(result.scalar() or 0)


# Only the five operational counts are cached. A release can change or
# expire during this TTL, and a v1 payload contained unscoped address counts.
_SUMMARY_CACHE_TTL_SECONDS = 30
_SUMMARY_CACHE_KEY = "fidesorigin:dashboard:operations:v2"


def _get_cache() -> "CacheService | None":
    """取共享 CacheService；容器未就绪时返回 None，调用方降级为直查。"""
    try:
        from app.core.di import get_container
        return get_container().cache
    except Exception:  # pragma: no cover - 容器未就绪
        return None


@router.get("/stats", response_model=None, summary="仪表盘汇总统计（与网关同路径）")
@router.get(
    "/summary",
    response_model=None,
    summary="仪表盘汇总统计",
    description="今日高危事件、当前筛查清单与监控交易数。未记录合规决策时通过率为空。",
    responses={
        200: {"description": "成功"},
        401: {"description": "未认证"},
    }
)
async def get_dashboard_summary(
    db: AsyncSession = Depends(get_db),
    _current_user: str = Depends(get_current_admin_user),
) -> dict[str, object]:
    """
    仪表盘汇总统计（需鉴权）

    数据来源（全部为现有真实表）：
    - today_blocked: risk_events 表，今日新增的高危（HIGH/CRITICAL）风险事件数
    - risk_addresses: 与官网同一经验证的 Sepolia 发布清单，过期或未核验时为空
    - compliance_rate: 当前仅存储风险和交易状态，缺少真实合规决策分母，返回 null
    - monitored_transactions: transactions 表，已入库监控交易总数
    change：与前一自然日对应增量的差值；risk_addresses/compliance_rate 为存量指标，
      无法从现有表回溯历史快照，change 返回 null。
    """
    operations = await _operational_metrics(db, datetime.now(UTC))
    return {
        **operations,
        "risk_addresses": await _screening_metric(db),
        "compliance_rate": _metric(None),
    }


async def _screening_metric(db: AsyncSession) -> dict[str, Any]:
    missing = {
        **_metric(None),
        "high": None,
        "methodology": SCREENING_METHODOLOGY,
        "data_version": None,
        "block_number": None,
        "root": None,
        "evidence_at": None,
        "expires_at": None,
        "release_status": "unverified",
    }
    daily = await DailyEvidence.load(db, "sepolia")
    if not daily.manifest or daily.base.quality != "valid":
        return missing
    try:
        snapshot = screening_snapshot(daily)
    except ServiceUnavailableException:
        return missing
    now = datetime.now(UTC)
    if daily.manifest.evidence_at > now:
        return missing
    expired = now >= daily.manifest.expires_at
    return {
        **_metric(None if expired else snapshot["risk_addresses_total"]),
        "high": None if expired else snapshot["risk_addresses_high"],
        "methodology": snapshot["methodology"],
        "data_version": snapshot["data_version"],
        "block_number": snapshot["block_number"],
        "root": snapshot["root"],
        "evidence_at": snapshot["evidence_at"],
        "expires_at": snapshot["expires_at"],
        "release_status": "expired" if expired else "current",
    }


async def _operational_metrics(db: AsyncSession, now: datetime) -> dict[str, object]:
    cache = _get_cache()
    key = f"{_SUMMARY_CACHE_KEY}:{now.date()}"
    if cache is not None:
        try:
            cached = await cache.get_json(key)
            if isinstance(cached, dict) and set(cached) == {
                "today_blocked", "monitored_transactions", "generated_at",
            }:
                return cached
        except Exception as e:  # 缓存读失败不应让端点 500
            logger.warning("dashboard_summary_cache_read_failed", error=str(e))

    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    yesterday_start = today_start - timedelta(days=1)

    # ---- 今日拦截：今日高危风险事件数（risk_events）----
    blocked_today = await _count(db, select(func.count(RiskEvent.id)).where(
        RiskEvent.detected_at >= today_start,
        RiskEvent.severity.in_(_HIGH_RISK_SEVERITIES),
    ))
    blocked_yesterday = await _count(db, select(func.count(RiskEvent.id)).where(
        RiskEvent.detected_at >= yesterday_start,
        RiskEvent.detected_at < today_start,
        RiskEvent.severity.in_(_HIGH_RISK_SEVERITIES),
    ))

    # ---- 监控交易数：transactions 总数 + 今日/昨日增量 ----
    monitored_total = await _count(db, select(func.count(Transaction.id)))
    tx_today = await _count(db, select(func.count(Transaction.id)).where(
        Transaction.created_at >= today_start,
    ))
    tx_yesterday = await _count(db, select(func.count(Transaction.id)).where(
        Transaction.created_at >= yesterday_start,
        Transaction.created_at < today_start,
    ))

    payload: dict[str, object] = {
        "today_blocked": _metric(blocked_today, change=blocked_today - blocked_yesterday),
        "monitored_transactions": _metric(monitored_total, change=tx_today - tx_yesterday),
        "generated_at": now.isoformat(),
    }
    if cache is not None:
        try:
            await cache.set_json(key, payload, expire=_SUMMARY_CACHE_TTL_SECONDS)
        except Exception as e:  # 缓存写失败不应让端点 500
            logger.warning("dashboard_summary_cache_write_failed", error=str(e))
    return payload


@router.get(
    "/events",
    response_model=None,
    summary="近期风险事件",
    description="返回最近的 20 条风险事件（risk_events），金额取自关联交易（transactions.value_usd）",
    responses={
        200: {"description": "成功"},
        401: {"description": "未认证"},
    }
)
async def get_dashboard_events(
    db: AsyncSession = Depends(get_db),
    _current_user: str = Depends(get_current_admin_user),
) -> dict[str, object]:
    """
    近期风险事件列表（需鉴权）

    数据来源：risk_events 表（按 detected_at 倒序取 20 条）；
    amount 按 (chain, tx_hash) 关联交易，网络不明或无关联交易时为 null。
    """
    result = await db.execute(
        select(RiskEvent).order_by(RiskEvent.detected_at.desc()).limit(20)
    )
    events: list[RiskEvent] = list(result.scalars().all())

    # 批量查询关联交易的 USD 金额（避免 N+1）
    keys = [(e.chain, e.tx_hash) for e in events if e.chain and e.tx_hash]
    amounts: dict[tuple[str, str], float] = {}
    if keys:
        tx_result = await db.execute(
            select(Transaction.chain, Transaction.tx_hash, Transaction.value_usd).where(
                tuple_(Transaction.chain, Transaction.tx_hash).in_(keys)
            )
        )
        for chain, tx_hash, value_usd in tx_result.all():
            if value_usd is not None:
                amounts[chain, tx_hash] = float(value_usd)

    items = []
    for e in events:
        severity = e.severity.value if e.severity is not None else str(e.severity)
        status_value = e.status.value if e.status is not None else str(e.status)
        items.append({
            "id": e.id,
            "type": e.event_type,
            "address": e.address,
            "chain": e.chain,
            "amount": amounts.get((e.chain, e.tx_hash)) if e.chain and e.tx_hash else None,
            "risk": severity,
            "time": e.detected_at.isoformat() if e.detected_at else None,
            "status": status_value,
        })

    return {"events": items, "total": len(items)}
