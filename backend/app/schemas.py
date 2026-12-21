"""
FidesOrigin Pydantic 数据模型（用于 API 请求/响应）
"""

import math
import re
from datetime import UTC, datetime
from typing import Any, Literal, Self
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models import REVIEW_DECISIONS
from app.validators import SUPPORTED_CHAINS, validate_address, validate_email

# ==================== 基础响应模型 ====================


class BaseResponse(BaseModel):
    """基础响应模型"""

    model_config = ConfigDict(from_attributes=True)


class PaginatedResponse(BaseModel):
    """分页响应模型"""

    total: int = Field(..., description="总记录数")
    page: int = Field(..., description="当前页码")
    page_size: int = Field(..., description="每页大小")
    pages: int = Field(..., description="总页数")
    items: list[Any] = Field(..., description="数据列表")


# ==================== 地址风险相关模型 ====================


class RiskFactor(BaseModel):
    """风险因子模型

    [AUDIT FIX 2026-12-08 P1] weight 的契约是 0..1（归一化权重）。
    历史遗留的 risk_rules.risk_weight 允许到 10（API 曾用 le=10），若直接透传
    构造 RiskFactor 会抛 ValidationError → 外层捕获 → RiskCalculationException
    → 全站每个地址的风险接口 500（规则是全局的）。
    因此在模型边界夹取到 [0,1]：契约自洽的同时不再产生全局 500。
    """

    name: str = Field(..., description="因子名称")
    weight: float = Field(..., ge=0, le=1, description="权重（0..1 归一化）")
    score: float = Field(..., ge=0, le=100, description="评分")
    description: str | None = Field(None, description="描述")

    @field_validator("weight", mode="before")
    @classmethod
    def _clamp_weight(cls, value: Any) -> float:
        """把权重夹取到 [0,1]（非数值/非有限值按 0 处理）。"""
        try:
            weight = float(value)
        except (TypeError, ValueError):
            return 0.0
        if not math.isfinite(weight):
            return 0.0
        return min(max(weight, 0.0), 1.0)


class AddressRiskBase(BaseModel):
    """地址风险基础模型"""

    address: str = Field(..., min_length=42, max_length=42, description="区块链地址")
    chain: str = Field(default="ethereum", description="链类型")


class AddressRiskCreate(AddressRiskBase):
    """创建地址风险记录"""

    pass


class AddressRiskResponse(BaseResponse):
    """地址风险响应模型"""

    id: UUID
    address: str
    chain: str
    record_scope: Literal["live", "historical_only"] = Field(
        description=(
            "Record provenance. live means current database or chain evidence; "
            "historical_only means the record is only a discontinued archive entry."
        ),
    )
    risk_score: float = Field(..., ge=0, le=100, description="风险评分 0-100")
    risk_level: str = Field(..., description="风险等级: low/medium/high/critical/unknown")
    risk_factors: list[RiskFactor] = Field(default_factory=list, description="风险因子")
    known_address: bool = Field(default=False, description="是否存在权威风险档案")
    confidence: float | None = Field(
        default=None, ge=0, le=1, description="证据置信度；不可用时为 null"
    )
    status: str = Field(..., description="风险状态")
    tags: list[str] = Field(default_factory=list, description="标签")
    report_count: int = Field(default=0, description="被报告次数")
    first_seen_at: datetime | None = None
    last_updated_at: datetime | None = None
    created_at: datetime | None = None


class ScreeningEvidence(BaseModel):
    """List membership refers only to the named data version and coverage."""

    list_status: Literal["match", "no_match", "unknown"] = "unknown"
    quality: Literal["valid", "stale", "conflict", "unavailable"] = "unavailable"
    sources: list[str] = Field(default_factory=list)
    covered_sources: list[str] = Field(default_factory=list)
    reason_codes: list[str] = Field(default_factory=list)
    data_version: str | None = None
    evidence_at: datetime | None = None
    expires_at: datetime | None = None
    block_number: int | None = None
    block_hash: str | None = None
    root: str | None = None
    registry_flag: bool | None = None
    community_scope: Literal["historical_only"] = "historical_only"
    community_listed: bool | None = Field(
        default=None,
        description="Membership in the verified historical snapshot. Null when unavailable.",
    )
    registry_read_at: datetime | None = None
    degraded: bool = False


class ScreeningDecision(ScreeningEvidence):
    """Non-authorizing recommendation, independently of score and transaction execution."""

    schema_version: Literal["screening.v1"] = "screening.v1"
    decision_id: UUID = Field(default_factory=uuid4)
    decision_digest: str = ""
    address: str
    chain: str
    asset: str | None = None
    operation: Literal["screen", "transfer"]
    action: Literal["block", "review", "allow"]
    transaction_authorized: Literal[False] = False
    known_address: bool = False
    policy_version: str | None = None
    triggered_rule_ids: list[int] = Field(default_factory=list)
    risk_score: str
    evaluated_at: datetime
    read_at: datetime


class AddressRiskDetailResponse(AddressRiskResponse):
    """地址风险详情响应"""

    transactions_count: int = Field(default=0, description="关联交易数")
    screening: ScreeningDecision
    recent_events: list["RiskEventResponse"] = Field(
        default_factory=list, description="最近风险事件"
    )


class BatchRiskCheckRequestModel(BaseModel):
    """[AUDIT FIX 2026-09-18 R3-H8] 批量风险查询请求（与 SDK BatchRiskCheckInput 对齐）"""

    addresses: list[str] = Field(
        ..., min_length=1, max_length=100, description="地址列表（最多 100 个）"
    )
    model_config = ConfigDict(serialize_by_alias=True)
    chain_id: int | None = Field(default=None, strict=True, alias="chainId", description="链 ID（默认 11155111 Sepolia）")
    asset: str | None = Field(default=None, max_length=42)
    operation: Literal["screen", "transfer"] = "screen"
    amount: str | None = Field(default=None, description="交易金额（预留字段，当前不参与评估）")


class BatchRiskCheckResultItem(BaseResponse):
    """批量查询的单地址结果（与 SDK RiskCheckResult 对齐）"""

    index: int = Field(ge=0)
    error_code: Literal["timeout", "evaluation_failed", "invalid_address"] | None = None
    evaluation_status: Literal["completed", "invalid", "unavailable"] = Field(
        description="Completion of this item. A completed evaluation still requires evidence checks.",
    )
    record_scope: Literal["live", "historical_only", "unavailable"] = Field(
        description="Provenance of a completed result, or unavailable for any item error.",
    )
    screening: ScreeningDecision
    address: str
    chain: str
    risk_score: float
    risk_level: str
    risk_factors: list[dict[str, Any]] = Field(default_factory=list)
    known_address: bool = False
    confidence: float | None = Field(default=None, ge=0, le=1)
    timestamp: str | None = None


class BatchRiskCheckResponseModel(BaseResponse):
    """批量查询响应（与 SDK BatchRiskCheckResult 对齐）"""

    results: list[BatchRiskCheckResultItem]
    summary: dict[str, int]


class AddressRiskReportRequest(BaseModel):
    """上报可疑地址请求"""

    address: str = Field(..., min_length=42, max_length=42, description="可疑地址")
    chain: str = Field(default="ethereum", description="链类型")
    report_type: str = Field(..., min_length=1, max_length=100, description="报告类型: scam/phishing/hack/etc")
    description: str = Field(..., min_length=10, max_length=5000, description="详细描述")
    evidence: dict[str, Any] | None = Field(default=None, description="证据信息")
    reporter_email: str | None = Field(None, max_length=254, description="报告人邮箱")
    reporter_wallet: str | None = Field(None, max_length=42, description="报告人钱包地址")

    @field_validator("reporter_email")
    @classmethod
    def _validate_reporter_email(cls, v: str | None) -> str | None:
        """[AUDIT FIX 2026-12-08] 举报人邮箱做格式校验（与 ContactRequest 一致）。

        注意：pydantic v2 只把 ValueError/AssertionError 转成 422，
        ValidationException 会直接穿透成 500，因此这里必须转成 ValueError。
        """
        if v is None or not v.strip():
            return None
        try:
            return validate_email(v)
        except Exception as exc:
            raise ValueError("Invalid reporter_email format") from exc

    @field_validator("reporter_wallet")
    @classmethod
    def _validate_reporter_wallet(cls, v: str | None) -> str | None:
        """[AUDIT FIX 2026-12-08] 举报人钱包必须是合法 EVM 地址。

        去重键就是 reporter_wallet（address_repository.get_pending_report_by_wallet）。
        不校验时任意字符串都能绕过「同一举报人不得重复举报」，把 report_count
        与 address_reports 行数刷到任意值。
        """
        if v is None or not v.strip():
            return None
        try:
            return validate_address(v)
        except Exception as exc:
            raise ValueError("Invalid reporter_wallet address") from exc

    @field_validator("address")
    @classmethod
    def validate_address(cls, v: str) -> str:
        if not v.startswith("0x"):
            raise ValueError("地址必须以 0x 开头")
        if len(v) != 42:
            raise ValueError("地址长度必须为 42 个字符")
        return v.lower()


class AddressRiskReportResponse(BaseResponse):
    """上报可疑地址响应"""

    id: UUID
    address: str
    status: str = Field(..., description="处理状态")
    message: str = Field(..., description="提示信息")
    created_at: datetime


# ==================== 举报审核（管理员） ====================


class AddressReportReviewRequest(BaseModel):
    """管理员审核举报请求"""

    decision: str = Field(
        ..., description="审核结论：confirmed（确认举报）或 rejected（驳回）"
    )
    note: str | None = Field(
        default=None, max_length=2000, description="审核备注（可选）"
    )

    @field_validator("decision")
    @classmethod
    def _validate_decision(cls, v: str) -> str:
        """只接受状态机里的两个终态。

        注意：pydantic v2 只把 ValueError/AssertionError 转成 422，
        ValidationException 会直接穿透成 500，因此这里必须转成 ValueError。
        """
        normalized = (v or "").strip().lower()
        if normalized not in REVIEW_DECISIONS:
            raise ValueError(
                f"decision must be one of: {', '.join(REVIEW_DECISIONS)}"
            )
        return normalized


class AddressReportAdminItem(BaseResponse):
    """管理员视角的单条举报记录（含举报人 PII，仅管理员端点返回）"""

    id: UUID
    address: str
    chain: str
    report_type: str
    description: str | None = None
    evidence: dict[str, Any] | None = None
    reporter_email: str | None = None
    reporter_wallet: str | None = None
    status: str
    reviewed_by: str | None = None
    reviewed_at: datetime | None = None
    review_note: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class AddressReportReviewResponse(BaseResponse):
    """管理员审核举报响应"""

    id: UUID
    address: str
    chain: str
    status: str = Field(..., description="审核后的状态：confirmed / rejected")
    reviewed_by: str = Field(..., description="审核人（JWT 用户名）")
    reviewed_at: datetime
    review_note: str | None = None
    message: str = Field(..., description="提示信息")


# ==================== 交易相关模型 ====================


class TransactionBase(BaseModel):
    """交易基础模型"""

    tx_hash: str = Field(..., description="交易哈希")
    chain: str = Field(default="ethereum", description="链类型")


class TransactionResponse(BaseResponse):
    """交易响应模型"""

    # [2026-09-20] id 改为 Optional：blockscout 回退路径（DB 无记录、从上游取）
    # 构造 TransactionResponse(id=None) —— 原 id:int 不可空导致该成功路径恒 500，
    # 且因测试被 skip 从未暴露。DB 路径的 id 仍为 BigInteger 整型。
    id: int | None = None
    tx_hash: str
    chain: str
    address: str
    from_address: str
    to_address: str
    value: str = Field(..., description="交易金额（wei）")
    value_eth: float = Field(..., description="交易金额（ETH）")
    gas_price: str | None = None
    gas_used: int | None = None
    block_number: int
    block_timestamp: datetime
    risk_score: float = Field(..., ge=0, le=100)
    risk_level: str
    risk_indicators: list[dict[str, Any]] = Field(default_factory=list)
    status: str
    analyzed_at: datetime | None = None
    created_at: datetime


class TransactionRiskResponse(BaseResponse):
    """交易风险响应"""

    tx_hash: str
    chain: str
    risk_score: float = Field(..., ge=0, le=100)
    risk_level: str
    indicators: list[dict[str, Any]] = Field(default_factory=list, description="风险指标")
    related_addresses: list[AddressRiskResponse] = Field(
        default_factory=list, description="关联地址风险"
    )
    analysis_summary: str = Field(..., description="分析摘要")


class TransactionMonitorRequest(BaseModel):
    """交易监控请求"""

    addresses: list[str] = Field(..., min_length=1, max_length=100, description="要监控的地址列表")
    min_risk_level: str = Field(default="medium", description="最小风险等级")
    include_pending: bool = Field(default=True, description="是否包含待确认交易")


# ==================== 风险规则相关模型 ====================


class RiskRuleBase(BaseModel):
    """风险规则基础模型"""

    name: str = Field(..., min_length=3, max_length=100, description="规则名称")
    description: str | None = Field(None, max_length=1000, description="规则描述")
    rule_type: str = Field(..., description="规则类型")
    category: str = Field(..., description="规则类别")
    condition: dict[str, Any] = Field(..., description="规则条件配置")
    # [AUDIT FIX 2026-12-08 P1] 权重契约收紧为 0..1，与 RiskFactor.weight 及
    # 风险引擎的夹取语义一致（旧值 le=10 会让 weight>1 的规则命中即 500）。
    risk_weight: float = Field(default=1.0, ge=0, le=1, description="风险权重（0..1）")
    risk_score_impact: float = Field(default=0.0, ge=-100, le=100, description="风险评分影响")
    priority: int = Field(default=100, ge=1, le=1000, description="优先级")

    @field_validator("rule_type")
    @classmethod
    def validate_rule_type(cls, value: str) -> str:
        normalized = value.upper()
        allowed = {"PATTERN", "THRESHOLD", "ML_MODEL", "MANUAL"}
        if normalized not in allowed:
            raise ValueError(f"rule_type must be one of {sorted(allowed)}")
        return normalized

    @model_validator(mode="after")
    def validate_strategy_thresholds(self) -> Self:
        checks = {
            "high_frequency_transactions": "max_transactions_per_hour",
            "new_address": "min_days",
            "large_amount_transfer": "threshold_eth",
        }
        field = checks.get(self.name)
        if field is None:
            return self
        value = self.condition.get(field, 10 if field == "max_transactions_per_hour" else 7 if field == "min_days" else 100)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
            raise ValueError(f"condition.{field} must be a finite positive number")
        return self


class RiskRuleCreate(RiskRuleBase):
    """创建风险规则"""

    is_active: bool = Field(default=True, strict=True, description="未实现的条件仅可保存为禁用草案")


class RiskRuleUpdate(BaseModel):
    """更新风险规则"""

    name: str | None = Field(None, min_length=3, max_length=100)
    description: str | None = Field(None, max_length=1000)
    condition: dict[str, Any] | None = None
    # [AUDIT FIX 2026-12-08 P1] 同 RiskRuleBase：权重契约 0..1
    risk_weight: float | None = Field(None, ge=0, le=1)
    risk_score_impact: float | None = Field(None, ge=-100, le=100)
    is_active: bool | None = None
    priority: int | None = Field(None, ge=1, le=1000)
    tags: list[str] | None = None


# [AUDIT FIX 2026-12-08 P1] 审计主体（created_by/updated_by）曾经直接落库
# API Key 明文并在响应中回显。此处按"不透明令牌形状"识别疑似密钥并遮蔽，
# 兼容修复前已经写入的历史脏数据。
_OPAQUE_TOKEN_PRINCIPAL = re.compile(r"^[A-Za-z0-9_\-]{32,}$")
_SAFE_PRINCIPAL_PREFIXES = ("apikey:", "user:", "jwt:")


def redact_principal(value: str | None) -> str | None:
    """遮蔽疑似以明文存储的 API Key / 令牌，保留用户名等安全主体。"""
    if value is None or not isinstance(value, str):
        return value
    stripped = value.strip()
    if not stripped:
        return value
    if stripped.startswith(_SAFE_PRINCIPAL_PREFIXES):
        return stripped
    if _OPAQUE_TOKEN_PRINCIPAL.match(stripped):
        return "***"
    return value


class RiskRuleResponse(BaseResponse):
    """风险规则响应"""

    id: int
    name: str
    description: str | None
    rule_type: str
    category: str
    condition: dict[str, Any] | None = None
    risk_weight: float | None = None
    risk_score_impact: float | None = None
    is_active: bool
    priority: int
    tags: list[str] | None = None
    created_by: str | None
    updated_by: str | None = None
    created_at: datetime
    updated_at: datetime

    @field_validator("created_by", "updated_by")
    @classmethod
    def _redact_audit_principal(cls, value: str | None) -> str | None:
        """响应中不得回显明文 API Key。"""
        return redact_principal(value)


class RiskRuleListResponse(BaseModel):
    """风险规则列表响应"""

    total: int
    items: list[RiskRuleResponse]


# ==================== 风险事件相关模型 ====================


class RiskEventResponse(BaseResponse):
    """风险事件响应"""

    # [AUDIT FIX 2026-09-18 R3-H6] 与 models.RiskEvent 对齐：id 为 BigInteger
    # （原声明 UUID 必触发 ValidationError 500）；description/details 均可空。
    id: int
    event_type: str
    severity: str
    address: str
    chain: str | None = None
    tx_hash: str | None
    description: str | None = None
    details: dict[str, Any] | None = None
    triggered_rules: list[str]
    is_notified: bool
    created_at: datetime


# ==================== 监控相关模型 ====================


class MonitorScope(BaseModel):
    """Versioned topic selected by the client. The server owns tenant identity."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    chain: str
    asset: str = Field(pattern=r"^(native|0x[0-9a-f]{40})$")
    purpose: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    policy_version: str = Field(pattern=r"^[a-f0-9]{64}$")
    data_version: str = Field(pattern=r"^[a-f0-9]{64}$")

    @field_validator("chain")
    @classmethod
    def supported_chain(cls, chain: str) -> str:
        if chain not in SUPPORTED_CHAINS:
            raise ValueError("Unsupported chain")
        return chain


class MonitorStreamMessage(BaseModel):
    """监控流消息"""

    model_config = ConfigDict(extra="forbid")
    scope: MonitorScope | None = None
    tenant_id: int | None = Field(default=None, gt=0, strict=True, exclude=True)
    type: str = Field(..., description="消息类型: transaction/risk_alert/system")
    timestamp: datetime = Field(default_factory=lambda: datetime.now(UTC))
    data: dict[str, Any] = Field(..., description="消息数据")


class MonitorSubscription(BaseModel):
    """监控订阅配置"""

    scope: MonitorScope | None = None
    tenant_id: int | None = Field(default=None, gt=0, strict=True, exclude=True)
    addresses: list[str] = Field(default_factory=list, description="订阅的地址")
    min_risk_score: float = Field(default=0.0, ge=0, le=100, description="最小风险评分")
    event_types: list[str] = Field(
        default_factory=lambda: ["transaction", "risk_alert", "compliance_alert"],
        description="事件类型",
    )


# ==================== 通用模型 ====================


class HealthCheckResponse(BaseModel):
    """健康检查响应"""

    status: str = Field(..., description="服务状态")
    version: str = Field(..., description="版本号")
    timestamp: datetime = Field(default_factory=lambda: datetime.now(UTC))
    database: str = Field(..., description="数据库状态")
    services: dict[str, str] = Field(default_factory=dict, description="服务状态")


class ErrorResponse(BaseModel):
    """错误响应

    [AUDIT FIX 2026-12-08] 与 app.core.exceptions.error_envelope 的实际输出对齐：
    顶层 {code, message} + error 对象（内含 code/message/details/trace_id）。
    原声明 `error: str` 与实际响应（error 是 dict）不符，且缺少顶层 code、
    多了实际不存在的 timestamp —— 按此生成的客户端代码解析错误响应会抛类型错误。
    """

    code: str = Field(..., description="错误码（与 error.code 相同）")
    message: str = Field(..., description="错误消息（与 error.message 相同）")
    error: dict[str, Any] = Field(..., description="完整错误对象")


class APIInfoResponse(BaseModel):
    """API 信息响应"""

    name: str
    version: str
    description: str
    docs_url: str
    endpoints: dict[str, str]
