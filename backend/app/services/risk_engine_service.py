"""
FidesOrigin 风险引擎服务（重构版）
策略模式：累加制风险评分 + 缓存优化 + 告警集成
"""
import asyncio
import math
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import typing_extensions
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.exceptions import ConflictException, RiskCalculationException, ValidationException
from app.core.logging import get_logger
from app.models import AddressReport, AddressRisk, RiskEvent, RiskLevel, RiskRule, Transaction
from app.policy import executable_condition
from app.repositories.address_repository import ARCHIVE_SOURCES, AddressRepository
from app.repositories.rule_repository import RuleRepository
from app.repositories.transaction_repository import TransactionRepository
from app.schemas import (
    AddressRiskResponse,
    BatchRiskCheckResultItem,
    RiskFactor,
    ScreeningDecision,
    ScreeningEvidence,
)
from app.services import risk_metrics
from app.services.alert_service import AlertService
from app.services.blockscout_service import BlockscoutService
from app.services.cache_publication import cache_after_commit
from app.services.cache_service import CacheService
from app.services.chain_registry_service import chain_registry_service
from app.services.daily_evidence import DailyEvidence
from app.services.registry_conflicts import check_registry_conflicts
from app.services.screening import HISTORICAL_REASON, ScreeningPolicy, digest
from app.validators import validate_address

logger = get_logger(__name__)
settings = get_settings()


def _clamp_factor_weight(value: Any) -> tuple[float, bool]:
    """把规则权重夹取到 [0,1]（RiskFactor.weight 的唯一契约）。

    [AUDIT FIX 2026-12-08 P1] 规则 API 曾允许 risk_weight 到 10，而
    RiskFactor.weight 限定 0..1：一条 weight>1 的规则命中即抛
    ValidationError → 外层捕获 → RiskCalculationException → 全站每个地址的
    风险接口 500（规则是全局的）。这里在唯一构造点夹取并回报是否发生夹取。

    Returns:
        (clamped_weight, was_clamped)
    """
    try:
        weight = 1.0 if value is None else float(value)
    except (TypeError, ValueError):
        return 0.0, True
    if not math.isfinite(weight):
        return 0.0, True
    clamped = min(max(weight, 0.0), 1.0)
    return clamped, clamped != weight


class RiskRuleStrategy:
    """
    风险规则策略接口
    策略模式：每个规则类型实现独立的评估逻辑
    """

    async def evaluate(
        self,
        address: str,
        chain: str,
        rule: RiskRule,
        db: AsyncSession,
        blockscout: BlockscoutService
    ) -> tuple[float, str]:
        """
        评估风险

        Returns:
            (score, description)
        """
        raise NotImplementedError


class ReportedAddressStrategy(RiskRuleStrategy):
    """被举报地址策略"""

    @typing_extensions.override
    async def evaluate(
        self,
        address: str,
        chain: str,
        rule: RiskRule,
        db: AsyncSession,
        blockscout: BlockscoutService
    ) -> tuple[float, str]:
        # [P0-002 Fix] 查询 AddressReport 模型实现举报检查
        result = await db.execute(
            select(func.count(AddressReport.id))
            .where(
                AddressReport.address == address,
                AddressReport.chain == chain,
                AddressReport.status == "confirmed"  # 只统计已确认的举报
            )
        )
        report_count = result.scalar() or 0

        minimum = (rule.condition or {}).get("min_reports", 1)
        if isinstance(minimum, int) and minimum > 0 and report_count >= minimum:
            weight = float(rule.risk_weight if rule.risk_weight is not None else 1.0)
            impact = float(rule.risk_score_impact if rule.risk_score_impact is not None else 50)
            # 每增加一个举报，增加一定分数（上限 100）
            score = min(report_count * impact, 100) * weight
            return score, f"地址被举报 {report_count} 次"

        return 0, ""


class SanctionedListStrategy(RiskRuleStrategy):
    """制裁名单策略（OFAC/SDN 等官方名单）

    数据由 data-sync 日更管道写入 address_risks.tags（含 OFAC 标记）。
    命中即在册，给满分/高档——制裁名单是确定性事实，不做概率加权。
    """

    # 在册标记（含历史来源名）
    MARKERS = ("OFAC", "sanctioned", "sdn", "STATIC_SNAPSHOT")

    @typing_extensions.override
    async def evaluate(
        self,
        address: str,
        chain: str,
        rule: RiskRule,
        db: AsyncSession,
        blockscout: BlockscoutService
    ) -> tuple[float, str]:
        tags = None
        try:
            result = await db.execute(
                select(AddressRisk.tags).where(
                    AddressRisk.address == address,
                    AddressRisk.chain == chain,
                )
            )
            tags = result.scalar()
        except Exception as exc:
            # 数据库不可用时仍可通过链上事实源判断；全部 RPC 失败则由上层显式报错。
            logger.warning("sanction_db_read_failed", error=str(exc))

        # Chain is authoritative in both directions when enabled. A stale DB hit must
        # never override an on-chain delisting; RPC failure remains an explicit error.
        # [AUDIT FIX 2026-12-08 P1] 链读失败不得让整站风险接口 500：
        # 公共 RPC 全部失败/超时/熔断开路时，降级为 unknown（链上事实不可得），
        # 回退数据库标签判定，并记录告警。原实现让 RuntimeError 直接冒泡。
        onchain = None
        try:
            onchain = await chain_registry_service.is_sanctioned(address, chain)
        except Exception as exc:
            logger.warning(
                "sanction_chain_read_unavailable_degraded",
                address=address,
                chain=chain,
                error_type=type(exc).__name__,
                error=str(exc)[:200],
            )
        return self.score_for(rule, onchain, tags)

    @classmethod
    def score_for(cls, rule: RiskRule, onchain: bool | None, tags: list[str] | None) -> tuple[float, str]:
        impact = float(rule.risk_score_impact if rule.risk_score_impact is not None else 100)
        weight = float(rule.risk_weight if rule.risk_weight is not None else 1.0)
        score = min(min(impact, 100) * weight, 100)
        if onchain is True:
            return score, "Sepolia RiskRegistry 风险标记（链上回读）"
        if onchain is False:
            return 0, ""

        if any(tag in cls.MARKERS for tag in tags or []):
            return score, "数据库风险标签（链上回读不可用，来源待核）"
        return 0, ""


class RiskListStrategy(RiskRuleStrategy):
    """Score independent fraud signals. Scam Sniffer was a historical import."""

    @staticmethod
    def decision_scope(
        decision: ScreeningDecision, score: float, factors: list[RiskFactor]
    ) -> Literal["live", "historical_only"]:
        """Classify a screening result without treating an archive hit as live evidence."""
        historical = HISTORICAL_REASON in decision.reason_codes
        live = (
            decision.list_status == "match"
            or decision.registry_flag is True
            or bool(decision.sources)
            or bool(factors)
            or score > 0
        )
        return "historical_only" if historical and not live else "live"

    @staticmethod
    def visible_tags(tags: list[str] | None) -> list[str]:
        if not tags or not any(source in tags for source in ARCHIVE_SOURCES):
            return tags or []
        return [tag for tag in tags if tag not in ARCHIVE_SOURCES and tag != "scam"]

    @classmethod
    def archive_only(cls, row: AddressRisk) -> bool:
        """Recognize only the uncorroborated score written by the former importer."""
        tags = getattr(row, "tags", None)
        if not tags or cls.visible_tags(tags) or row.risk_score != 75 or row.report_count:
            return False
        factors = row.risk_factors
        return factors is None or factors == [] or (
            isinstance(factors, list) and len(factors) == 1
            and isinstance(factors[0], dict) and factors[0].get("name") == "scam_list"
        )

    @classmethod
    def visible_record(cls, row: AddressRisk) -> AddressRiskResponse:
        archived = cls.archive_only(row)
        return AddressRiskResponse.model_validate({
            **vars(row),
            "record_scope": "historical_only" if archived else "live",
            "tags": cls.visible_tags(row.tags),
            "risk_score": 0 if archived else row.risk_score,
            "risk_level": RiskLevel.UNKNOWN.value if archived else row.risk_level,
            "risk_factors": [] if archived else row.risk_factors or [],
            "report_count": row.report_count or 0,
        })

    @staticmethod
    async def signals(address: str, chain: str, db: AsyncSession) -> tuple[bool, bool]:
        result = await db.execute(
            select(AddressRisk.tags).where(
                AddressRisk.address == address,
                AddressRisk.chain == chain,
            )
        )
        markers = {tag for tag in result.scalar() or [] if isinstance(tag, str)}
        historical = bool(markers.intersection(ARCHIVE_SOURCES))
        # The importer wrote "scam" alongside its source, not as corroboration.
        independent = bool(markers & {"phishing", "fraud", "hack"}) or (
            "scam" in markers and not historical
        )
        return historical, independent

    @typing_extensions.override
    async def evaluate(
        self,
        address: str,
        chain: str,
        rule: RiskRule,
        db: AsyncSession,
        blockscout: BlockscoutService
    ) -> tuple[float, str]:
        _, independent = await self.signals(address, chain, db)
        return self.score_for(rule, independent)

    @staticmethod
    def score_for(rule: RiskRule, hit: bool) -> tuple[float, str]:
        if hit:
            # 风险名单默认 75 分（对齐链上后为 MEDIUM，低于制裁的 100/CRITICAL）
            impact = float(rule.risk_score_impact if rule.risk_score_impact is not None else 75)
            weight = float(rule.risk_weight if rule.risk_weight is not None else 1.0)
            # [R3-M1] 钳制上界防 RiskFactor 校验 500
            return min(min(impact, 100) * weight, 100), "风险情报库在册（钓鱼/诈骗等社区情报；非官方制裁链上回读）"

        return 0, ""


class TransactionPatternStrategy(RiskRuleStrategy):
    """交易模式策略（高频交易）"""

    @typing_extensions.override
    async def evaluate(
        self,
        address: str,
        chain: str,
        rule: RiskRule,
        db: AsyncSession,
        blockscout: BlockscoutService
    ) -> tuple[float, str]:
        day_ago = datetime.now(UTC) - timedelta(hours=24)

        result = await db.execute(
            select(func.count(Transaction.id))
            .where(
                (Transaction.from_address == address) | (Transaction.to_address == address),
                Transaction.chain == chain,
                Transaction.block_timestamp >= day_ago
            )
        )
        tx_count_24h = result.scalar() or 0

        condition = rule.condition or {}
        max_tx_per_hour = condition.get("max_transactions_per_hour", 10)
        if isinstance(max_tx_per_hour, bool) or not isinstance(max_tx_per_hour, (int, float)) or max_tx_per_hour <= 0:
            logger.warning("transaction_pattern_invalid_threshold", rule_id=str(rule.id))
            return 0, ""
        weight = float(rule.risk_weight if rule.risk_weight is not None else 1.0)

        threshold = max_tx_per_hour * 24
        if tx_count_24h > threshold:
            impact = float(rule.risk_score_impact if rule.risk_score_impact is not None else 40)
            score = min(tx_count_24h / threshold * impact, 100) * weight
            return score, f"24小时内交易 {tx_count_24h} 笔"

        return 0, ""


class AddressAgeStrategy(RiskRuleStrategy):
    """地址年龄策略"""

    @typing_extensions.override
    async def evaluate(
        self,
        address: str,
        chain: str,
        rule: RiskRule,
        db: AsyncSession,
        blockscout: BlockscoutService
    ) -> tuple[float, str]:
        if not blockscout.covers_chain(chain):
            return 0, "address_history_unavailable"
        try:
            async with asyncio.timeout(6.0):
                stats = await blockscout.get_address_stats(address)
            first_tx = stats.get("first_transaction")

            if first_tx:
                try:
                    first_tx_time = datetime.fromisoformat(first_tx.replace('Z', '+00:00'))
                    age_days = (datetime.now(UTC) - first_tx_time).days

                    condition = rule.condition or {}
                    min_days = condition.get("min_days", 7)
                    if isinstance(min_days, bool) or not isinstance(min_days, (int, float)) or min_days <= 0:
                        logger.warning("address_age_invalid_threshold", rule_id=str(rule.id))
                        return 0, ""
                    weight = float(rule.risk_weight if rule.risk_weight is not None else 1.0)
                    age_days = max(age_days, 0)

                    if age_days < min_days:
                        impact = float(rule.risk_score_impact if rule.risk_score_impact is not None else 20)
                        score = (1 - age_days / min_days) * impact * weight
                        return score, f"地址创建仅 {age_days} 天"
                    return 0, ""
                except (ValueError, TypeError):
                    pass
        except Exception as e:
            logger.warning("address_age_check_failed", address=address, error=str(e))

        return 0, "address_history_unavailable"


class LargeTransferStrategy(RiskRuleStrategy):
    """大额转账策略"""

    @typing_extensions.override
    async def evaluate(
        self,
        address: str,
        chain: str,
        rule: RiskRule,
        db: AsyncSession,
        blockscout: BlockscoutService
    ) -> tuple[float, str]:
        condition = rule.condition or {}
        from decimal import Decimal, InvalidOperation
        try:
            threshold_eth = Decimal(str(condition.get("threshold_eth", 100)))
            if not threshold_eth.is_finite() or threshold_eth <= 0:
                raise InvalidOperation("threshold_eth must be positive")
        except (InvalidOperation, ValueError, TypeError):
            logger.warning("large_transfer_invalid_threshold", rule_id=str(rule.id))
            return 0, ""
        threshold_wei = int(threshold_eth * Decimal(10**18))
        weight = float(rule.risk_weight if rule.risk_weight is not None else 1.0)

        from sqlalchemy import Numeric, cast, or_

        result = await db.execute(
            select(Transaction)
            .where(
                or_(
                    Transaction.from_address == address,
                    Transaction.to_address == address
                ),
                Transaction.chain == chain,
                cast(Transaction.value, Numeric) >= threshold_wei
            )
            .order_by(Transaction.block_timestamp.desc())
            .limit(10)
        )
        large_txs = result.scalars().all()

        if large_txs:
            max_value = max(int(tx.value) for tx in large_txs) / 10**18
            impact = float(rule.risk_score_impact if rule.risk_score_impact is not None else 30)
            score = min(max_value / float(threshold_eth) * impact, 100) * weight
            return score, f"发现 {len(large_txs)} 笔大额交易，最大 {max_value:.2f} ETH"

        return 0, ""


class RiskEngineService:
    """
    风险评分引擎（重构版）

    核心改进：
    1. 累加制风险评分（而非平均制）
    2. 使用 risk_score_impact 字段
    3. Redis 缓存层（TTL 5分钟）
    4. 策略模式：规则评估可扩展
    5. 告警集成（计算失败时自动告警）
    """

    # 风险等级阈值
    # [AUDIT FIX 2026-09-18 R3-M11] 与 packages/shared RISK_THRESHOLDS 对齐
    # [FIX 2026-10-02] 进一步对齐链上 RiskRegistry.RiskTier 分级（30/50/80/95）：
    #   链上 5 档 UNKNOWN(0-29)/LOW(30-49)/MEDIUM(50-79)/HIGH(80-94)/CRITICAL(95-100)，
    #   展示层无 UNKNOWN，故 UNKNOWN+LOW 合并为 LOW(0-49)。
    #   原 30/70/90 与链上 tier 不一致（实证 scam score=75：链上 MEDIUM 不阻断、
    #   而后端重算 HIGH），现统一。判定用【左闭】语义（只比较各档下界 min，从高到低
    #   匹配，见 _calculate_risk_level）；元组的 max 仅作档位上界文档，不参与判定。
    #   这样 49.5 这类档间小数会正确归入下一档而非落空静默降为兜底 LOW。
    RISK_THRESHOLDS = {
        RiskLevel.LOW: (0, 49),
        RiskLevel.MEDIUM: (50, 79),
        RiskLevel.HIGH: (80, 94),
        RiskLevel.CRITICAL: (95, 100),
    }

    # 策略映射表
    STRATEGIES: dict[str, type] = {
        "reported_address": ReportedAddressStrategy,
        "high_frequency_transactions": TransactionPatternStrategy,
        "new_address": AddressAgeStrategy,
        "large_amount_transfer": LargeTransferStrategy,
        "sanctioned_list": SanctionedListStrategy,
        "scam_list": RiskListStrategy,
    }

    def __init__(
        self,
        db: AsyncSession,
        blockscout: BlockscoutService,
        cache: CacheService,
        alert: AlertService,
        address_repo: AddressRepository,
        transaction_repo: TransactionRepository,
        rule_repo: RuleRepository
    ) -> None:
        self.db = db
        self.blockscout = blockscout
        self.cache = cache
        self.alert = alert
        self.address_repo = address_repo
        self.transaction_repo = transaction_repo
        self.rule_repo = rule_repo

    def _calculate_risk_level(self, score: float) -> RiskLevel:
        """根据评分计算风险等级。

        [FIX 2026-10-02] 改为【左闭】判定（只比较 min，从高到低匹配），不再用
        `min <= score <= max` 的闭区间：score 为 float（total_score 累加各规则
        得到，未取整），闭区间在档间小数（如 49.5、79.5）会全部落空 → 静默返回
        兜底 LOW，把中高危误判为低危。按 min 降序匹配可无缝覆盖 [0,100]。
        """
        for level in (RiskLevel.CRITICAL, RiskLevel.HIGH, RiskLevel.MEDIUM, RiskLevel.LOW):
            if score >= self.RISK_THRESHOLDS[level][0]:
                return level
        return RiskLevel.LOW

    async def _evaluate_rule(
        self,
        address: str,
        chain: str,
        rule: RiskRule
    ) -> tuple[float, str]:
        """评估单个规则"""
        strategy_class = self.STRATEGIES.get(rule.name)

        if strategy_class:
            strategy = strategy_class()
            score, description = await strategy.evaluate(address, chain, rule, self.db, self.blockscout)
            import math
            score = float(score)
            if not math.isfinite(score):
                raise RiskCalculationException(
                    message=f"Rule produced a non-finite score: {rule.name}"
                )
            # [AUDIT FIX 2026-12-08 P1] 权重契约已统一为 0..1
            # （RiskFactor.weight 与规则 API 的 le=1）；此处只约束分数，
            # 风险因子权重在唯一构造点（calculate_address_risk）夹取。
            # 每个策略仍必须遵守 RiskFactor 的 0..100 分数契约。
            return min(max(score, 0.0), 100.0), description

        # 自定义规则（无注册策略）：使用 risk_score_impact 累加
        # [FIX] 必须 float() 转换：risk_score_impact 是 Numeric 列，读出来是 Decimal，
        # 直接与 float total_score 相加会抛 "unsupported operand +=: float and Decimal"
        # （生产实证：scam_list 规则在旧引擎无策略时走此兜底 → 500）。
        # [AUDIT FIX 2026-09-18 R3-H9] 原实现对所有被查询地址无条件加分——
        # 规则引擎没有通用 condition 求值器（condition JSON 由各策略自行解释），
        # 无策略规则的 condition 永远不会被评估。合规产品上"全局静默加分器"
        # 不可接受：现在仅当规则显式声明 condition.always_apply=true 时才加分，
        # 否则记警告日志并计 0 分（规则仍可见、不生效、不 500）。
        condition = rule.condition or {}
        if not executable_condition(rule.name, condition):
            logger.warning(
                "custom_rule_no_strategy_skipped",
                rule_name=rule.name,
                rule_id=str(rule.id),
                hint="自定义规则无注册策略：设置 condition.always_apply=true 才会无条件加分"
            )
            return 0.0, rule.description or ""
        impact = float(rule.risk_score_impact if rule.risk_score_impact is not None else 0)
        weight = float(rule.risk_weight if rule.risk_weight is not None else 1.0)
        score = min(max(impact * weight, 0), 100)
        return score, rule.description or ""

    async def calculate_address_risk(
        self,
        address: str,
        chain: str = "ethereum",
        force_refresh: bool = False
    ) -> tuple[float, RiskLevel, list[RiskFactor]]:
        """Preserve the internal three-value API used by transaction analysis."""
        score, level, factors, _ = await self.screen_address(address, chain, force_refresh)
        return score, level, factors

    async def _read_policy(self, *, protect: bool = False) -> ScreeningPolicy:
        if protect:
            await self.rule_repo.lock_for_screening()
        rows = await self.rule_repo.get_active_rules(include_overflow=True)
        return ScreeningPolicy.from_active(rows)

    async def screen_address(
        self,
        address: str,
        chain: str,
        force_refresh: bool = False,
        *,
        asset: str | None = None,
        operation: Literal["screen", "transfer"] = "screen",
        principal: str = "",
        read_only: bool = False,
    ) -> tuple[float, RiskLevel, list[RiskFactor], ScreeningDecision]:
        address = address.lower()
        daily = await DailyEvidence.load(self.db, chain)
        # A versioned release always requires the registry. Read its policy only
        # after the network call, so rules published while waiting are visible.
        policy = await self._read_policy() if daily.manifest is None else None
        evidence = await daily.for_address(
            address, chain, read_registry=policy is None or any(
                rule.name == "sanctioned_list" for rule in policy.rules
            ),
            refresh=force_refresh or operation == "transfer",
        )
        await check_registry_conflicts(self.cache, chain, {address: evidence})
        await daily.lock_projection(self.db, chain)
        if policy is None:
            policy = await self._read_policy(protect=True)
        return await self._screen(
            address, chain, asset, operation, principal, policy, evidence, force_refresh, read_only,
        )

    async def _screen(
        self, address: str, chain: str, asset: str | None, operation: Literal["screen", "transfer"],
        principal: str, policy: ScreeningPolicy, evidence: ScreeningEvidence, force_refresh: bool,
        read_only: bool = False,
    ) -> tuple[float, RiskLevel, list[RiskFactor], ScreeningDecision]:
        independent = False
        if any(rule.name == "scam_list" for rule in policy.rules):
            historical, independent = await RiskListStrategy.signals(address, chain, self.db)
            # A verified withdrawal overrides any leftover tag. Without a
            # verified list, preserve only a historical review warning.
            if historical and evidence.community_listed is None and HISTORICAL_REASON not in evidence.reason_codes:
                evidence.reason_codes.append(HISTORICAL_REASON)
        scope = digest([policy.version, evidence.data_version, evidence.block_hash, operation, asset, principal,
                        evidence.registry_flag, evidence.quality, evidence.community_listed, independent])
        namespace = "v3-ofac" if policy.ofac_scoped else "v2"
        cache_key = f"{self.cache.risk_key(address, chain)}:{namespace}:{scope}"
        score, level, factors, evaluated_at = await self._score(
            address, chain, policy, cache_key, force_refresh or operation == "transfer" or read_only,
            evidence, read_only, independent,
        )
        return score, level, factors, policy.decide(
            address, chain, asset, operation, evidence, score, factors, evaluated_at
        )

    async def screen_batch(
        self, addresses: list[str], chain: str, asset: str | None,
        operation: Literal["screen", "transfer"], principal: str, budget: float,
    ) -> list[BatchRiskCheckResultItem]:
        """Share one release and policy. Only network reads can run concurrently."""
        loop = asyncio.get_running_loop()
        start = loop.time()
        deadline = start + budget
        rpc_deadline = start + min(6.0, budget * 0.75)
        validated: list[str | None] = []
        for raw in addresses:
            try:
                validated.append(validate_address(raw, chain))
            except ValidationException:
                validated.append(None)
        policy = ScreeningPolicy([], None, [])
        observed: dict[str, ScreeningEvidence] = {}
        snapshot_issue: str | None = None
        errors: dict[str, Literal["timeout", "evaluation_failed"]] = {}

        async def observe(address: str) -> None:
            try:
                async with asyncio.timeout_at(rpc_deadline):
                    observation = await daily.for_address(
                        address, chain, read_registry=read_registry, refresh=operation == "transfer"
                    )
                    # Do not wait for an unrelated slow RPC before sharing a conflict.
                    if observation.quality == "conflict":
                        await check_registry_conflicts(self.cache, chain, {address: observation})
                    observed[address] = observation
            except TimeoutError:
                errors[address] = "timeout"
            except Exception as exc:
                logger.warning("batch_observation_failed", chain=chain, error_type=type(exc).__name__)
                errors[address] = "evaluation_failed"

        try:
            async with asyncio.timeout_at(deadline):
                daily = await DailyEvidence.load(self.db, chain)
                if daily.manifest is None:
                    policy = await self._read_policy()
                read_registry = daily.manifest is not None or any(
                    rule.name == "sanctioned_list" for rule in policy.rules
                )
                async with asyncio.TaskGroup() as group:
                    for address in dict.fromkeys(validated):
                        if address is not None:
                            group.create_task(observe(address))
                await check_registry_conflicts(
                    self.cache, chain, {k: v for k, v in observed.items() if v.quality == "valid"}
                )
                await daily.lock_projection(self.db, chain)
                if daily.manifest is not None:
                    policy = await self._read_policy(protect=True)
        except ConflictException as exc:
            snapshot_issue = "policy_changed" if exc.details.get("reason") == "policy_changed" else "release_changed"
            observed.clear()
        except TimeoutError:
            observed.clear()
            logger.warning("batch_snapshot_timed_out", chain=chain)
        except Exception as exc:
            observed.clear()
            logger.warning("batch_snapshot_failed", chain=chain, error_type=type(exc).__name__)

        results: list[BatchRiskCheckResultItem] = []
        for index, normalized in enumerate(validated):
            account = normalized or addresses[index][:64]
            error: Literal["timeout", "evaluation_failed", "invalid_address"] | None = None
            if normalized is None:
                error = "invalid_address"
            elif loop.time() >= deadline:
                error = "timeout"
            elif account not in observed:
                error = errors.get(account, "evaluation_failed")
            else:
                try:
                    async with asyncio.timeout_at(deadline), self.db.begin_nested():
                        score, level, factors, decision = await self._screen(
                            account, chain, asset, operation, principal, policy,
                            observed[account].model_copy(deep=True), False,
                        )
                except TimeoutError:
                    error = "timeout"
                except Exception as exc:
                    logger.warning("batch_check_address_failed", chain=chain, index=index,
                                   error_type=type(exc).__name__)
                    error = "evaluation_failed"
            if error:
                score, level, factors = 0.0, RiskLevel.UNKNOWN, []
                reasons = [error, snapshot_issue] if snapshot_issue else [error]
                decision = policy.decide(
                    account, chain, asset, operation, ScreeningEvidence(degraded=True, reason_codes=reasons),
                    score, factors, datetime.now(UTC),
                )
            results.append(BatchRiskCheckResultItem(
                index=index, error_code=error, address=account, chain=chain,
                record_scope=RiskListStrategy.decision_scope(decision, score, factors),
                risk_score=score, risk_level=level.value, risk_factors=[f.model_dump() for f in factors],
                known_address=decision.known_address,
                timestamp=decision.read_at.isoformat(), screening=decision,
            ))
        return results

    async def _score(
        self, address: str, chain: str, policy: ScreeningPolicy, cache_key: str, force_refresh: bool,
        evidence: ScreeningEvidence,
        read_only: bool, independent: bool,
    ) -> tuple[float, RiskLevel, list[RiskFactor], datetime]:

        # 检查缓存（非强制刷新）
        cacheable = policy.version is not None and "community_unavailable" not in evidence.reason_codes and not any(
            rule.name in {"new_address", "reported_address", "high_frequency_transactions", "large_amount_transfer"}
            for rule in policy.rules
        )
        if not force_refresh and cacheable:
            cached = await self.cache.get_optional_json(cache_key)
            if isinstance(cached, dict) and cached.get("community_scope") == evidence.community_scope:
                logger.info("risk_cache_hit", address=address, chain=chain)
                # [AUDIT FIX 2026-09-18 R3-L6] 缓存条目形状校验：异版本/残缺条目
                # （缺键/非法 level）原直接 KeyError/ValueError → 500。失败则回退重算。
                try:
                    evaluated_at = datetime.fromisoformat(cached["evaluated_at"])
                    age = (datetime.now(UTC) - evaluated_at).total_seconds()
                    if not 0 <= age < settings.RISK_CACHE_TTL:
                        raise ValueError("expired risk calculation")
                    return (
                        float(cached["score"]),
                        RiskLevel(cached["level"]),
                        [RiskFactor(**f) for f in cached["factors"]],
                        evaluated_at,
                    )
                except (KeyError, ValueError, TypeError) as e:
                    logger.warning("risk_cache_entry_invalid", address=address, error=str(e))

        if not read_only:
            logger.info("risk_calculation_started", address=address, chain=chain)

        try:
            # 计算各项风险因子（累加制）
            risk_factors: list[RiskFactor] = []
            total_score = 0.0

            for rule in policy.rules:
                if rule.name == "sanctioned_list":
                    tags = None
                    if evidence.registry_flag is None:
                        stored = await self.address_repo.get_by_address(address, chain)
                        tags = stored.tags if stored else None
                    score, description = SanctionedListStrategy.score_for(rule, evidence.registry_flag, tags)
                elif rule.name == "scam_list":
                    score, description = RiskListStrategy.score_for(rule, independent)
                else:
                    score, description = await self._evaluate_rule(address, chain, rule)
                    if rule.name == "new_address" and description == "address_history_unavailable":
                        evidence.reason_codes.append(description)
                        evidence.degraded = True

                if score > 0:
                    total_score += score
                    weight, was_clamped = _clamp_factor_weight(rule.risk_weight)
                    if was_clamped:
                        logger.warning(
                            "rule_risk_weight_clamped",
                            rule_name=rule.name,
                            rule_id=str(rule.id),
                            clamped_weight=weight,
                        )
                    factor_name = (
                        policy.sanction_factor(chain, evidence, datetime.now(UTC))
                        if rule.name == "sanctioned_list" else rule.name
                    )
                    risk_factors.append(RiskFactor(
                        name=factor_name,
                        weight=weight,
                        score=float(score),
                        description=description or rule.description
                    ))

            # [M-5 Fix] 封顶前先记录所有触发规则，避免信息丢失
            raw_total_score = total_score
            triggered_rule_names = [f.name for f in risk_factors]

            # 没有任何命中证据时返回 unknown，而不是把缺数据误报为低风险。
            total_score = min(total_score, 100)
            risk_level = (
                RiskLevel.UNKNOWN
                if not risk_factors
                else self._calculate_risk_level(total_score)
            )
            if read_only:
                return total_score, risk_level, risk_factors, datetime.now(UTC)

            # 如果发生封顶，记录被截断的原始分数和规则
            if raw_total_score > 100:
                logger.warning(
                    "risk_score_capped",
                    address=address,
                    raw_score=raw_total_score,
                    capped_score=total_score,
                    triggered_rules=triggered_rule_names,
                    rules_count=len(risk_factors)
                )

            # A user lookup without current or historical evidence is not risk
            # intelligence. Keep it ephemeral so it cannot enter search,
            # dashboards or public totals. Existing records are still updated
            # so a verified withdrawal can clear stale evidence.
            existing = await self.address_repo.get_by_address(address, chain)
            if risk_factors or existing is not None:
                # [AUDIT FIX 2026-12-08 P2] 先库后缓存：原实现先写缓存再写库，
                # 库写失败时缓存已被污染（后续请求命中"有结果"的缓存，而库里没有
                # 对应记录），反而让后续请求 404。现在先落库，成功后才写缓存。
                await self.address_repo.create_or_update(
                    address=address,
                    chain=chain,
                    risk_score=total_score,
                    risk_level=risk_level,
                    risk_factors=risk_factors
                )
            else:
                logger.info("risk_query_not_persisted", address=address, chain=chain)

            # 缓存结果
            evaluated_at = datetime.now(UTC)
            cache_data = {
                "community_scope": evidence.community_scope,
                "evaluated_at": evaluated_at.isoformat(),
                "score": total_score,
                "level": risk_level.value,
                "factors": [f.model_dump() for f in risk_factors]
            }
            if cacheable:
                cache_after_commit(self.db, self.cache, cache_key, cache_data, settings.RISK_CACHE_TTL)

            # 高风险告警
            if total_score >= 60:
                await self.alert.send_risk_alert(
                    address=address,
                    risk_score=total_score,
                    risk_level=risk_level.value,
                    indicators=[f.model_dump() for f in risk_factors]
                )

            logger.info(
                "risk_calculation_complete",
                address=address,
                score=total_score,
                level=risk_level.value,
                factors_count=len(risk_factors)
            )

            return total_score, risk_level, risk_factors, evaluated_at

        except Exception as e:
            if read_only:
                raise RiskCalculationException(message="Read-only risk calculation unavailable") from e
            await self.alert.send_alert(
                alert_type="address_risk_calculation_failed",
                message=f"地址风险计算失败: {address}",
                details={"address": address, "chain": chain},
                exc=e
            )
            logger.error(
                "risk_calculation_failed",
                address=address,
                error=str(e)
            )
            raise RiskCalculationException(
                message=f"Risk calculation failed for {address}",
                address=address
            ) from e

    async def analyze_transaction(
        self,
        tx_hash: str,
        chain: str = "ethereum"
    ) -> dict[str, Any]:
        """
        分析交易风险

        改进：
        - 缓存 Blockscout 查询结果
        - 累加关联地址风险
        """
        cache_key = self.cache.tx_key(tx_hash, chain) + ":historical-only"

        # 检查缓存
        cached = await self.cache.get_optional_json(cache_key)
        if isinstance(cached, dict):
            return cached

        logger.info("transaction_analysis_started", tx_hash=tx_hash, chain=chain)

        try:
            indicators = []
            total_score = 0.0

            # 从 Blockscout 获取交易详情
            tx_data = await self.blockscout.get_transaction(tx_hash)

            # [AUDIT FIX 2026-09-24 B9] from 键存在但值为 null 时
            # tx_data.get("from", {}) 返回 None（默认值仅对键缺失生效），
            # None.get(...) 抛 AttributeError——与 to:null 同类的空值防护。
            from_obj = tx_data.get("from") or {}
            from_addr = from_obj.get("hash", "")
            to_addr = (tx_data.get("to") or {}).get("hash", "")  # [R3-M10] to 可为 null
            value_wei = int(tx_data.get("value") or 0)  # value 为 null 时兜底 0
            value_eth = value_wei / 10**18

            # 检查关联地址风险（用 set 去重，避免自转账重复计算）
            addresses_to_check = set()
            if from_addr:
                addresses_to_check.add(from_addr)
            if to_addr:
                addresses_to_check.add(to_addr)

            for addr in addresses_to_check:
                score, level, _ = await self.calculate_address_risk(addr, chain)
                if score > 50:
                    if addr == from_addr:
                        indicators.append({
                            "type": "high_risk_sender",
                            "address": addr,
                            "score": score,
                            "level": level.value,
                        })
                        total_score += score * 0.6
                    if addr == to_addr:
                        indicators.append({
                            "type": "high_risk_receiver",
                            "address": addr,
                            "score": score,
                            "level": level.value,
                        })
                        total_score += score * 0.6

            # 检查大额交易
            if value_eth > 100:
                indicators.append({
                    "type": "large_amount",
                    "value_eth": value_eth,
                })
                total_score += min(value_eth / 1000 * 20, 30)

            # 检查合约调用
            if (tx_data.get("to") or {}).get("is_contract"):  # [R3-M10] to 可为 null
                indicators.append({
                    "type": "contract_call",
                    "contract": to_addr,
                })

            # 封顶
            total_score = min(total_score, 100)
            risk_level = self._calculate_risk_level(total_score)

            result = {
                "tx_hash": tx_hash,
                "chain": chain,
                "risk_score": total_score,
                "risk_level": risk_level.value,
                "indicators": indicators,
                "from_address": from_addr,
                "to_address": to_addr,
                "value_eth": value_eth,
                "analyzed_at": datetime.now(UTC).isoformat(),
            }

            # 保存到数据库
            try:
                await self.transaction_repo.create(
                    tx_hash=tx_hash,
                    chain=chain,
                    address=from_addr,
                    from_address=from_addr,
                    to_address=to_addr,
                    value=str(value_wei),
                    block_number=int(tx_data.get("block_number") or 0),  # [AUDIT FIX 2026-09-24] 部分 Blockscout 实例返回字符串
                    risk_score=total_score,
                    risk_level=risk_level,
                    risk_indicators=indicators,
                    status=tx_data.get("status") or "pending"  # [AUDIT FIX 2026-12-10] pending 交易该键为 null，显式 None 会绕过列默认值写入 NULL
                )
                cache_after_commit(self.db, self.cache, cache_key, result, settings.RISK_CACHE_TTL)
            except Exception as e:
                # [AUDIT FIX 2026-09-24 B19] 日志事件名原为 transaction_cache_failed，
                # 实为数据库持久化失败（与缓存无关），按实名记录便于排查。
                # [AUDIT FIX 2026-12-08 P0] 持久化失败不得静默：升级为 error 级
                # 日志并累加可观测指标（此前仅 warning，接口仍返回 200，
                # 数据静默丢失且无任何可监控信号）。
                risk_metrics.increment("transaction_persist_failed_total")
                logger.error(
                    "transaction_persist_failed",
                    tx_hash=tx_hash,
                    error_type=type(e).__name__,
                    error=str(e)[:500],
                )

            return result

        except Exception as e:
            await self.alert.send_alert(
                alert_type="transaction_analysis_failed",
                message=f"交易风险分析失败: {tx_hash}",
                details={"tx_hash": tx_hash, "chain": chain},
                exc=e
            )
            logger.error("transaction_analysis_failed", tx_hash=tx_hash, error=str(e))
            raise RiskCalculationException(
                message=f"Transaction analysis failed for {tx_hash}"
            ) from e

    async def create_risk_event(
        self,
        event_type: str,
        severity: RiskLevel,
        address: str,
        description: str,
        tx_hash: str | None = None,
        details: dict[str, Any] | None = None,
        triggered_rules: list[str] | None = None,
        *,
        chain: str = "ethereum",
    ) -> RiskEvent:
        """创建风险事件"""
        return await self.address_repo.create_event(
            event_type=event_type,
            severity=severity,
            address=address,
            description=description,
            tx_hash=tx_hash,
            details=details,
            triggered_rules=triggered_rules,
            chain=chain,
        )
