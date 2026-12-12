"""
FidesOrigin SQLAlchemy ORM 模型
区块链风险分析平台数据库模型
"""

import uuid
from decimal import Decimal
from enum import Enum

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY, ENUM, INET, UUID
from sqlalchemy.orm import relationship

from .database import Base


# ============================================
# 枚举类型定义
# ============================================

class RiskLevel(str, Enum):
    """风险等级枚举"""
    LOW = "LOW"
    MEDIUM = "MEDIUM"
    HIGH = "HIGH"
    CRITICAL = "CRITICAL"
    UNKNOWN = "UNKNOWN"

class EventStatus(str, Enum):
    """事件状态枚举"""
    PENDING = "PENDING"
    CONFIRMED = "CONFIRMED"
    FALSE_POSITIVE = "FALSE_POSITIVE"
    UNDER_REVIEW = "UNDER_REVIEW"

class RuleType(str, Enum):
    """规则类型枚举"""
    PATTERN = "PATTERN"
    THRESHOLD = "THRESHOLD"
    ML_MODEL = "ML_MODEL"
    MANUAL = "MANUAL"

class AuditAction(str, Enum):
    """审计动作枚举"""
    CREATE = "CREATE"
    UPDATE = "UPDATE"
    DELETE = "DELETE"
    LOGIN = "LOGIN"
    LOGOUT = "LOGOUT"
    EXPORT = "EXPORT"

class RiskStatus(str, Enum):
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
    
    id = Column(BigInteger, primary_key=True, index=True)
    # [MEDIUM-1 FIX] key_hash 已废弃：原 unsalted SHA-256 不安全且冗余。
    # 保留字段仅用于兼容旧数据，nullable=True，unique 约束已移除。
    key_hash = Column(String(255), nullable=True, unique=False)
    # [CRITICAL Fix #5] key_lookup_hash 使用 HMAC-SHA256(pepper + key) 用于安全查找
    key_lookup_hash = Column(String(255), nullable=True, index=True, comment="HMAC-SHA256(pepper, key) 查找哈希")
    name = Column(String(100))
    is_active = Column(Boolean, default=True)
    rate_limit = Column(Integer, default=1000)
    # [CRITICAL Fix #3] 添加 expires_at 字段支持密钥过期
    expires_at = Column(DateTime(timezone=True), nullable=True, comment="API Key 过期时间，NULL 表示永不过期")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    last_used_at = Column(DateTime(timezone=True), nullable=True)
    request_count = Column(Integer, default=0)

    def __repr__(self):
        return f"<APIKey(id={self.id}, name={self.name}, is_active={self.is_active})>"


class Address(Base):
    """地址模型 - 存储区块链地址的基础信息、风险评分和标签"""
    __tablename__ = "addresses"
    
    id = Column(BigInteger, primary_key=True, index=True)
    address = Column(String(255), nullable=False, index=True)
    chain = Column(String(50), nullable=False, index=True)
    address_type = Column(String(50))
    
    # 风险评分
    risk_score = Column(Numeric(5, 2), default=Decimal("0.00"), index=True)
    risk_level = Column(ENUM(RiskLevel, name="risk_level"), default=RiskLevel.UNKNOWN, index=True)
    risk_factors = Column(JSON, default=dict)
    
    # 标签系统
    tags = Column(ARRAY(String), default=list)
    entity_name = Column(String(255), index=True)
    entity_category = Column(String(100))
    
    # 统计数据
    total_transactions = Column(Integer, default=0)
    total_volume_usd = Column(Numeric(24, 8), default=Decimal("0"))
    first_seen_at = Column(DateTime(timezone=True))
    last_seen_at = Column(DateTime(timezone=True))
    
    # [M-1 Fix] 使用 meta_info 而非 metadata 作为字段名，
    # 因为 SQLAlchemy 内部使用 metadata 属性管理表结构元数据（Base.metadata），
    # 若模型也定义 metadata 列会导致命名冲突和不可预期的行为。
    meta_info = Column(JSON, default=dict)
    
    # 审计字段
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    created_by = Column(String(255), default="system")
    updated_by = Column(String(255), default="system")
    
    # 软删除
    deleted_at = Column(DateTime(timezone=True))
    is_active = Column(Boolean, default=True)
    
    # 关系
    incoming_transactions = relationship(
        "Transaction",
        foreign_keys="Transaction.to_address_id",
        back_populates="to_address_obj",
        lazy="dynamic"
    )
    outgoing_transactions = relationship(
        "Transaction",
        foreign_keys="Transaction.from_address_id",
        back_populates="from_address_obj",
        lazy="dynamic"
    )
    risk_events = relationship("RiskEvent", back_populates="address_obj", lazy="dynamic")
    
    __table_args__ = (
        UniqueConstraint("address", "chain", name="uix_address_chain"),
        Index("ix_addresses_risk_score_active", "risk_score", postgresql_where="deleted_at IS NULL"),
        Index("ix_addresses_tags", "tags", postgresql_using="gin"),
    )
    
    def __repr__(self):
        return f"<Address(id={self.id}, address={self.address}, chain={self.chain})>"
    
    # 提供 metadata 属性的兼容访问
    @property
    def extra_metadata(self):
        return self.meta_info
    
    @extra_metadata.setter
    def extra_metadata(self, value):
        self.meta_info = value


class AddressRisk(Base):
    """地址风险记录（兼容 AddressRepository）"""
    __tablename__ = "address_risks"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    address = Column(String(255), nullable=False, index=True)
    chain = Column(String(50), nullable=False, default="ethereum")
    
    risk_score = Column(Numeric(5, 2), default=Decimal("0.00"))
    risk_level = Column(String(20), default="LOW")
    risk_factors = Column(JSON, default=list)
    
    status = Column(String(50), default=RiskStatus.PENDING)
    report_count = Column(Integer, default=0)
    tags = Column(JSON, default=list)
    first_seen_at = Column(DateTime(timezone=True), nullable=True)
    last_updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    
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
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    address = Column(String(255), nullable=False, index=True)
    chain = Column(String(50), nullable=False, default="ethereum")
    
    report_type = Column(String(100), nullable=False)
    description = Column(Text)
    evidence = Column(JSON, default=dict)
    
    reporter_email = Column(String(255))
    reporter_wallet = Column(String(255))
    status = Column(String(50), default=REPORT_STATUS_PENDING)

    # [AUDIT FIX 2026-12-08 P1] 审核留痕。审核端点见 app/controllers/addresses.py 的
    # POST /api/v1/address/reports/{id}/review，迁移见
    # alembic/versions/008_address_report_review.py。三列均可空：
    # 未审核（pending）与历史遗留记录没有审核人。
    reviewed_by = Column(String(255), nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    review_note = Column(Text, nullable=True)
    
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class ContactInquiry(Base):
    """官网联系表单收单记录（[Contact Fix] 新增）"""
    __tablename__ = "contact_inquiries"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name = Column(String(100), nullable=False)
    email = Column(String(255), nullable=False)
    company = Column(String(100), nullable=True)
    use_case = Column(String(50), nullable=True)
    message = Column(Text, nullable=False)
    ip = Column(String(45), nullable=True, comment="提交者 IP（IPv6 最长 45 字符）")
    status = Column(String(20), default="new", comment="处理状态：new/contacted/closed")

    created_at = Column(DateTime(timezone=True), server_default=func.now())


class Transaction(Base):
    """交易模型 - 存储区块链交易数据和风险分析结果"""
    __tablename__ = "transactions"
    
    id = Column(BigInteger, primary_key=True, index=True)
    tx_hash = Column(String(255), nullable=False, index=True)
    chain = Column(String(50), nullable=False, index=True)
    
    # 交易参与方
    from_address = Column(String(255), nullable=False)
    to_address = Column(String(255), nullable=False)
    from_address_id = Column(BigInteger, ForeignKey("addresses.id", ondelete="SET NULL"))
    to_address_id = Column(BigInteger, ForeignKey("addresses.id", ondelete="SET NULL"))
    
    # [MEDIUM Fix #17] 添加兼容字段供 risk_engine.py 查询使用
    # risk_engine.py 通过 Transaction.address 查询，表示关联地址（from 或 to）
    address = Column(String(255), nullable=True, index=True, comment="关联地址（兼容字段）")
    
    # 交易金额（以 wei 整数存储）
    # [AUDIT FIX 2026-12-08 P0] 原为 Numeric(36,18)：最多容纳 18 位整数（上限 ≈1e18），
    # 而 1 ETH = 1e18 wei 已需 19 位整数 → 任何 ≥1 ETH 的交易写入时 PostgreSQL 抛
    # "numeric field overflow"，且被上游 except Exception 吞掉 → 接口仍返回 200 但
    # 数据静默丢失、large_amount_transfer 规则永远不成立。
    # 改为 numeric(78,18)（PostgreSQL numeric 支持的最大精度），可容纳 uint256 级 wei。
    value = Column(Numeric(78, 18), nullable=False)
    value_usd = Column(Numeric(24, 8))
    token_symbol = Column(String(50))
    token_address = Column(String(255))
    
    # 区块信息
    block_number = Column(BigInteger, nullable=False, index=True)
    block_hash = Column(String(255))
    block_timestamp = Column(DateTime(timezone=True))
    
    # 风险评分
    risk_score = Column(Numeric(5, 2), default=Decimal("0.00"))
    risk_level = Column(ENUM(RiskLevel, name="risk_level"), default=RiskLevel.UNKNOWN)
    risk_factors = Column(JSON, default=dict)
    # [MEDIUM Fix #17] 添加 risk_indicators 别名字段供 schemas.py 使用
    risk_indicators = Column(JSON, default=list, comment="风险指标列表")
    
    # Gas信息
    gas_used = Column(BigInteger)
    gas_price = Column(Numeric(36, 18))
    tx_fee_usd = Column(Numeric(24, 8))
    
    # 状态
    status = Column(String(50), default="confirmed")
    is_suspicious = Column(Boolean, default=False)
    
    # [MEDIUM Fix #17] 添加 analyzed_at 字段供 schemas.py 使用
    analyzed_at = Column(DateTime(timezone=True), nullable=True, comment="分析时间")
    
    # 审计字段
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    
    # 关系
    from_address_obj = relationship("Address", foreign_keys=[from_address_id], back_populates="outgoing_transactions")
    to_address_obj = relationship("Address", foreign_keys=[to_address_id], back_populates="incoming_transactions")
    
    __table_args__ = (
        UniqueConstraint("tx_hash", "chain", name="uix_tx_hash_chain"),
        Index("ix_transactions_from_address_chain", "from_address", "chain"),
        Index("ix_transactions_to_address_chain", "to_address", "chain"),
        Index("ix_transactions_block_timestamp", "block_timestamp"),
        Index("ix_transactions_risk_score", "risk_score"),
    )
    
    def __repr__(self):
        return f"<Transaction(id={self.id}, tx_hash={self.tx_hash}, chain={self.chain})>"


class RiskRule(Base):
    """风险规则模型"""
    __tablename__ = "risk_rules"
    
    id = Column(BigInteger, primary_key=True, index=True)
    name = Column(String(255), nullable=False, unique=True)
    description = Column(Text)
    rule_type = Column(ENUM(RuleType, name="rule_type"), default=RuleType.PATTERN)
    category = Column(String(100), index=True)
    
    # 规则配置
    pattern = Column(String(500))
    threshold_value = Column(Numeric(24, 8))
    risk_score_increment = Column(Numeric(5, 2), default=Decimal("0"))
    
    # 新增字段以兼容测试和API
    condition = Column(JSON, default=dict)
    risk_weight = Column(Numeric(5, 2), default=Decimal("1.0"))
    risk_score_impact = Column(Numeric(5, 2), default=Decimal("0"))
    tags = Column(ARRAY(String), default=list)
    
    # 状态
    is_active = Column(Boolean, default=True)
    priority = Column(Integer, default=100)
    
    # 审计字段
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    created_by = Column(String(255), default="system")
    updated_by = Column(String(255))
    
    __table_args__ = (
        Index("ix_risk_rules_active_type", "is_active", "rule_type"),
    )
    
    def __repr__(self):
        return f"<RiskRule(id={self.id}, name={self.name}, type={self.rule_type})>"


class RiskEvent(Base):
    """风险事件模型"""
    __tablename__ = "risk_events"
    
    id = Column(BigInteger, primary_key=True, index=True)
    event_type = Column(String(100), nullable=False, index=True)
    severity = Column(ENUM(RiskLevel, name="risk_level"), default=RiskLevel.UNKNOWN)
    
    # 关联地址
    address = Column(String(255), nullable=False, index=True)
    address_id = Column(BigInteger, ForeignKey("addresses.id", ondelete="CASCADE"))
    
    # 事件详情
    description = Column(Text)
    tx_hash = Column(String(255), index=True)
    details = Column(JSON, default=dict)
    triggered_rules = Column(ARRAY(String), default=list)
    
    # 状态
    status = Column(ENUM(EventStatus, name="event_status"), default=EventStatus.PENDING)
    is_notified = Column(Boolean, default=False)
    assigned_to = Column(String(255))
    resolved_at = Column(DateTime(timezone=True))
    resolution_notes = Column(Text)
    
    # 元数据
    event_metadata = Column(JSON, default=dict)
    
    # 审计字段
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    detected_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    
    # 关系
    address_obj = relationship("Address", back_populates="risk_events")
    
    __table_args__ = (
        Index("ix_risk_events_level_detected", "severity", "detected_at"),
    )
    
    def __repr__(self):
        return f"<RiskEvent(id={self.id}, type={self.event_type}, severity={self.severity})>"


class AuditLog(Base):
    """审计日志模型"""
    __tablename__ = "audit_logs"
    
    id = Column(BigInteger, primary_key=True, index=True)
    action = Column(ENUM(AuditAction, name="audit_action"), nullable=False)
    entity_type = Column(String(100), nullable=False)
    entity_id = Column(String(255))
    
    # 操作详情
    description = Column(Text)
    old_values = Column(JSON)
    new_values = Column(JSON)
    
    # 操作者信息
    user_id = Column(String(255), index=True)
    user_email = Column(String(255))
    ip_address = Column(INET)
    user_agent = Column(Text)
    
    # 审计字段
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    
    __table_args__ = (
        Index("ix_audit_logs_user_action", "user_id", "action"),
        Index("ix_audit_logs_entity", "entity_type", "entity_id"),
    )
    
    def __repr__(self):
        return f"<AuditLog(id={self.id}, action={self.action}, entity={self.entity_type})>"


class SanctionsList(Base):
    """制裁名单模型"""
    __tablename__ = "sanctions_lists"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    address = Column(String(255), nullable=False, index=True)
    chain = Column(String(50), nullable=False, index=True)
    source = Column(String(100), nullable=False, index=True)
    list_name = Column(String(255))
    entity_name = Column(String(255))
    entity_type = Column(String(100))
    programs = Column(ARRAY(String), default=list)
    published_at = Column(DateTime(timezone=True))
    sanctions_metadata = Column(JSON, default=dict)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    
    __table_args__ = (
        UniqueConstraint("address", "chain", "source", name="uix_sanctions_address_chain_source"),
    )
    
    def __repr__(self):
        return f"<SanctionsList(id={self.id}, address={self.address}, source={self.source})>"


class AddressRelationship(Base):
    """地址关联模型"""
    __tablename__ = "address_relationships"
    
    id = Column(BigInteger, primary_key=True, index=True)
    source_address_id = Column(BigInteger, ForeignKey("addresses.id", ondelete="CASCADE"), nullable=False)
    target_address_id = Column(BigInteger, ForeignKey("addresses.id", ondelete="CASCADE"), nullable=False)
    relationship_type = Column(String(100), nullable=False, index=True)
    strength = Column(Numeric(5, 2))
    evidence = Column(JSON, default=dict)
    first_seen_at = Column(DateTime(timezone=True), server_default=func.now())
    last_seen_at = Column(DateTime(timezone=True), server_default=func.now())
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    
    __table_args__ = (
        UniqueConstraint(
            "source_address_id",
            "target_address_id",
            "relationship_type",
            name="uix_addr_rel_source_target_type"
        ),
    )
    
    def __repr__(self):
        return f"<AddressRelationship(id={self.id}, type={self.relationship_type})>"
