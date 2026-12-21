"""
FidesOrigin 地址 Controller（重构版）
API 层：处理 HTTP 请求，委托 Service 层处理业务逻辑
"""
import os
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.controllers.request_types import HTTPRequest
from app.core.di import get_container, get_db, get_risk_engine
from app.core.exceptions import (
    ConflictException,
    RateLimitException,
    ValidationException,
)
from app.core.logging import get_logger
from app.core.security import get_current_admin_user, get_current_user, get_rate_limiter
from app.schemas import (
    AddressReportAdminItem,
    AddressReportReviewRequest,
    AddressReportReviewResponse,
    AddressRiskDetailResponse,
    AddressRiskReportRequest,
    AddressRiskReportResponse,
    BatchRiskCheckRequestModel,
    BatchRiskCheckResponseModel,
    ErrorResponse,
    PaginatedResponse,
    RiskEventResponse,
)
from app.services.risk_engine_service import RiskEngineService, RiskListStrategy
from app.services.screening import validate_asset
from app.validators import validate_address

# [AUDIT FIX 2026-12-09 P1] 举报端点每用户每分钟上限（端点级，叠加在全局限流之上）
REPORT_RATE_LIMIT_PER_MINUTE = 5

logger = get_logger(__name__)
router = APIRouter(prefix="/api/v1/address", tags=["地址风险"])


# [AUDIT FIX 2026-09-18 R3-H8] SDK batchCheckRisk 以 POST 请求
# /api/v1/address/search，而后端仅有 GET /search（搜索语义完全不同）→ 405。
# 新增语义正确的批量端点。

# [AUDIT FIX 2026-12-08 P1] 批量风险查询的请求级 deadline。
# 公共 RPC 的 eth_call 跑在风险请求路径内，RPC 慢/死时串行 100 个地址会占用
# worker 约 100×10s ≈ 17 分钟。现在整个批次共享一个总时间预算：超时后剩余
# 地址直接返回 unknown 占位（并记告警），单个请求不再长期占用 worker。
BATCH_RISK_DEADLINE_SECONDS = float(
    os.environ.get("BATCH_RISK_DEADLINE_SECONDS", "8")
)

_CHAIN_ID_TO_NAME = {
    1: "ethereum",
    11155111: "sepolia",
    8453: "base",
    137: "polygon",
    42161: "arbitrum",
    10: "optimism",
    56: "bsc",
    324: "zksync",
    59144: "linea",
}


@router.post(
    "/batch-check",
    response_model=BatchRiskCheckResponseModel,
    summary="批量地址风险查询",
    description="批量计算最多 100 个地址的风险评分",
    responses={
        400: {"model": ErrorResponse, "description": "请求参数错误"},
        401: {"model": ErrorResponse, "description": "未授权"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
    }
)
async def batch_check_addresses(
    payload: BatchRiskCheckRequestModel,
    _db: AsyncSession = Depends(get_db),
    engine: RiskEngineService = Depends(get_risk_engine),
    _current_user: str = Depends(get_current_user)
) -> BatchRiskCheckResponseModel:
    """批量风险查询；未知链显式拒绝，禁止静默回退到其他链。"""
    chain_id = payload.chain_id if payload.chain_id is not None else 11155111
    chain = _CHAIN_ID_TO_NAME.get(chain_id)
    if chain is None:
        raise ValidationException(f"Unsupported chain ID: {chain_id}")

    asset = validate_asset(chain if payload.chain_id is not None else None, payload.operation, payload.asset)
    results = await engine.screen_batch(
        payload.addresses, chain, asset, payload.operation, _current_user, BATCH_RISK_DEADLINE_SECONDS,
    )
    summary = {"total": len(results), "highRisk": 0, "mediumRisk": 0, "lowRisk": 0}
    for row in results:
        key = {
            "CRITICAL": "highRisk", "HIGH": "highRisk", "MEDIUM": "mediumRisk", "LOW": "lowRisk",
        }.get(row.risk_level, "unknownRisk")
        summary[key] = summary.get(key, 0) + 1
    return BatchRiskCheckResponseModel(results=results, summary=summary)


# An older backend must return 404 before it can interpret an audit as a
# regular risk query and persist a score.
_RISK_OBSERVATION_PATH = "/{address}/risk-observation"


@router.get(
    _RISK_OBSERVATION_PATH,
    response_model=AddressRiskDetailResponse,
    summary="只读核验地址风险评分",
    description="须显式传入 read_only=true，禁止 force_refresh，不写入风险记录。",
    responses={
        400: {"model": ErrorResponse, "description": "核验参数或地址无效"},
        409: {"model": ErrorResponse, "description": "地址记录冲突，或筛查期间版本或规则发生变化"},
    },
)
@router.get(
    "/{address}/risk",
    response_model=AddressRiskDetailResponse,
    summary="查询地址风险评分",
    description="获取指定地址的风险评分、风险等级和详细分析",
    responses={
        200: {"description": "成功获取风险信息"},
        400: {"model": ErrorResponse, "description": "地址格式错误"},
        401: {"model": ErrorResponse, "description": "未授权"},
        404: {"model": ErrorResponse, "description": "地址未找到"},
        409: {"model": ErrorResponse, "description": "地址记录冲突，或筛查期间版本或规则发生变化"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
        500: {"model": ErrorResponse, "description": "服务器内部错误"},
    }
)
async def get_address_risk(
    address: str,
    request: HTTPRequest,
    response: Response,
    chain: str | None = Query(default=None, description="链类型，缺省查询 ethereum"),
    asset: str | None = Query(default=None, description="合约地址或 native"),
    operation: Literal["screen", "transfer"] = Query(default="screen"),
    force_refresh: bool = Query(default=False, description="强制刷新风险数据"),
    read_only: str | None = Query(default=None, description="核验时传 true，跳过风险记录写入"),
    db: AsyncSession = Depends(get_db),
    engine: RiskEngineService = Depends(get_risk_engine),
    _current_user: str = Depends(get_current_user)
) -> AddressRiskDetailResponse:
    """
    查询地址风险评分

    - **address**: 区块链地址 (0x...)
    - **chain**: 链类型，默认为 ethereum
    - **force_refresh**: 是否强制刷新缓存数据
    - **read_only**: 只读核验，只接受 true，不能与强制刷新同时使用
    """
    audit = read_only is not None or request.scope["route"].path.endswith(_RISK_OBSERVATION_PATH)
    if any(key.startswith("read_only[") for key in request.query_params) or (
        audit and (
            request.query_params.getlist("read_only") != ["true"]
            or "force_refresh" in request.query_params
        )
    ):
        raise ValidationException("Expected a single read_only=true without force_refresh")

    address = validate_address(address)
    asset = validate_asset(chain, operation, asset)
    if chain is None:
        chain = "ethereum"
    if chain not in _CHAIN_ID_TO_NAME.values():
        raise ValidationException(f"Unsupported chain: {chain}")

    # 计算风险评分
    risk_score, risk_level, risk_factors, screening = await engine.screen_address(
        address, chain, force_refresh=force_refresh, asset=asset,
        operation=operation, principal=_current_user, read_only=audit,
    )
    if audit:
        response.headers["X-FidesOrigin-Read-Only"] = "true"
        response.headers["Cache-Control"] = "no-store"

    # 核验时只附带当前可见的既有记录。
    repo = get_container().get_address_repository(db)
    address_risk = await repo.get_visible_by_address(address, chain)

    if not address_risk:
        # An unmatched lookup is a valid screening answer, not a risk record.
        # Return a deterministic, explicitly unstored envelope instead of
        # creating a zero-score database row that search and totals would count.
        tx_count = (
            await get_container().get_transaction_repository(db).count_by_address(address, chain)
        )
        recent_events = await repo.get_recent_events(address, chain=chain, limit=5)
        return AddressRiskDetailResponse(
            id=uuid5(NAMESPACE_URL, f"fidesorigin:{chain}:{address}"),
            address=address,
            chain=chain,
            record_scope=RiskListStrategy.decision_scope(screening, risk_score, risk_factors),
            risk_score=risk_score,
            risk_level=risk_level.value,
            risk_factors=risk_factors,
            known_address=screening.known_address,
            confidence=None,
            status="NOT_STORED",
            tags=[],
            report_count=0,
            transactions_count=tx_count,
            screening=screening,
            recent_events=[RiskEventResponse.model_validate(event) for event in recent_events],
        )

    # 获取交易数量
    tx_count = await get_container().get_transaction_repository(db).count_by_address(address, chain)

    # 获取最近风险事件
    recent_events = await repo.get_recent_events(address, chain=chain, limit=5)

    tags = address_risk.tags
    return AddressRiskDetailResponse(
        id=address_risk.id,
        address=address_risk.address,
        chain=address_risk.chain,
        record_scope=RiskListStrategy.decision_scope(screening, risk_score, risk_factors),
        risk_score=risk_score,
        risk_level=risk_level.value,
        risk_factors=risk_factors,
        known_address=screening.known_address or bool(tags),
        confidence=None,
        status=address_risk.status,
        tags=tags,
        report_count=address_risk.report_count or 0,
        first_seen_at=address_risk.first_seen_at,
        last_updated_at=address_risk.last_updated_at,
        created_at=address_risk.created_at,
        transactions_count=tx_count,
        screening=screening,
        recent_events=[
            RiskEventResponse.model_validate(e) for e in recent_events
        ]
    )


@router.post(
    "/{address}/report",
    response_model=AddressRiskReportResponse,
    status_code=status.HTTP_201_CREATED,
    summary="上报可疑地址",
    description="用户上报可疑地址，系统将进行审核",
    responses={
        201: {"description": "上报成功"},
        400: {"model": ErrorResponse, "description": "请求参数错误"},
        401: {"model": ErrorResponse, "description": "未授权"},
        409: {"model": ErrorResponse, "description": "重复上报"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
        500: {"model": ErrorResponse, "description": "服务器内部错误"},
    }
)
async def report_address(
    address: str,
    report: AddressRiskReportRequest,
    db: AsyncSession = Depends(get_db),
    current_user: str = Depends(get_current_user)
) -> AddressRiskReportResponse:
    """
    上报可疑地址

    - **address**: 要举报的地址
    - **report_type**: 报告类型 (scam/phishing/hack/mixer/etc)
    - **description**: 详细描述
    - **evidence**: 证据信息（可选）
    """
    address = validate_address(address)

    # [AUDIT FIX 2026-12-09 P1] 举报端点此前无端点级限流：全局中间件只有
    #   60 req/min/IP，而每个请求都要 create_report + increment_report_count 两次写库。
    #   加按用户维度的端点级限流（每分钟 5 次）。
    if not await get_rate_limiter().is_allowed(
        f"report:{current_user}", limit=REPORT_RATE_LIMIT_PER_MINUTE
    ):
        raise RateLimitException(retry_after=60)

    repo = get_container().get_address_repository(db)

    # 检查是否已存在相同的上报
    if report.chain not in _CHAIN_ID_TO_NAME.values():
        raise ValidationException(f"Unsupported chain: {report.chain}")
    existing = await repo.get_pending_report_by_wallet(
        address, report.reporter_wallet, report.chain
    )

    if existing:
        raise ConflictException("该地址已有待处理的举报记录")

    # 创建举报记录
    address_report = await repo.create_report(
        address=address,
        chain=report.chain,
        report_type=report.report_type,
        description=report.description,
        evidence=report.evidence,
        reporter_email=report.reporter_email,
        reporter_wallet=report.reporter_wallet
    )

    # 更新地址举报计数
    await repo.increment_report_count(address, report.chain)

    logger.info(
        "address_reported",
        address=address,
        type=report.report_type,
        report_id=str(address_report.id)
    )

    if address_report.status is None or address_report.created_at is None:
        raise RuntimeError("Stored report is missing its status or creation time")
    return AddressRiskReportResponse(
        id=address_report.id,
        address=address,
        status=address_report.status,
        message="举报已提交，我们将尽快审核",
        created_at=address_report.created_at
    )


@router.get(
    "/{address}/events",
    response_model=list[RiskEventResponse],
    summary="获取地址风险事件",
    description="获取指定地址的历史风险事件",
    responses={
        401: {"model": ErrorResponse, "description": "未授权"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
    }
)
async def get_address_events(
    address: str,
    chain: str = Query(default="ethereum", description="链类型"),
    limit: int = Query(default=20, ge=1, le=100, description="返回数量限制"),
    severity: str | None = Query(default=None, description="严重程度过滤"),
    db: AsyncSession = Depends(get_db),
    _current_user: str = Depends(get_current_user)
) -> list[RiskEventResponse]:
    """
    获取地址风险事件历史

    - **address**: 区块链地址
    - **limit**: 返回数量，默认 20
    - **severity**: 严重程度过滤 (low/medium/high/critical)
    """
    address = validate_address(address)

    repo = get_container().get_address_repository(db)
    if chain not in _CHAIN_ID_TO_NAME.values():
        raise ValidationException(f"Unsupported chain: {chain}")
    events = await repo.get_events(address, chain=chain, limit=limit, severity=severity)

    return [RiskEventResponse.model_validate(e) for e in events]


@router.get(
    "/search",
    response_model=PaginatedResponse,
    summary="搜索地址",
    description="搜索风险地址数据库",
    responses={
        401: {"model": ErrorResponse, "description": "未授权"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
    }
)
async def search_addresses(
    query: str | None = Query(default=None, description="搜索关键词"),
    risk_level: str | None = Query(default=None, description="风险等级过滤"),
    min_score: float = Query(default=0.0, ge=0, le=100, description="最小风险评分"),
    max_score: float = Query(default=100.0, ge=0, le=100, description="最大风险评分"),
    record_scope: Literal["live", "historical_only"] = Query(
        default="live", description="默认仅返回当前记录。历史档案须明确指定 historical_only。"
    ),
    # [AUDIT FIX 2026-12-08] page 加上限：原先只有 ge=1，offset=(page-1)*page_size
    # 可任意大，单条查询即可让数据库扫描并丢弃海量行（深分页 DoS）。
    page: int = Query(default=1, ge=1, le=10000, description="页码（上限 10000）"),
    page_size: int = Query(default=20, ge=1, le=100, description="每页数量"),
    db: AsyncSession = Depends(get_db),
    _current_user: str = Depends(get_current_user)
) -> PaginatedResponse:
    """
    搜索风险地址

    - **query**: 地址关键词（支持前缀匹配）
    - **risk_level**: 风险等级过滤
    - **min_score/max_score**: 风险评分范围
    """
    repo = get_container().get_address_repository(db)

    total, items = await repo.search(
        query=query,
        risk_level=risk_level,
        min_score=min_score,
        max_score=max_score,
        record_scope=record_scope,
        page=page,
        page_size=page_size
    )

    pages = (total + page_size - 1) // page_size

    return PaginatedResponse(
        total=total,
        page=page,
        page_size=page_size,
        pages=pages,
        items=items
    )


# ==================== 管理员：举报审核 ====================
# [AUDIT FIX 2026-12-08 P1] 举报闭环。提交端点 POST /{address}/report 写死
# status="pending"，而全仓没有任何一处能把它改成 confirmed / rejected →
# ReportedAddressStrategy（risk_engine_service.py:91）的 `status == "confirmed"`
# 永远为 0：无论多少用户举报，举报规则永不触发，社区风险情报对风险分零贡献。
# 以下两个端点补上审核员侧的闭环；风险引擎的判据按产品决策保持不变。
#
# 路由形状刻意避开 `/{address}` 单段路径：现有路由为 /batch-check、/{address}/risk、
# /{address}/report、/{address}/events、/search，`/reports`（1 段）与
# `/reports/{id}/review`（3 段）都不会与它们冲突。
# 注意 security.request_signature_middleware 的 sensitive_paths 含
# "/api/v1/address/report"，因此 /reports 下的**所有方法**都要求请求签名 ——
# 对管理员端点而言这是期望行为（与 /api/v1/rules 一致）。
# 另：apps/api 网关只代理风险查询路径，不代理本组端点；运维需直连后端调用。


@router.get(
    "/reports",
    response_model=PaginatedResponse,
    summary="管理员：举报列表",
    description="分页列出举报记录，支持按状态 / 地址 / 链过滤（需 admin 角色）",
    responses={
        200: {"description": "成功获取举报列表"},
        400: {"model": ErrorResponse, "description": "过滤参数非法"},
        401: {"model": ErrorResponse, "description": "未授权或非管理员"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
    },
)
async def list_address_reports(
    # 参数名避开模块级 `status`（fastapi.status），用 alias 保持查询串仍为 ?status=
    status_filter: str | None = Query(
        default=None,
        alias="status",
        description="状态过滤：pending / confirmed / rejected",
    ),
    address: str | None = Query(default=None, description="按被举报地址精确过滤"),
    chain: str | None = Query(default=None, description="按链过滤"),
    page: int = Query(default=1, ge=1, le=10000, description="页码（上限 10000）"),
    page_size: int = Query(default=20, ge=1, le=100, description="每页数量"),
    db: AsyncSession = Depends(get_db),
    _current_admin: str = Depends(get_current_admin_user),
) -> PaginatedResponse:
    """管理员查看举报队列。

    - **status**: pending / confirmed / rejected
    - **address**: 被举报地址（大小写不敏感，库内统一小写）
    - **chain**: 链名
    """
    repo = get_container().get_address_repository(db)
    total, items = await repo.list_reports(
        status=status_filter,
        address=address,
        chain=chain,
        page=page,
        page_size=page_size,
    )

    pages = (total + page_size - 1) // page_size

    return PaginatedResponse(
        total=total,
        page=page,
        page_size=page_size,
        pages=pages,
        items=[AddressReportAdminItem.model_validate(item) for item in items],
    )


@router.post(
    "/reports/{report_id}/review",
    response_model=AddressReportReviewResponse,
    summary="管理员：审核举报",
    description="把一条 pending 举报审核为 confirmed 或 rejected（需 admin 角色）",
    responses={
        200: {"description": "审核成功"},
        400: {"model": ErrorResponse, "description": "审核结论非法"},
        401: {"model": ErrorResponse, "description": "未授权或非管理员"},
        404: {"model": ErrorResponse, "description": "举报记录不存在"},
        409: {"model": ErrorResponse, "description": "该记录已审核，不可重复审核"},
        422: {"model": ErrorResponse, "description": "请求体校验失败"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
    },
)
async def review_address_report(
    report_id: UUID,
    review: AddressReportReviewRequest,
    db: AsyncSession = Depends(get_db),
    current_admin: str = Depends(get_current_admin_user),
) -> AddressReportReviewResponse:
    """审核一条举报。

    - **report_id**: 举报记录 UUID
    - **decision**: confirmed（确认举报）/ rejected（驳回）
    - **note**: 审核备注（可选）

    仅允许从 pending 转移；已审核的记录再次提交返回 409。
    """
    repo = get_container().get_address_repository(db)
    report = await repo.review_report(
        report_id=report_id,
        decision=review.decision,
        reviewer=current_admin,
        note=review.note,
    )

    logger.info(
        "address_report_reviewed",
        report_id=str(report.id),
        address=report.address,
        decision=report.status,
        reviewer=current_admin,
    )

    if report.status is None or report.reviewed_by is None or report.reviewed_at is None:
        raise RuntimeError("Stored review is missing its decision, reviewer or timestamp")
    return AddressReportReviewResponse(
        id=report.id,
        address=report.address,
        chain=report.chain,
        status=report.status,
        reviewed_by=report.reviewed_by,
        reviewed_at=report.reviewed_at,
        review_note=report.review_note,
        message="举报已审核",
    )
