"""
FidesOrigin SQLAlchemy ORM 模型
区块链风险分析平台数据库模型
"""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, ENUM, INET, JSONB, UUID
from sqlalchemy.orm import DynamicMapped, Mapped, mapped_column, relationship

from app.core.enums import NamedStrEnum

from .database import Base

# ============================================
# 枚举类型定义
# ============================================

class RiskLevel(NamedStrEnum):
    """风险等级枚举"""
    LOW = "LOW"
    MEDIUM = "MEDIUM"
    HIGH = "HIGH"
    CRITICAL = "CRITICAL"
    UNKNOWN = "UNKNOWN"

class EventStatus(NamedStrEnum):
    """事件状态枚举"""
    PENDING = "PENDING"
    CONFIRMED = "CONFIRMED"
    FALSE_POSITIVE = "FALSE_POSITIVE"
    UNDER_REVIEW = "UNDER_REVIEW"

class RuleType(NamedStrEnum):
    """规则类型枚举"""
    PATTERN = "PATTERN"
    THRESHOLD = "THRESHOLD"
    ML_MODEL = "ML_MODEL"
    MANUAL = "MANUAL"

class AuditAction(NamedStrEnum):
    """审计动作枚举"""
    CREATE = "CREATE"
    UPDATE = "UPDATE"
    DELETE = "DELETE"
    LOGIN = "LOGIN"
    LOGOUT = "LOGOUT"
    EXPORT = "EXPORT"

class RiskStatus(NamedStrEnum):
    """风险状态枚举（兼容 AddressRepository）"""
    PENDING = "PENDING"
    CONFIRMED = "CONFIRMED"
    FALSE_POSITIVE = "FALSE_POSITIVE"
    UNDER_REVIEW = "UNDER_REVIEW"


# ============================================
# 核心模型
# ============================================

class APIKey(Base):
    """API密钥模型"""
    __tablename__ = "api_keys"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    # [MEDIUM-1 FIX] key_hash 已废弃：原 unsalted SHA-256 不安全且冗余。
    # 保留字段仅用于兼容旧数据，nullable=True，unique 约束已移除。
    key_hash: Mapped[str | None] = mapped_column(String(255), nullable=True, unique=False)
    # [CRITICAL Fix #5] key_lookup_hash 使用 HMAC-SHA256(pepper + key) 用于安全查找
    key_lookup_hash: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True, comment="HMAC-SHA256(pepper, key) 查找哈希")
    name: Mapped[str | None] = mapped_column(String(100))
    is_active: Mapped[bool | None] = mapped_column(Boolean, default=True)
    rate_limit: Mapped[int | None] = mapped_column(Integer, default=1000)
    # [CRITICAL Fix #3] 添加 expires_at 字段支持密钥过期
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, comment="API Key 过期时间，NULL 表示永不过期")
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    request_count: Mapped[int | None] = mapped_column(Integer, default=0)

    def __repr__(self) -> str:
        return f"<APIKey(id={self.id}, name={self.name}, is_active={self.is_active})>"


class Address(Base):
    """地址模型 - 存储区块链地址的基础信息、风险评分和标签"""
    __tablename__ = "addresses"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    address: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    chain: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    address_type: Mapped[str | None] = mapped_column(String(50))

    # 风险评分
    risk_score: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), default=Decimal("0.00"), index=True)
    risk_level: Mapped[RiskLevel | None] = mapped_column(ENUM(RiskLevel, name="risk_level"), default=RiskLevel.UNKNOWN, index=True)
    risk_factors: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)

    # 标签系统
    tags: Mapped[list[str] | None] = mapped_column(ARRAY(String), default=list)
    entity_name: Mapped[str | None] = mapped_column(String(255), index=True)
    entity_category: Mapped[str | None] = mapped_column(String(100))

    # 统计数据
    total_transactions: Mapped[int | None] = mapped_column(Integer, default=0)
    total_volume_usd: Mapped[Decimal | None] = mapped_column(Numeric(24, 8), default=Decimal("0"))
    first_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # [M-1 Fix] 使用 meta_info 而非 metadata 作为字段名，
    # 因为 SQLAlchemy 内部使用 metadata 属性管理表结构元数据（Base.metadata），
    # 若模型也定义 metadata 列会导致命名冲突和不可预期的行为。
    meta_info: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)

    # 审计字段
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    created_by: Mapped[str | None] = mapped_column(String(255), default="system")
    updated_by: Mapped[str | None] = mapped_column(String(255), default="system")

    # 软删除
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_active: Mapped[bool | None] = mapped_column(Boolean, default=True)

    # 关系
    incoming_transactions: DynamicMapped["Transaction"] = relationship(
        "Transaction",
        foreign_keys="Transaction.to_address_id",
        back_populates="to_address_obj",
        lazy="dynamic"
    )
    outgoing_transactions: DynamicMapped["Transaction"] = relationship(
        "Transaction",
        foreign_keys="Transaction.from_address_id",
        back_populates="from_address_obj",
        lazy="dynamic"
    )
    risk_events: DynamicMapped["RiskEvent"] = relationship("RiskEvent", back_populates="address_obj", lazy="dynamic")

    __table_args__ = (
        UniqueConstraint("address", "chain", name="uix_address_chain"),
        Index("ix_addresses_risk_score_active", "risk_score", postgresql_where="deleted_at IS NULL"),
        Index("ix_addresses_tags", "tags", postgresql_using="gin"),
    )

    def __repr__(self) -> str:
        return f"<Address(id={self.id}, address={self.address}, chain={self.chain})>"

    # 提供 metadata 属性的兼容访问
    @property
    def extra_metadata(self) -> dict[str, object] | None:
        return self.meta_info

    @extra_metadata.setter
    def extra_metadata(self, value: dict[str, object] | None) -> None:
        self.meta_info = value


class DailySyncAttempt(Base):
    """Status of each collection attempt, including failures before publication."""

    __tablename__ = "daily_sync_attempts"

    chain: Mapped[str] = mapped_column(String(50), primary_key=True)
    run_id: Mapped[str] = mapped_column(Text, primary_key=True)
    schedule_day: Mapped[date | None] = mapped_column(Date)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[Literal["started", "published", "failed"]] = mapped_column(Text)
    version: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        UniqueConstraint("chain", "schedule_day", name="uq_daily_attempt_schedule"),
        CheckConstraint(
            "status IN ('started', 'published', 'failed')", name="ck_daily_attempt_status"
        ),
        Index("ix_daily_attempt_started", "chain", "started_at"),
    )


class DailySyncRelease(Base):
    """Publication journal and the single activated snapshot of each chain."""

    __tablename__ = "daily_sync_releases"

    chain: Mapped[str] = mapped_column(String(50), primary_key=True)
    version: Mapped[str] = mapped_column(Text, primary_key=True)
    previous_version: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text)
    manifest: Mapped[dict[str, object]] = mapped_column(JSONB)
    journal: Mapped[list[dict[str, object]]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    activated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    block_number: Mapped[int | None] = mapped_column(BigInteger)
    block_hash: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        CheckConstraint(
            "status IN ('prepared', 'active', 'superseded', 'abandoned')",
            name="ck_daily_sync_status",
        ),
        CheckConstraint(
            "status <> 'active' OR (activated_at IS NOT NULL AND block_number IS NOT NULL "
            "AND block_number >= 0 AND block_hash IS NOT NULL "
            "AND block_hash ~ '^0x[0-9a-fA-F]{64}$')",
            name="ck_daily_sync_active_block",
        ),
        Index("uq_daily_sync_active_chain", "chain", unique=True, postgresql_where=text("status = 'active'")),
    )


class DailySyncOutbox(Base):
    """Committed activation notifications have a stable (chain, version) identity."""

    __tablename__ = "daily_sync_outbox"

    chain: Mapped[str] = mapped_column(String(50), primary_key=True)
    version: Mapped[str] = mapped_column(Text, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        ForeignKeyConstraint(
            ["chain", "version"], ["daily_sync_releases.chain", "daily_sync_releases.version"]
        ),
    )


class MonitorReviewEvent(Base):
    """Append-only review receipts. Scope identifiers are keyed, never public addresses."""

    __tablename__ = "monitor_review_events"

    sequence: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    scope_id: Mapped[str] = mapped_column(String(64))
    request_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    input_digest: Mapped[str] = mapped_column(String(64))
    receipt: Mapped[dict[str, object]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("scope_id", "request_id", name="uq_review_scope_request"),
        Index("ix_review_scope_sequence", "scope_id", "sequence"),
    )


class AddressRisk(Base):
    """地址风险记录（兼容 AddressRepository）"""
    __tablename__ = "address_risks"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    address: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    chain: Mapped[str] = mapped_column(String(50), nullable=False, default="ethereum")

    risk_score: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), default=Decimal("0.00"))
    risk_level: Mapped[str | None] = mapped_column(String(20), default="LOW")
    risk_factors: Mapped[list[dict[str, object]] | None] = mapped_column(JSON, default=list)

    status: Mapped[str | None] = mapped_column(String(50), default=RiskStatus.PENDING)
    report_count: Mapped[int | None] = mapped_column(Integer, default=0)
    tags: Mapped[list[str] | None] = mapped_column(JSON, default=list)
    first_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("address", "chain", name="uix_address_risk_address_chain"),
        # [AUDIT FIX 2026-12-08] dashboard.py / public.py 的
        # `WHERE risk_level IN ('HIGH','CRITICAL')` 与 address_repository.search 的
        # `ORDER BY risk_score DESC` 原本都无索引可用 -> 全表扫描 / 全表排序。
        # public.py 的 /api/v1/public/stats 免鉴权，等于把全表扫描暴露给任意客户端。
        Index("ix_address_risks_risk_level", "risk_level"),
        Index("ix_address_risks_risk_score", "risk_score"),
    )


# [AUDIT FIX 2026-12-08 P1] 举报状态机取值。仓储层的 review_report 只允许
# 从 REPORT_STATUS_PENDING 转移到 REVIEW_DECISIONS 之一（条件 UPDATE 原子生效），
# 避免「已审核记录被二次改判」与并发审核互相覆盖。
REPORT_STATUS_PENDING = "pending"
REPORT_STATUS_CONFIRMED = "confirmed"
REPORT_STATUS_REJECTED = "rejected"
REPORT_STATUSES = (
    REPORT_STATUS_PENDING,
    REPORT_STATUS_CONFIRMED,
    REPORT_STATUS_REJECTED,
)
REVIEW_DECISIONS = (REPORT_STATUS_CONFIRMED, REPORT_STATUS_REJECTED)


class AddressReport(Base):
    """地址举报记录（兼容 AddressRepository）"""
    __tablename__ = "address_reports"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    address: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    chain: Mapped[str] = mapped_column(String(50), nullable=False, default="ethereum")

    report_type: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    evidence: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)

    reporter_email: Mapped[str | None] = mapped_column(String(255))
    reporter_wallet: Mapped[str | None] = mapped_column(String(255))
    status: Mapped[str | None] = mapped_column(String(50), default=REPORT_STATUS_PENDING)

    # [AUDIT FIX 2026-12-08 P1] 审核留痕。审核端点见 app/controllers/addresses.py 的
    # POST /api/v1/address/reports/{id}/review，迁移见
    # alembic/versions/008_address_report_review.py。三列均可空：
    # 未审核（pending）与历史遗留记录没有审核人。
    reviewed_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class ContactInquiry(Base):
    """官网联系表单收单记录（[Contact Fix] 新增）"""
    __tablename__ = "contact_inquiries"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    email: Mapped[str] = mapped_column(String(255), nullable=False)
    company: Mapped[str | None] = mapped_column(String(100), nullable=True)
    use_case: Mapped[str | None] = mapped_column(String(50), nullable=True)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True, comment="提交者 IP（IPv6 最长 45 字符）")
    status: Mapped[str | None] = mapped_column(String(20), default="new", comment="处理状态：new/contacted/closed")

    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Transaction(Base):
    """交易模型 - 存储区块链交易数据和风险分析结果"""
    __tablename__ = "transactions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    tx_hash: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    chain: Mapped[str] = mapped_column(String(50), nullable=False, index=True)

    # 交易参与方
    from_address: Mapped[str] = mapped_column(String(255), nullable=False)
    to_address: Mapped[str] = mapped_column(String(255), nullable=False)
    from_address_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("addresses.id", ondelete="SET NULL"))
    to_address_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("addresses.id", ondelete="SET NULL"))

    # [MEDIUM Fix #17] 添加兼容字段供 risk_engine.py 查询使用
    # risk_engine.py 通过 Transaction.address 查询，表示关联地址（from 或 to）
    address: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True, comment="关联地址（兼容字段）")

    # 交易金额（以 wei 整数存储）
    # [AUDIT FIX 2026-12-08 P0] 原为 Numeric(36,18)：最多容纳 18 位整数（上限 ≈1e18），
    # 而 1 ETH = 1e18 wei 已需 19 位整数 → 任何 ≥1 ETH 的交易写入时 PostgreSQL 抛
    # "numeric field overflow"，且被上游 except Exception 吞掉 → 接口仍返回 200 但
    # 数据静默丢失、large_amount_transfer 规则永远不成立。
    # 改为 numeric(78,18)（PostgreSQL numeric 支持的最大精度），可容纳 uint256 级 wei。
    value: Mapped[Decimal] = mapped_column(Numeric(78, 18), nullable=False)
    value_usd: Mapped[Decimal | None] = mapped_column(Numeric(24, 8))
    token_symbol: Mapped[str | None] = mapped_column(String(50))
    token_address: Mapped[str | None] = mapped_column(String(255))

    # 区块信息
    block_number: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    block_hash: Mapped[str | None] = mapped_column(String(255))
    block_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # 风险评分
    risk_score: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), default=Decimal("0.00"))
    risk_level: Mapped[RiskLevel | None] = mapped_column(ENUM(RiskLevel, name="risk_level"), default=RiskLevel.UNKNOWN)
    risk_factors: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)
    # [MEDIUM Fix #17] 添加 risk_indicators 别名字段供 schemas.py 使用
    risk_indicators: Mapped[list[dict[str, object]] | None] = mapped_column(JSON, default=list, comment="风险指标列表")

    # Gas信息
    gas_used: Mapped[int | None] = mapped_column(BigInteger)
    gas_price: Mapped[Decimal | None] = mapped_column(Numeric(36, 18))
    tx_fee_usd: Mapped[Decimal | None] = mapped_column(Numeric(24, 8))

    # 状态
    status: Mapped[str | None] = mapped_column(String(50), default="confirmed")
    is_suspicious: Mapped[bool | None] = mapped_column(Boolean, default=False)

    # [MEDIUM Fix #17] 添加 analyzed_at 字段供 schemas.py 使用
    analyzed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, comment="分析时间")

    # 审计字段
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    # 关系
    from_address_obj: Mapped[Address | None] = relationship("Address", foreign_keys=[from_address_id], back_populates="outgoing_transactions")
    to_address_obj: Mapped[Address | None] = relationship("Address", foreign_keys=[to_address_id], back_populates="incoming_transactions")

    __table_args__ = (
        UniqueConstraint("tx_hash", "chain", name="uix_tx_hash_chain"),
        Index("ix_transactions_from_address_chain", "from_address", "chain"),
        Index("ix_transactions_to_address_chain", "to_address", "chain"),
        Index("ix_transactions_block_timestamp", "block_timestamp"),
        Index("ix_transactions_risk_score", "risk_score"),
    )

    def __repr__(self) -> str:
        return f"<Transaction(id={self.id}, tx_hash={self.tx_hash}, chain={self.chain})>"


class RiskRule(Base):
    """风险规则模型"""
    __tablename__ = "risk_rules"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    description: Mapped[str | None] = mapped_column(Text)
    rule_type: Mapped[RuleType | None] = mapped_column(ENUM(RuleType, name="rule_type"), default=RuleType.PATTERN)
    category: Mapped[str | None] = mapped_column(String(100), index=True)

    # 规则配置
    pattern: Mapped[str | None] = mapped_column(String(500))
    threshold_value: Mapped[Decimal | None] = mapped_column(Numeric(24, 8))
    risk_score_increment: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), default=Decimal("0"))

    # 新增字段以兼容测试和API
    condition: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)
    risk_weight: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), default=Decimal("1.0"))
    risk_score_impact: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), default=Decimal("0"))
    tags: Mapped[list[str] | None] = mapped_column(ARRAY(String), default=list)

    # 状态
    is_active: Mapped[bool | None] = mapped_column(Boolean, default=True)
    priority: Mapped[int | None] = mapped_column(Integer, default=100)

    # 审计字段
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    created_by: Mapped[str | None] = mapped_column(String(255), default="system")
    updated_by: Mapped[str | None] = mapped_column(String(255))

    __table_args__ = (
        Index("ix_risk_rules_active_type", "is_active", "rule_type"),
    )

    def __repr__(self) -> str:
        return f"<RiskRule(id={self.id}, name={self.name}, type={self.rule_type})>"


class RiskEvent(Base):
    """风险事件模型"""
    __tablename__ = "risk_events"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    event_type: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    severity: Mapped[RiskLevel | None] = mapped_column(ENUM(RiskLevel, name="risk_level"), default=RiskLevel.UNKNOWN)

    # 关联地址
    address: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    address_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("addresses.id", ondelete="CASCADE"))

    # 事件详情
    description: Mapped[str | None] = mapped_column(Text)
    tx_hash: Mapped[str | None] = mapped_column(String(255), index=True)
    details: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)
    triggered_rules: Mapped[list[str] | None] = mapped_column(ARRAY(String), default=list)

    # 状态
    status: Mapped[EventStatus | None] = mapped_column(ENUM(EventStatus, name="event_status"), default=EventStatus.PENDING)
    is_notified: Mapped[bool | None] = mapped_column(Boolean, default=False)
    assigned_to: Mapped[str | None] = mapped_column(String(255))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolution_notes: Mapped[str | None] = mapped_column(Text)

    # 元数据
    event_metadata: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)

    # 审计字段
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    detected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)

    # 关系
    address_obj: Mapped[Address | None] = relationship("Address", back_populates="risk_events")

    @property
    def chain(self) -> str | None:
        """Legacy events without an attributed network remain unscoped."""
        value = (self.details or {}).get("chain")
        return value if isinstance(value, str) else None

    __table_args__ = (
        Index("ix_risk_events_level_detected", "severity", "detected_at"),
    )

    def __repr__(self) -> str:
        return f"<RiskEvent(id={self.id}, type={self.event_type}, severity={self.severity})>"


class AuditLog(Base):
    """审计日志模型"""
    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    action: Mapped[AuditAction] = mapped_column(ENUM(AuditAction, name="audit_action"), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(100), nullable=False)
    entity_id: Mapped[str | None] = mapped_column(String(255))

    # 操作详情
    description: Mapped[str | None] = mapped_column(Text)
    old_values: Mapped[dict[str, object] | None] = mapped_column(JSON)
    new_values: Mapped[dict[str, object] | None] = mapped_column(JSON)

    # 操作者信息
    user_id: Mapped[str | None] = mapped_column(String(255), index=True)
    user_email: Mapped[str | None] = mapped_column(String(255))
    ip_address: Mapped[str | None] = mapped_column(INET)
    user_agent: Mapped[str | None] = mapped_column(Text)

    # 审计字段
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)

    __table_args__ = (
        Index("ix_audit_logs_user_action", "user_id", "action"),
        Index("ix_audit_logs_entity", "entity_type", "entity_id"),
    )

    def __repr__(self) -> str:
        return f"<AuditLog(id={self.id}, action={self.action}, entity={self.entity_type})>"


class SanctionsList(Base):
    """制裁名单模型"""
    __tablename__ = "sanctions_lists"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    address: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    chain: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    source: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    list_name: Mapped[str | None] = mapped_column(String(255))
    entity_name: Mapped[str | None] = mapped_column(String(255))
    entity_type: Mapped[str | None] = mapped_column(String(100))
    programs: Mapped[list[str] | None] = mapped_column(ARRAY(String), default=list)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sanctions_metadata: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("address", "chain", "source", name="uix_sanctions_address_chain_source"),
    )

    def __repr__(self) -> str:
        return f"<SanctionsList(id={self.id}, address={self.address}, source={self.source})>"


class AddressRelationship(Base):
    """地址关联模型"""
    __tablename__ = "address_relationships"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    source_address_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("addresses.id", ondelete="CASCADE"), nullable=False)
    target_address_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("addresses.id", ondelete="CASCADE"), nullable=False)
    relationship_type: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    strength: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))
    evidence: Mapped[dict[str, object] | None] = mapped_column(JSON, default=dict)
    first_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint(
            "source_address_id",
            "target_address_id",
            "relationship_type",
            name="uix_addr_rel_source_target_type"
        ),
    )

    def __repr__(self) -> str:
        return f"<AddressRelationship(id={self.id}, type={self.relationship_type})>"
