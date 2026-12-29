"""
FidesOrigin 规则 Controller（重构版）
API 层：处理 HTTP 请求，委托 Service 层处理业务逻辑
"""
import hashlib
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.controllers.request_types import HTTPRequest
from app.core.di import get_container, get_db
from app.core.exceptions import NotFoundException, ValidationException
from app.core.logging import get_logger
from app.core.security import get_current_admin_user, get_current_user
from app.repositories.rule_repository import RuleRepository
from app.schemas import (
    ErrorResponse,
    PaginatedResponse,
    RiskRuleCreate,
    RiskRuleResponse,
    RiskRuleUpdate,
)

logger = get_logger(__name__)
router = APIRouter(prefix="/api/v1/rules", tags=["风险规则"])


class RulePage(PaginatedResponse):
    """Confirm the effective filter even on pages without any rule rows."""

    applied_status: Literal["active", "inactive", "all"]


def get_rule_repo(db: AsyncSession = Depends(get_db)) -> RuleRepository:
    """获取规则 Repository 依赖"""
    return get_container().get_rule_repository(db)


def _resolve_audit_principal(request: HTTPRequest, current_user: str) -> str:
    """解析一个可安全落库 / 回显 / 记日志的审计主体。

    [AUDIT FIX 2026-12-08 P1] get_current_user 在 API Key 模式下可能仍返回
    原始 key（并行代理正在把它改为 `apikey:<id>`）。这里不信任该字符串本身：
    只要请求携带 X-API-Key，就只持久化 key 的不可逆指纹——明文 key 不会被
    写库、不会被 API 响应回显、也不会进日志。
    """
    raw_key = request.headers.get("X-API-Key")
    if raw_key:
        if current_user.startswith("apikey:"):
            # 已经是安全的主体标识（并行代理的新行为）
            return current_user
        digest = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:12]
        return f"apikey:{digest}"
    # JWT 模式：主体是用户名，本身不是密钥
    return current_user


@router.get(
    "/",
    response_model=RulePage,
    summary="获取规则列表",
    description="获取所有风险规则列表，支持过滤和分页",
    responses={
        200: {"description": "成功获取规则列表"},
        401: {"model": ErrorResponse, "description": "未授权"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
        500: {"model": ErrorResponse, "description": "服务器内部错误"},
    }
)
async def get_rules(
    request: HTTPRequest,
    active_only: bool | None = Query(default=None, description="默认仅启用，false 包含停用的规则"),
    rule_status: Literal["active", "inactive"] | None = Query(default=None, alias="status"),
    category: str | None = Query(default=None, description="按类别过滤"),
    rule_type: str | None = Query(default=None, description="按类型过滤"),
    # [AUDIT FIX 2026-12-08] page 加上限：原先只有 ge=1，offset=(page-1)*page_size
    # 可任意大，单条查询即可让数据库扫描并丢弃海量行（深分页 DoS）。
    page: int = Query(default=1, ge=1, le=10000, description="页码（上限 10000）"),
    page_size: int = Query(default=20, ge=1, le=100, description="每页数量"),
    limit: int | None = Query(default=None, ge=1, le=100, deprecated=True),
    offset: int | None = Query(default=None, ge=0, deprecated=True),
    repo: RuleRepository = Depends(get_rule_repo),
    _current_user: str = Depends(get_current_user)
) -> RulePage:
    """
    获取风险规则列表

    - **active_only**: 是否只显示启用的规则，默认 true，false 返回所有状态
    - **status**: 仅返回指定状态的规则，不能与 active_only 同时使用
    - **category**: 按类别过滤
    - **rule_type**: 按规则类型过滤
    - **page**: 页码，默认 1
    - **page_size**: 每页数量，默认 20
    """
    if rule_status is not None and active_only is not None:
        raise ValidationException("Use either status or active_only")
    if limit is not None and "page_size" in request.query_params:
        raise ValidationException("Use either limit or page_size")
    if limit is not None:
        page_size = limit
    if offset is not None:
        if "page" in request.query_params:
            raise ValidationException("Use either page or offset")
        if limit is None and "page_size" not in request.query_params:
            page_size = 50  # Legacy gateway offset default.
        if offset % page_size or offset // page_size >= 10000:
            raise ValidationException("Offset must identify a whole page between 1 and 10000")
        page = offset // page_size + 1

    is_active = None if active_only is False else rule_status != "inactive"
    total, items = await repo.list(
        is_active=is_active,
        category=category,
        rule_type=rule_type,
        page=page,
        page_size=page_size
    )

    pages = (total + page_size - 1) // page_size

    return RulePage(
        applied_status="all" if is_active is None else "active" if is_active else "inactive",
        total=total,
        page=page,
        page_size=page_size,
        pages=pages,
        items=[RiskRuleResponse.model_validate(rule) for rule in items]
    )


@router.get(
    "/categories",
    response_model=list[str],
    summary="获取规则类别列表",
    description="获取所有可用的规则类别",
    responses={
        401: {"model": ErrorResponse, "description": "未授权"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
    }
)
async def get_rule_categories(
    repo: RuleRepository = Depends(get_rule_repo),
    _current_user: str = Depends(get_current_user)
) -> list[str]:
    """获取规则类别列表"""
    return await repo.get_categories()


@router.get(
    "/{rule_id}",
    response_model=RiskRuleResponse,
    summary="获取规则详情",
    description="获取指定规则的详细信息",
    responses={
        200: {"description": "成功获取规则详情"},
        401: {"model": ErrorResponse, "description": "未授权"},
        404: {"model": ErrorResponse, "description": "规则未找到"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
        500: {"model": ErrorResponse, "description": "服务器内部错误"},
    }
)
async def get_rule(
    rule_id: Annotated[int, Path(le=9223372036854775807)],
    repo: RuleRepository = Depends(get_rule_repo),
    _current_user: str = Depends(get_current_user)
) -> RiskRuleResponse:
    """
    获取规则详情

    - **rule_id**: 规则 ID
    """
    rule = await repo.get_by_id(rule_id)

    if not rule:
        raise NotFoundException("RiskRule", str(rule_id))

    return RiskRuleResponse.model_validate(rule)


@router.post(
    "/",
    response_model=RiskRuleResponse,
    status_code=status.HTTP_201_CREATED,
    summary="创建风险规则",
    description="创建新的风险规则",
    responses={
        201: {"description": "规则创建成功"},
        400: {"model": ErrorResponse, "description": "请求参数错误"},
        401: {"model": ErrorResponse, "description": "未授权"},
        409: {"model": ErrorResponse, "description": "规则名称已存在"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
        500: {"model": ErrorResponse, "description": "服务器内部错误"},
    }
)
async def create_rule(
    request: HTTPRequest,
    rule: RiskRuleCreate,
    repo: RuleRepository = Depends(get_rule_repo),
    current_admin: str = Depends(get_current_admin_user)
) -> RiskRuleResponse:
    """
    创建风险规则

    - **name**: 规则名称（唯一）
    - **description**: 规则描述
    - **rule_type**: 规则类型
    - **category**: 规则类别
    - **condition**: 规则条件配置（JSON）
    - **risk_weight**: 风险权重 (0-1，与 schemas.RiskRuleBase 的 ge=0/le=1 一致)
    - **risk_score_impact**: 风险评分影响 (-100 到 100)
    - **priority**: 优先级 (1-1000，越小越优先)
    """
    new_rule = await repo.create(
        name=rule.name,
        description=rule.description,
        rule_type=rule.rule_type,
        category=rule.category,
        condition=rule.condition,
        risk_weight=rule.risk_weight,
        risk_score_impact=rule.risk_score_impact,
        priority=rule.priority,
        is_active=rule.is_active,
        tags=[],
        created_by=_resolve_audit_principal(request, current_admin)
    )

    return RiskRuleResponse.model_validate(new_rule)


@router.post(
    "/drafts",
    response_model=RiskRuleResponse,
    status_code=status.HTTP_201_CREATED,
    summary="仅保存禁用的规则草案",
)
async def create_draft_rule(
    request: HTTPRequest,
    rule: RiskRuleCreate,
    repo: RuleRepository = Depends(get_rule_repo),
    current_admin: str = Depends(get_current_admin_user),
) -> RiskRuleResponse:
    """A dedicated path makes a rolling deployment fail closed on older servers."""
    if rule.is_active is not False:
        raise ValidationException("A draft requires explicit is_active=false", field="is_active")
    return await create_rule(request, rule, repo, current_admin)


@router.patch(
    "/{rule_id}",
    response_model=RiskRuleResponse,
    summary="更新规则配置",
    description="更新指定规则的配置",
    responses={
        200: {"description": "规则更新成功"},
        400: {"model": ErrorResponse, "description": "请求参数错误"},
        401: {"model": ErrorResponse, "description": "未授权"},
        404: {"model": ErrorResponse, "description": "规则未找到"},
        409: {"model": ErrorResponse, "description": "规则名称已存在"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
        500: {"model": ErrorResponse, "description": "服务器内部错误"},
    }
)
async def update_rule(
    request: HTTPRequest,
    rule_id: Annotated[int, Path(le=9223372036854775807)],
    rule_update: RiskRuleUpdate,
    repo: RuleRepository = Depends(get_rule_repo),
    current_admin: str = Depends(get_current_admin_user)
) -> RiskRuleResponse:
    """
    更新风险规则

    - **rule_id**: 规则 ID
    - **name**: 规则名称（可选）
    - **description**: 规则描述（可选）
    - **condition**: 规则条件（可选）
    - **risk_weight**: 风险权重（可选）
    - **risk_score_impact**: 风险评分影响（可选）
    - **is_active**: 是否启用（可选）
    - **priority**: 优先级（可选）
    - **tags**: 标签列表（可选）
    """
    updated = await repo.update(
        rule_id=rule_id,
        name=rule_update.name,
        description=rule_update.description,
        condition=rule_update.condition,
        risk_weight=rule_update.risk_weight,
        risk_score_impact=rule_update.risk_score_impact,
        is_active=rule_update.is_active,
        priority=rule_update.priority,
        tags=rule_update.tags,
        updated_by=_resolve_audit_principal(request, current_admin)
    )

    return RiskRuleResponse.model_validate(updated)


@router.delete(
    "/{rule_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除风险规则",
    description="删除指定的风险规则",
    responses={
        204: {"description": "规则删除成功"},
        401: {"model": ErrorResponse, "description": "未授权"},
        404: {"model": ErrorResponse, "description": "规则未找到"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
        500: {"model": ErrorResponse, "description": "服务器内部错误"},
    }
)
async def delete_rule(
    rule_id: Annotated[int, Path(le=9223372036854775807)],
    repo: RuleRepository = Depends(get_rule_repo),
    _current_admin: str = Depends(get_current_admin_user)
) -> None:
    """
    删除风险规则

    - **rule_id**: 规则 ID
    """
    await repo.delete(rule_id)


@router.post(
    "/{rule_id}/toggle",
    response_model=RiskRuleResponse,
    summary="切换规则状态",
    description="启用或禁用指定规则",
    responses={
        401: {"model": ErrorResponse, "description": "未授权"},
        429: {"model": ErrorResponse, "description": "请求过于频繁"},
    }
)
async def toggle_rule(
    request: HTTPRequest,
    rule_id: Annotated[int, Path(le=9223372036854775807)],
    repo: RuleRepository = Depends(get_rule_repo),
    current_admin: str = Depends(get_current_admin_user)
) -> RiskRuleResponse:
    """
    切换规则启用状态

    - **rule_id**: 规则 ID
    """
    rule = await repo.toggle(
        rule_id, updated_by=_resolve_audit_principal(request, current_admin)
    )
    return RiskRuleResponse.model_validate(rule)
