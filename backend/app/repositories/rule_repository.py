"""
FidesOrigin 规则 Repository（重构版）
数据访问层：封装所有风险规则相关的数据库操作
"""
import builtins
import re
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictException, NotFoundException
from app.core.logging import get_logger
from app.models import RiskRule
from app.policy import require_executable

logger = get_logger(__name__)

# [AUDIT FIX 2026-12-08 P1] API Key 明文曾被写入 risk_rules.created_by /
# updated_by，并在 API 响应与日志中回显。仓储边界统一净化一次：
#   - `apikey:<id>` 形式的安全主体标识 → 原样保留；
#   - 形似不透明令牌（>=32 位、无空白）→ 视为密钥本体，遮蔽为 "apikey:***"；
#   - 其余（用户名等）→ 原样保留。
_APIKEY_PRINCIPAL_RE = re.compile(r"^apikey:[A-Za-z0-9_\-]{1,64}$")
_OPAQUE_PRINCIPAL_RE = re.compile(r"^[A-Za-z0-9_\-]{32,}$")


def safe_audit_principal(value: str | None) -> str:
    """返回一个可安全落库 / 回显 / 记日志的审计主体。"""
    if value is None or not isinstance(value, str):
        return "unknown"
    stripped = value.strip()
    if not stripped:
        return "unknown"
    if _APIKEY_PRINCIPAL_RE.match(stripped):
        return stripped
    if _OPAQUE_PRINCIPAL_RE.match(stripped):
        return "apikey:***"
    return stripped


class RuleRepository:
    """
    风险规则数据访问对象

    职责：
    - 风险规则的 CRUD
    - 按类别/类型过滤
    - 名称唯一性检查
    - 状态切换
    """

    #: [AUDIT FIX 2026-12-08 P2] 单次风险计算可评估的规则数上限（同旧引擎）
    MAX_ACTIVE_RULES = 50

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def _lock_mutation(self) -> None:
        await self.db.execute(
            select(func.pg_advisory_xact_lock(
                func.hashtext("fidesorigin.risk_rules"), func.hashtext(func.current_schema())
            ))
        )

    async def lock_for_screening(self) -> None:
        """Pair a versioned screening read with all active policy writers."""
        locked = await self.db.scalar(
            select(func.pg_try_advisory_xact_lock_shared(
                func.hashtext("fidesorigin.risk_rules"), func.hashtext(func.current_schema())
            ))
        )
        if locked is not True:
            raise ConflictException("Policy is updating. Retry screening", {"reason": "policy_changed"})

    async def reserve_activation(self) -> None:
        """Serialize admission, including concurrent writers competing for slot 50."""
        await self._lock_mutation()
        active = await self.db.scalar(
            select(func.count(RiskRule.id)).where(RiskRule.is_active.is_(True))
        )
        if active is not None and active >= self.MAX_ACTIVE_RULES:
            raise ConflictException(f"At most {self.MAX_ACTIVE_RULES} rules may be active")

    # ==================== CRUD ====================

    async def get_by_id(self, rule_id: int) -> RiskRule | None:
        """根据 ID 获取规则"""
        result = await self.db.execute(
            select(RiskRule).where(RiskRule.id == rule_id)
        )
        return result.scalar_one_or_none()

    async def _for_update(self, rule_id: int) -> RiskRule:
        rule = await self.db.scalar(
            select(RiskRule).where(RiskRule.id == rule_id)
            .execution_options(populate_existing=True).with_for_update()
        )
        if rule is None:
            raise NotFoundException("RiskRule", str(rule_id))
        return rule

    async def get_by_name(self, name: str) -> RiskRule | None:
        """根据名称获取规则"""
        result = await self.db.execute(
            select(RiskRule).where(RiskRule.name == name)
        )
        return result.scalar_one_or_none()

    async def create(
        self,
        name: str,
        description: str | None = None,
        rule_type: str = "PATTERN",
        category: str = "",
        condition: dict[str, object] | None = None,
        risk_weight: float = 1.0,
        risk_score_impact: float = 0.0,
        priority: int = 100,
        tags: list[str] | None = None,
        created_by: str = "system",
        is_active: bool = True,
    ) -> RiskRule:
        """创建规则"""
        # [AUDIT FIX 2026-12-08 P1] 审计主体净化（防止 API Key 明文落库）
        created_by = safe_audit_principal(created_by)
        # 检查名称是否已存在
        existing = await self.get_by_name(name)
        if existing:
            raise ConflictException(f"Rule name already exists: {name}")

        if is_active:
            require_executable(name, condition or {}, risk_weight, risk_score_impact)
            await self.reserve_activation()

        rule = RiskRule(
            name=name,
            description=description,
            rule_type=rule_type,
            category=category,
            condition=condition or {},
            risk_weight=risk_weight,
            risk_score_impact=risk_score_impact,
            priority=priority,
            is_active=is_active,
            tags=tags or [],
            created_by=created_by
        )
        # [AUDIT FIX 2026-12-08 P2] 原实现用 await self.db.rollback() 兜底：
        # 那会回滚整个请求级事务，丢弃同请求内其他待写数据。改用 SAVEPOINT
        # （nested transaction）：冲突只回滚本条 INSERT，外层事务保持可用。
        try:
            async with self.db.begin_nested():
                self.db.add(rule)
                await self.db.flush()
        except IntegrityError as exc:
            raise ConflictException(f"Rule name already exists: {name}") from exc
        await self.db.refresh(rule)
        logger.info("rule_created", rule_id=str(rule.id), name=name, created_by=created_by)
        return rule

    async def update(
        self,
        rule_id: int,
        name: str | None = None,
        description: str | None = None,
        condition: dict[str, object] | None = None,
        risk_weight: float | None = None,
        risk_score_impact: float | None = None,
        is_active: bool | None = None,
        priority: int | None = None,
        tags: list[str] | None = None,
        updated_by: str = "system"
    ) -> RiskRule:
        """更新规则"""
        rule = await self._for_update(rule_id)
        will_be_active = rule.is_active if is_active is None else is_active
        if will_be_active:
            require_executable(
                name if name is not None else rule.name,
                condition if condition is not None else rule.condition,
                risk_weight if risk_weight is not None else rule.risk_weight,
                risk_score_impact if risk_score_impact is not None else rule.risk_score_impact,
            )
        if is_active and not rule.is_active:
            await self.reserve_activation()
        elif rule.is_active:
            await self._lock_mutation()

        # 检查名称冲突
        if name and name != rule.name:
            existing = await self.get_by_name(name)
            if existing and existing.id != rule_id:
                raise ConflictException(f"Rule name already exists: {name}")
            rule.name = name

        if description is not None:
            rule.description = description
        if condition is not None:
            rule.condition = condition
        if risk_weight is not None:
            rule.risk_weight = Decimal(str(risk_weight))
        if risk_score_impact is not None:
            rule.risk_score_impact = Decimal(str(risk_score_impact))
        if is_active is not None:
            rule.is_active = is_active
        if priority is not None:
            rule.priority = priority
        if tags is not None:
            rule.tags = tags

        rule.updated_by = safe_audit_principal(updated_by)
        # [AUDIT FIX 2026-12-08 P2] 同 create：savepoint 代替整事务回滚
        try:
            async with self.db.begin_nested():
                await self.db.flush()
        except IntegrityError as exc:
            raise ConflictException(f"Rule name already exists: {name}") from exc
        await self.db.refresh(rule)
        logger.info("rule_updated", rule_id=str(rule_id), name=rule.name, updated_by=updated_by)
        return rule

    async def delete(self, rule_id: int) -> None:
        """删除规则"""
        rule = await self._for_update(rule_id)
        if rule.is_active:
            await self._lock_mutation()

        await self.db.delete(rule)
        await self.db.flush()
        logger.info("rule_deleted", rule_id=str(rule_id), name=rule.name)

    async def toggle(self, rule_id: int, updated_by: str = "system") -> RiskRule:
        """切换规则状态"""
        rule = await self._for_update(rule_id)

        if not rule.is_active:
            require_executable(rule.name, rule.condition, rule.risk_weight, rule.risk_score_impact)
            await self.reserve_activation()
        else:
            await self._lock_mutation()
        rule.is_active = not rule.is_active
        rule.updated_by = safe_audit_principal(updated_by)
        await self.db.flush()
        await self.db.refresh(rule)
        logger.info(
            "rule_toggled",
            rule_id=str(rule_id),
            name=rule.name,
            is_active=rule.is_active,
            updated_by=updated_by
        )
        return rule

    # ==================== 列表查询 ====================

    async def list(
        self,
        is_active: bool | None = True,
        category: str | None = None,
        rule_type: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> tuple[int, list[RiskRule]]:
        """
        获取规则列表

        Returns:
            (总数, 规则列表)
        """
        query = select(RiskRule)

        if is_active is not None:
            query = query.where(RiskRule.is_active.is_(is_active))

        if category:
            query = query.where(RiskRule.category == category)

        if rule_type:
            query = query.where(RiskRule.rule_type == rule_type)

        # 获取总数
        count_query = select(func.count()).select_from(query.subquery())
        total_result = await self.db.execute(count_query)
        total = total_result.scalar() or 0

        # 分页
        offset = (page - 1) * page_size
        result = await self.db.execute(
            query.order_by(RiskRule.priority, RiskRule.id)
            .offset(offset)
            .limit(page_size)
        )
        items = result.scalars().all()

        return total, list(items)

    async def get_active_rules(self, *, include_overflow: bool = False) -> builtins.list[RiskRule]:
        """获取所有活跃规则（按优先级排序，受 MAX_ACTIVE_RULES 上限保护）

        [AUDIT FIX 2026-12-08 P2] 旧引擎（app/services/risk_engine.py）用
        MAX_RULES_EVALUATION=50 限制单次评估的规则数，重构后的生产引擎丢失了
        该上限 → 规则集无界，每次风险计算都要评估全部规则。

        [AUDIT FIX 2026-12-10 P2] 多取 1 条用于判定是否真的发生截断：只看
        `len(rules) >= MAX_ACTIVE_RULES` 分不清「恰好有 50 条」和「还有更多被
        截掉」，前者会天天误报。截断必须告警 —— 否则规则管理员会以为自己的
        规则在参与评分，实际被静默丢弃。返回的规则集与修复前完全一致。
        """
        result = await self.db.execute(
            select(RiskRule)
            .where(RiskRule.is_active.is_(True))
            .order_by(RiskRule.priority, RiskRule.id)
            .limit(self.MAX_ACTIVE_RULES + 1)
            .execution_options(populate_existing=True)
        )
        rules = list(result.scalars().all())
        if len(rules) > self.MAX_ACTIVE_RULES:
            if not include_overflow:
                rules = rules[: self.MAX_ACTIVE_RULES]
            logger.warning(
                "active_rules_truncated",
                limit=self.MAX_ACTIVE_RULES,
                hint="more than MAX_ACTIVE_RULES active rules exist; "
                "lower-priority rules are skipped by risk evaluation",
            )
        return rules

    async def get_categories(self) -> builtins.list[str]:
        """获取所有规则类别"""
        result = await self.db.execute(
            select(RiskRule.category).distinct()
        )
        return [row[0] for row in result.all() if row[0]]

    async def get_types(self) -> builtins.list[str]:
        """获取所有规则类型"""
        result = await self.db.execute(
            select(RiskRule.rule_type).distinct()
        )
        return [row[0] for row in result.all() if row[0]]
