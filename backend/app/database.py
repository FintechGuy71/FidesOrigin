"""
FidesOrigin 数据库配置（重构版）
统一使用 Pydantic Settings 配置，消除 os.getenv 分散读取
"""
import logging

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError  # [AUDIT FIX 2026-09-24 B14] 并发 seed 竞态处理
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool

from app.config import get_settings

# 注意：不能用 app.core.logging —— 它会触发 core.__init__ → core.di → database 的循环 import。
# 此处用标准库 logging。
logger = logging.getLogger(__name__)

settings = get_settings()

# 创建基类（用于 Alembic 和模型定义）

class Base(DeclarativeBase):
    """Shared ORM metadata for the application and Alembic."""


# [LOW Fix #23] 改为 lazy initialization，避免模块级导入时立即创建引擎
# 模块级引擎初始化会在 import 时就创建连接池，即使只是导入也消耗资源
_async_engine: AsyncEngine | None = None


def get_async_engine() -> AsyncEngine:
    """获取或创建异步数据库引擎（lazy initialization）"""
    global _async_engine
    if _async_engine is None:
        _async_engine = create_async_engine(
            settings.DATABASE_URL,
            pool_size=settings.DB_POOL_SIZE,
            max_overflow=settings.DB_MAX_OVERFLOW,
            pool_timeout=settings.DB_POOL_TIMEOUT,
            pool_recycle=settings.DB_POOL_RECYCLE,
            # [Audit Fix #12] Enable pool_pre_ping to verify connections before reuse
            pool_pre_ping=True,
            echo=settings.DEBUG,
            future=True,
        )
    return _async_engine


# 为了兼容现有代码，提供模块级别的引擎引用
# [LOW Fix #23] 不再模块级初始化，改为 None；需要时调用 get_async_engine()
async_engine = None

# [AUDIT FIX 2026-12-08 P0] test_engine 改为惰性工厂。
# create_async_engine 在构造时就会解析 dialect 并 import 对应 DBAPI，
# sqlite+aiosqlite → 立刻 import aiosqlite；而 aiosqlite 只在
# requirements-dev.txt 里，requirements.txt 只有 sqlalchemy[asyncio]
#（asyncio extra 仅包含 greenlet，不含 aiosqlite）→ 生产镜像在
# `import app.database` 时就抛 ModuleNotFoundError，容器启动即崩。
# 现在只有真正取用 test_engine / TestingSessionLocal（测试路径）时才创建。
_test_engine: AsyncEngine | None = None
_testing_session_local: async_sessionmaker[AsyncSession] | None = None


def get_test_engine() -> AsyncEngine:
    """获取（或惰性创建）测试引擎 —— 仅供测试路径使用。"""
    global _test_engine
    if _test_engine is None:
        _test_engine = create_async_engine(
            "sqlite+aiosqlite:///:memory:",
            poolclass=NullPool,
            connect_args={"check_same_thread": False},
        )
    return _test_engine


def get_testing_session_local() -> async_sessionmaker[AsyncSession]:
    """获取（或惰性创建）测试会话工厂。"""
    global _testing_session_local
    if _testing_session_local is None:
        _testing_session_local = async_sessionmaker(
            get_test_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
        )
    return _testing_session_local


def __getattr__(name: str) -> AsyncEngine | async_sessionmaker[AsyncSession]:
    """模块级惰性属性。

    保持 `from app.database import test_engine` / `TestingSessionLocal` 的
    向后兼容，但引擎只在真正取用时创建 —— 导入 app.database 不再依赖
    aiosqlite（生产镜像里根本没装）。
    """
    if name == "test_engine":
        return get_test_engine()
    if name == "TestingSessionLocal":
        return get_testing_session_local()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

# 创建会话工厂 - 使用函数以便在测试时可以被覆盖
_AsyncSessionLocal: async_sessionmaker[AsyncSession] | None = None


def get_async_session_maker() -> async_sessionmaker[AsyncSession]:
    """获取或创建异步会话工厂"""
    global _AsyncSessionLocal
    if _AsyncSessionLocal is None:
        _AsyncSessionLocal = async_sessionmaker(
            get_async_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
            autocommit=False,
            autoflush=False,
        )
    return _AsyncSessionLocal


class _LazyAsyncSessionLocal:
    """Lazy async session factory — defers engine creation until first use."""
    _factory: async_sessionmaker[AsyncSession] | None = None

    def _ensure_factory(self) -> async_sessionmaker[AsyncSession]:
        if self._factory is None:
            self._factory = get_async_session_maker()
        return self._factory

    def __call__(self, **kwargs: object) -> AsyncSession:
        return self._ensure_factory()(**kwargs)


# 模块级别兼容 — 惰性初始化，导入时不创建引擎
AsyncSessionLocal = _LazyAsyncSessionLocal()
async_session_maker = AsyncSessionLocal

# [AUDIT FIX 2026-12-08 P0] TestingSessionLocal 改为惰性（见 __getattr__）。


async def init_db() -> None:
    """初始化数据库（创建所有表 + 幂等 seed 默认规则）"""
    async with get_async_engine().begin() as conn:
        if conn.dialect.name == "postgresql":
            # Concurrent workers can both pass create_all's existence checks before
            # either commits the new enum types. Release the lock on commit or rollback.
            await conn.exec_driver_sql(
                "SELECT pg_advisory_xact_lock("
                "hashtext('fidesorigin.init_db'), hashtext(current_schema()))"
            )
        await conn.run_sync(Base.metadata.create_all)
    # seed 失败绝不能阻断启动：规则缺失可后续补救，启动崩溃才是灾难（曾导致 Render update_failed）
    try:
        await ensure_default_rules()
    except Exception as e:
        # 注意：stdlib logger 不支持 kwargs（names=/error=），必须用 %s 占位符风格，
        # 否则 Python 3.11 下 logger.error(..., error=...) 会抛 TypeError 再次崩溃
        logger.error("default_rules_seed_failed: %s", str(e))


async def ensure_default_rules() -> None:
    """幂等 seed 引擎必需的内置规则。

    背景：风险引擎按 DB 里的 risk_rules 行驱动（rule.name → STRATEGIES 映射）。
    `sanctioned_list` 规则此前靠手工建、不在任何迁移里；新增 `scam_list` 规则
    （链上风险名单）同样需要一条规则行才能被引擎调用。故统一在此幂等确保。
    [AUDIT FIX 2026-09-24 B14] 修正失实的 docstring：原注释声称
    "ON CONFLICT (name) DO NOTHING"，实际实现是 check-then-insert 且导入了
    pg_insert 却从未使用（死导入）。RiskRule.name 有 unique 约束，多实例并发
    seed 的竞态表现为 commit 时 IntegrityError——现显式捕获并按
    "已被并发实例 seed" 幂等处理（回滚后确认规则在库即可），不再冒泡到
    init_db 的兜底 except 制造误导性的 seed 失败日志。
    """
    # 延迟导入 RiskRule，避免 database ↔ models 循环 import
    from app.core.exceptions import ConflictException
    from app.models import RiskRule
    from app.repositories.rule_repository import RuleRepository

    async with get_async_session_maker()() as session:
        rules = [
            {
                "name": "sanctioned_list",
                "description": "官方制裁名单在册（OFAC/SDN 等）",
                "rule_type": "PATTERN",
                "category": "compliance",
                "risk_weight": 1.0,
                "risk_score_impact": 100.0,
                "priority": 1,
                "tags": ["sanctions", "compliance"],
                "is_active": True,
            },
            {
                "name": "scam_list",
                "description": "风险情报库在册（钓鱼/诈骗等社区情报）",
                "rule_type": "PATTERN",
                "category": "reputation",
                "risk_weight": 1.0,
                "risk_score_impact": 75.0,
                "priority": 2,
                "tags": ["scam", "phishing", "fraud"],
                "is_active": True,
            },
        ]
        try:
            for r in rules:
                # 用 ORM 对象而非裸 dict，让 SQLAlchemy 正确处理 native ENUM(rule_type) 的转换
                # （裸 dict + pg_insert 对 PG native enum 会因缺少显式 cast 而失败）
                exists = await session.execute(
                    select(RiskRule).where(RiskRule.name == r["name"])
                )
                if exists.scalar_one_or_none() is not None:
                    continue  # 已存在，跳过（幂等）
                try:
                    await RuleRepository(session).reserve_activation()
                except ConflictException:
                    logger.warning("default_rule_capacity_exhausted: %s", r["name"])
                    break
                session.add(RiskRule(**r))
                await session.flush()
            await session.commit()
        except IntegrityError:
            # [AUDIT FIX 2026-09-24 B14] 并发实例已抢先插入（name 唯一约束）
            await session.rollback()
            for r in rules:
                exists = await session.execute(
                    select(RiskRule).where(RiskRule.name == r["name"])
                )
                if exists.scalar_one_or_none() is None:
                    raise  # 非竞态原因的完整性错误，如实上抛
            logger.info("default_rules_seed_race_resolved: %s", [r["name"] for r in rules])
            return
        logger.info("default_rules_ensured: %s", [r["name"] for r in rules])
