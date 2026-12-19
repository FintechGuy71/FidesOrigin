"""
FidesOrigin 地址 Repository（重构版）
数据访问层：封装所有地址相关的数据库操作
"""
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import and_, case, cast, func, or_, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictException, NotFoundException, ValidationException
from app.core.logging import get_logger
from app.models import (
    REPORT_STATUS_PENDING,
    REPORT_STATUSES,
    REVIEW_DECISIONS,
    AddressReport,
    AddressRisk,
    RiskEvent,
    RiskLevel,
    RiskStatus,
)
from app.schemas import RiskFactor

logger = get_logger(__name__)
ARCHIVE_SOURCES = ("SCAM_SNIFFER", "SCAM_SNIFFER_STATIC")


def _normalize_address(address: str) -> str:
    """把地址折叠成库内的规范形式（全小写）。

    [AUDIT FIX 2026-12-08 P1] 地址规范形式此前只靠调用方自觉：
    API 入口的 validate_address() 会 lower()（validators.py:63），
    data-sync 的 databaseService.normalizeAddressData() 也会 lower()，
    但本仓库的写入/查询方法一律按传入值原样使用。任何绕过 API 的调用方
    （内部脚本、数据导入、未来的新服务）只要传入 EIP-55 校验和形式的
    大小写混合地址，就会写入一行风险引擎永远匹配不到的记录 ——
    ReportedAddressStrategy（risk_engine_service.py:89）与
    SanctionedListStrategy（:128）都用大小写敏感的等值比较。
    对合规产品而言，"举报记录存在但查不出来" 等于举报从未发生。

    这里在仓库边界统一折叠，使不变量与调用方无关。EVM 地址大小写不敏感，
    折叠不丢信息；查询侧同样折叠，因此历史遗留的混合大小写行也能被命中。
    """
    return address.strip().lower() if isinstance(address, str) else address


class AddressRepository:
    """
    地址数据访问对象

    职责：
    - 地址风险记录的 CRUD
    - 举报记录管理
    - 风险事件查询
    - 分页搜索
    """

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    # ==================== 地址风险 ====================

    async def get_by_address(
        self,
        address: str,
        chain: str = "ethereum"
    ) -> AddressRisk | None:
        """根据地址获取风险记录"""
        address = _normalize_address(address)
        result = await self.db.execute(
            select(AddressRisk).where(
                AddressRisk.address == address,
                AddressRisk.chain == chain
            )
        )
        return result.scalar_one_or_none()

    async def get_by_id(self, risk_id: UUID) -> AddressRisk | None:
        """根据 ID 获取风险记录"""
        result = await self.db.execute(
            select(AddressRisk).where(AddressRisk.id == risk_id)
        )
        return result.scalar_one_or_none()

    async def create_or_update(
        self,
        address: str,
        chain: str,
        risk_score: float,
        risk_level: RiskLevel,
        risk_factors: list[RiskFactor] | None = None,
        status: RiskStatus | None = None
    ) -> AddressRisk:
        """Create or update analysis without erasing evidence on sync confirmations."""
        address = _normalize_address(address)
        existing = await self.get_by_address(address, chain)
        updated_factors = (
            existing.risk_factors if existing is not None and risk_factors is None
            else [f.model_dump() for f in (risk_factors or [])]
        )
        updated_status = (
            existing.status if existing is not None and status is None
            else status or RiskStatus.PENDING
        )

        if existing:
            existing.risk_score = Decimal(str(risk_score))
            existing.risk_level = risk_level
            existing.risk_factors = updated_factors
            existing.status = updated_status
            await self.db.flush()
            await self.db.refresh(existing)
            logger.info(
                "address_risk_updated",
                address=address,
                risk_score=risk_score,
                risk_level=risk_level.value
            )
            return existing

        new_record = AddressRisk(
            address=address,
            chain=chain,
            risk_score=risk_score,
            risk_level=risk_level,
            risk_factors=updated_factors,
            status=updated_status,
            report_count=0
        )
        # [AUDIT FIX 2026-12-08 P2] 原实现用 await self.db.rollback() 兜底：
        # 那会回滚【整个请求级事务】，丢弃同请求内其他待写数据（batch-check
        # 100 个地址时一次并发冲突就会回滚前面地址已写的风险行，随后 404）。
        # 改用 SAVEPOINT（nested transaction）：冲突只回滚本条 INSERT，
        # 外层事务保持可用。
        # [AUDIT FIX 2026-09-18 R3-L16] 并发首查同一新地址的读-改-写竞态：
        # 另一方已插入 → 回滚本条后重读既有记录并走更新分支
        try:
            async with self.db.begin_nested():
                self.db.add(new_record)
                await self.db.flush()
        except IntegrityError:
            existing = await self.get_by_address(address, chain)
            if existing:
                existing.risk_score = Decimal(str(risk_score))
                existing.risk_level = risk_level
                existing.risk_factors = updated_factors
                existing.status = updated_status
                await self.db.flush()
                await self.db.refresh(existing)
                return existing
            raise
        await self.db.refresh(new_record)
        logger.info(
            "address_risk_created",
            address=address,
            risk_score=risk_score,
            risk_level=risk_level.value
        )
        return new_record

    async def update_risk_score(
        self,
        address: str,
        chain: str,
        risk_score: float,
        risk_level: RiskLevel,
        risk_factors: list[RiskFactor]
    ) -> AddressRisk:
        """更新风险评分"""
        address = _normalize_address(address)
        record = await self.get_by_address(address, chain)
        if not record:
            raise NotFoundException("AddressRisk", f"{address}:{chain}")

        record.risk_score = Decimal(str(risk_score))
        record.risk_level = risk_level
        record.risk_factors = [f.model_dump() for f in risk_factors]
        await self.db.flush()
        await self.db.refresh(record)
        return record

    async def increment_report_count(
        self,
        address: str,
        chain: str
    ) -> AddressRisk:
        """累加举报计数 —— **绝不写 risk_score / risk_level**。

        [AUDIT FIX 2026-12-09 P1] 举报单向污染。原实现对新地址无条件写入
        risk_score=30.0 / risk_level=MEDIUM：一条**未经审核**的举报立刻把地址
        抬到 MEDIUM，并直接进入搜索与过滤结果（本文件 search() 直接消费
        AddressRisk.risk_score / risk_level）。而风险引擎只统计
        status == "confirmed" 的举报（risk_engine_service.py:91）——
        举报与风险分之间出现单向污染：提交即可提分，审核驳回也退不掉分。

        产品决策（已确认）：举报必须经人工审核置为 confirmed 之后才计入风险分。
        因此本方法只累加 report_count；风险分改由 risk_engine_service 依据
        confirmed 举报计算，审核结论变化时由 controller 触发重算（可逆）。

        首次被举报的新地址必须建行才能承载 report_count，此时风险字段取
        「尚无风险证据」的中性值（0 分 / UNKNOWN），而不是"举报即中危"。
        """
        address = _normalize_address(address)
        record = await self.get_by_address(address, chain)
        if record:
            record.report_count = (record.report_count or 0) + 1
            await self.db.flush()
            await self.db.refresh(record)
            return record

        # 创建新记录：风险字段保持中性（无证据），仅累加举报计数
        new_record = AddressRisk(
            address=address,
            chain=chain,
            risk_score=0.0,
            risk_level=RiskLevel.UNKNOWN,
            status=RiskStatus.PENDING,
            report_count=1
        )
        self.db.add(new_record)
        await self.db.flush()
        await self.db.refresh(new_record)
        return new_record

    # ==================== 搜索 ====================

    async def search(
        self,
        query: str | None = None,
        risk_level: str | None = None,
        min_score: float = 0.0,
        max_score: float = 100.0,
        page: int = 1,
        page_size: int = 20
    ) -> tuple[int, list[AddressRisk]]:
        """
        搜索地址风险记录

        Returns:
            (总数, 记录列表)
        """
        # Apply the same legacy projection as the response before counting,
        # filtering and paginating. Never write the adjusted score to the row.
        tags = cast(AddressRisk.tags, JSONB)
        factors = cast(AddressRisk.risk_factors, JSONB)
        archive_only = and_(
            AddressRisk.risk_score == 75,
            func.coalesce(AddressRisk.report_count, 0) == 0,
            or_(*(tags.contains([source]) for source in ARCHIVE_SOURCES)),
            tags.contained_by([*ARCHIVE_SOURCES, "scam"]),
            or_(
                factors.is_(None), factors == JSONB.NULL, factors == [],
                and_(factors[0]["name"].astext == "scam_list", factors[1].is_(None)),
            ),
        )
        score = case((archive_only, 0), else_=AddressRisk.risk_score)
        unmatched = and_(
            func.coalesce(AddressRisk.risk_score, 0) == 0,
            func.upper(func.coalesce(AddressRisk.risk_level, "")) == "UNKNOWN",
            func.upper(func.coalesce(AddressRisk.status, "")) == "PENDING",
            func.coalesce(AddressRisk.report_count, 0) == 0,
            AddressRisk.first_seen_at.is_(None),
            or_(tags.is_(None), tags == JSONB.NULL, tags == []),
            or_(factors.is_(None), factors == JSONB.NULL, factors == []),
            ~select(AddressReport.id).where(
                AddressReport.chain == AddressRisk.chain,
                func.lower(AddressReport.address) == func.lower(AddressRisk.address),
            ).exists(),
            ~select(RiskEvent.id).where(
                func.lower(RiskEvent.address) == func.lower(AddressRisk.address),
            ).exists(),
        )
        base_query = select(AddressRisk).where(
            ~unmatched,
            score >= min_score,
            score <= max_score,
        )

        if query:
            # [P2-005 FIX] 前缀匹配利用索引，query 参数已做 LIKE 通配符转义
            safe_query = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            pattern = f"{safe_query}%"
            base_query = base_query.where(
                AddressRisk.address.ilike(pattern, escape="\\")
            )

        if risk_level:
            try:
                level = RiskLevel(risk_level.upper())  # [AUDIT FIX 2026-09-18 R3-M2] 枚举值为大写
                visible_level = case((archive_only, RiskLevel.UNKNOWN.value), else_=AddressRisk.risk_level)
                base_query = base_query.where(visible_level == level.value)
            except ValueError as exc:
                # [H-3 Fix] 无效的风险等级不再静默忽略，而是抛出验证异常
                raise ValidationException(
                    message=f"Invalid risk_level: '{risk_level}'. "
                            f"Allowed values: {', '.join(level.value for level in RiskLevel)}"
                ) from exc

        # 获取总数
        count_query = select(func.count()).select_from(base_query.subquery())
        total_result = await self.db.execute(count_query)
        total = total_result.scalar() or 0

        # 分页
        offset = (page - 1) * page_size
        result = await self.db.execute(
            base_query.order_by(score.desc(), AddressRisk.id)
            .offset(offset)
            .limit(page_size)
        )
        items = result.scalars().all()

        return total, list(items)

    # ==================== 举报 ====================

    async def create_report(
        self,
        address: str,
        chain: str,
        report_type: str,
        description: str,
        evidence: dict[str, object] | None = None,
        reporter_email: str | None = None,
        reporter_wallet: str | None = None
    ) -> AddressReport:
        """创建举报记录"""
        address = _normalize_address(address)
        report = AddressReport(
            address=address,
            chain=chain,
            report_type=report_type,
            description=description,
            evidence=evidence,
            reporter_email=reporter_email,
            reporter_wallet=reporter_wallet,
            status="pending"
        )
        self.db.add(report)
        await self.db.flush()
        await self.db.refresh(report)
        return report

    async def get_pending_report_by_wallet(
        self,
        address: str,
        reporter_wallet: str | None = None,
        chain: str = "ethereum",
    ) -> AddressReport | None:
        """Return one pending report by the same reporter on the same chain."""
        address = _normalize_address(address)
        query = select(AddressReport).where(
            AddressReport.address == address,
            AddressReport.chain == chain,
            AddressReport.status == "pending",
        )
        if reporter_wallet:
            query = query.where(AddressReport.reporter_wallet == reporter_wallet)
        else:
            # Anonymous reports must only deduplicate other anonymous reports;
            # a report by an identified wallet must not block them.
            query = query.where(AddressReport.reporter_wallet.is_(None))
        result = await self.db.execute(query.limit(1))
        return result.scalar_one_or_none()

    async def get_report_by_id(self, report_id: UUID) -> AddressReport | None:
        """按主键取单条举报记录（不做状态过滤，审核路径需要看到当前状态）。"""
        result = await self.db.execute(
            select(AddressReport).where(AddressReport.id == report_id)
        )
        return result.scalar_one_or_none()

    async def list_reports(
        self,
        status: str | None = None,
        address: str | None = None,
        chain: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> tuple[int, list[AddressReport]]:
        """管理员分页列出举报记录（按创建时间倒序，同秒按 id 稳定排序）。

        [AUDIT FIX 2026-12-08 P1] 举报此前没有任何查询入口：审核员看不到待审队列，
        也就无从审核 —— 这正是 `status == "confirmed"` 永远为 0 的另一半原因。
        """
        if status is not None and status not in REPORT_STATUSES:
            raise ValidationException(
                message=f"Invalid status: '{status}'. "
                        f"Allowed values: {', '.join(REPORT_STATUSES)}"
            )

        base_query = select(AddressReport)
        if status is not None:
            base_query = base_query.where(AddressReport.status == status)
        if address:
            base_query = base_query.where(
                AddressReport.address == _normalize_address(address)
            )
        if chain:
            base_query = base_query.where(AddressReport.chain == chain)

        count_query = select(func.count()).select_from(base_query.subquery())
        total = (await self.db.execute(count_query)).scalar() or 0

        offset = (page - 1) * page_size
        result = await self.db.execute(
            base_query.order_by(AddressReport.created_at.desc(), AddressReport.id)
            .offset(offset)
            .limit(page_size)
        )
        return total, list(result.scalars().all())

    async def review_report(
        self,
        report_id: UUID,
        decision: str,
        reviewer: str,
        note: str | None = None,
    ) -> AddressReport:
        """把一条 pending 举报审核为 confirmed / rejected。

        [AUDIT FIX 2026-12-08 P1] 状态机由 `WHERE status = 'pending'` 的条件 UPDATE
        原子强制：并发审核、重复审核、以及「已审核记录被二次改判」都会命中 0 行并被
        拒绝。刻意不用「先 select 再改属性」的读-改-写 —— 那会留下 TOCTOU 窗口，
        两个审核员同时点确认/驳回时后写者会静默覆盖先写者的结论。
        """
        if decision not in REVIEW_DECISIONS:
            raise ValidationException(
                message=f"Invalid review decision: '{decision}'. "
                        f"Allowed values: {', '.join(REVIEW_DECISIONS)}"
            )

        now = datetime.now(UTC)
        result = await self.db.execute(
            update(AddressReport)
            .where(
                AddressReport.id == report_id,
                AddressReport.status == REPORT_STATUS_PENDING,
            )
            .values(
                status=decision,
                reviewed_by=reviewer,
                reviewed_at=now,
                review_note=note,
                updated_at=now,
            )
            .returning(AddressReport.id)
        )
        if result.scalar_one_or_none() is None:
            existing = await self.get_report_by_id(report_id)
            if existing is None:
                raise NotFoundException("AddressReport", str(report_id))
            raise ConflictException(
                f"举报记录不可审核：当前状态为 {existing.status}，仅 pending 可审核",
                details={"report_id": str(report_id), "status": existing.status},
            )

        await self.db.flush()
        report = await self.get_report_by_id(report_id)
        if report is None:  # pragma: no cover - 条件更新已命中，理论上不会发生
            raise NotFoundException("AddressReport", str(report_id))
        # 条件 UPDATE 走 Core 语句，identity map 里已加载对象的属性不会自动刷新；
        # 显式 refresh 保证返回的是落库后的值（含 reviewed_by / reviewed_at）。
        await self.db.refresh(report)
        return report

    # ==================== 风险事件 ====================

    async def get_events(
        self,
        address: str,
        limit: int = 20,
        severity: str | None = None,
        *,
        chain: str = "ethereum",
    ) -> list[RiskEvent]:
        """获取地址风险事件"""
        address = _normalize_address(address)
        query = select(RiskEvent).where(
            RiskEvent.address == address,
            RiskEvent.details["chain"].as_string() == chain,
        ).order_by(RiskEvent.created_at.desc(), RiskEvent.id.desc()).limit(limit)

        if severity:
            try:
                level = RiskLevel(severity.upper())  # [R3-M2] 同上
                query = query.where(RiskEvent.severity == level)
            except ValueError as exc:
                # [H-3 Fix] 无效的严重程度不再静默忽略，而是抛出验证异常
                raise ValidationException(
                    message=f"Invalid severity: '{severity}'. "
                            f"Allowed values: {', '.join(level.value for level in RiskLevel)}"
                ) from exc

        result = await self.db.execute(query)
        return list(result.scalars().all())

    async def create_event(
        self,
        event_type: str,
        severity: RiskLevel,
        address: str,
        description: str,
        tx_hash: str | None = None,
        details: dict[str, object] | None = None,
        triggered_rules: list[str] | None = None,
        *,
        chain: str = "ethereum",
    ) -> RiskEvent:
        """创建风险事件"""
        address = _normalize_address(address)
        event = RiskEvent(
            event_type=event_type,
            severity=severity,
            address=address,
            tx_hash=tx_hash,
            description=description,
            details={**(details or {}), "chain": chain},
            triggered_rules=triggered_rules or [],
            is_notified=False
        )
        self.db.add(event)
        await self.db.flush()
        await self.db.refresh(event)
        return event

    async def get_recent_events(
        self,
        address: str,
        limit: int = 5,
        *,
        chain: str = "ethereum",
    ) -> list[RiskEvent]:
        """获取最近的风险事件"""
        return await self.get_events(address, limit=limit, chain=chain)
