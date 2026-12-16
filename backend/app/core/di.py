"""
FidesOrigin 依赖注入容器（重构版）
统一管理所有服务的生命周期和依赖关系
"""

from collections.abc import AsyncGenerator

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.lock_manager import DistributedLockManager, get_lock_manager, reset_lock_manager
from app.core.logging import get_logger
from app.core.message_queue import MessageQueue, get_message_queue, reset_message_queue
from app.repositories.address_repository import AddressRepository
from app.repositories.rule_repository import RuleRepository
from app.repositories.transaction_repository import TransactionRepository
from app.services.alert_service import AlertService
from app.services.blockscout_service import BlockscoutService
from app.services.cache_publication import CachePublications
from app.services.cache_service import CacheService
from app.services.risk_engine_service import RiskEngineService
from app.services.risk_sync_service import RiskSyncService
from app.services.risk_sync_service import get_risk_sync_service as create_risk_sync_service
from app.services.websocket_manager import WebSocketManager

logger = get_logger(__name__)
settings = get_settings()


class DIContainer:
    """
    依赖注入容器

    管理所有服务的单例实例和生命周期
    实现 Service Locator 模式
    """

    def __init__(self) -> None:
        self._cache: CacheService | None = None
        self._blockscout: BlockscoutService | None = None
        self._alert: AlertService | None = None
        self._ws_manager: WebSocketManager | None = None
        self._lock_manager: DistributedLockManager | None = None
        self._message_queue: MessageQueue | None = None
        self._initialized = False

    async def initialize(self) -> None:
        """初始化所有单例服务"""
        if self._initialized:
            return

        logger.info("di_container_initializing")

        # 初始化缓存服务
        self._cache = CacheService()
        try:
            await self._cache.connect()
        except Exception as e:
            logger.warning("cache_connect_failed", error=str(e))

        # 初始化 Blockscout 服务
        self._blockscout = BlockscoutService(cache=self._cache)

        # 初始化告警服务
        self._alert = AlertService()

        # 初始化 WebSocket 管理器
        self._ws_manager = WebSocketManager()

        self._initialized = True
        logger.info("di_container_initialized")

    async def shutdown(self) -> None:
        """关闭所有服务"""
        logger.info("di_container_shutting_down")

        if self._ws_manager:
            try:
                await self._ws_manager.close_all()
            except Exception as e:
                logger.warning("websocket_close_all_error", error=str(e))

        if self._cache:
            await self._cache.close()
            self._cache = None

        if self._blockscout:
            await self._blockscout.close()
            self._blockscout = None

        # [AUDIT FIX 2026-09-24 B15] 懒创建的 lock_manager / message_queue 持有
        # 各自的 Redis 连接，原 shutdown 从不关闭它们 → 优雅停机时连接泄漏。
        # 两者是模块级单例，关闭一次即可。
        #
        # [AUDIT FIX 2026-12-08 P2] 原实现只在容器自己创建过实例时才关闭，
        # 但 services/risk_sync_service.py:61-62 直接使用模块级
        # get_lock_manager() / get_message_queue()，容器的 _lock_manager /
        # _message_queue 始终是 None → 这两个 Redis 连接池从不关闭。
        # 现在无条件关闭模块级单例（reset_* 会 close() 并清空全局引用）。
        try:
            await reset_lock_manager()
        except Exception as e:
            logger.warning("lock_manager_close_error", error=str(e))
        self._lock_manager = None

        try:
            await reset_message_queue()
        except Exception as e:
            logger.warning("message_queue_close_error", error=str(e))
        self._message_queue = None

        self._alert = None
        self._ws_manager = None
        self._initialized = False

        logger.info("di_container_shutdown_complete")

    @property
    def cache(self) -> CacheService:
        """获取缓存服务（由 lifespan 初始化，不支持懒加载）"""
        if self._cache is None:
            raise RuntimeError(
                "CacheService not initialized. Call container.initialize() before accessing cache."
            )
        return self._cache

    @property
    def blockscout(self) -> BlockscoutService:
        """获取 Blockscout 服务（懒加载）"""
        if not self._blockscout:
            self._blockscout = BlockscoutService(cache=self.cache)
        return self._blockscout

    @property
    def alert(self) -> AlertService:
        """获取告警服务（懒加载）"""
        if not self._alert:
            self._alert = AlertService()
        return self._alert

    @property
    def ws_manager(self) -> WebSocketManager:
        """获取 WebSocket 管理器（懒加载）"""
        if not self._ws_manager:
            self._ws_manager = WebSocketManager()
        return self._ws_manager

    @property
    def lock_manager(self) -> DistributedLockManager:
        """获取分布式锁管理器（懒加载）"""
        if not self._lock_manager:
            self._lock_manager = get_lock_manager()
        return self._lock_manager

    @property
    def message_queue(self) -> MessageQueue:
        """获取消息队列（懒加载）"""
        if not self._message_queue:
            self._message_queue = get_message_queue()
        return self._message_queue

    # ==================== Repository 工厂方法 ====================

    def get_address_repository(self, db: AsyncSession) -> AddressRepository:
        """获取地址 Repository"""
        return AddressRepository(db)

    def get_transaction_repository(self, db: AsyncSession) -> TransactionRepository:
        """获取交易 Repository"""
        return TransactionRepository(db)

    def get_rule_repository(self, db: AsyncSession) -> RuleRepository:
        """获取规则 Repository"""
        return RuleRepository(db)

    # ==================== Service 工厂方法 ====================

    def get_risk_engine(self, db: AsyncSession) -> RiskEngineService:
        """获取风险引擎（每次请求创建新实例）"""
        return RiskEngineService(
            db=db,
            blockscout=self.blockscout,
            cache=self.cache,
            alert=self.alert,
            address_repo=self.get_address_repository(db),
            transaction_repo=self.get_transaction_repository(db),
            rule_repo=self.get_rule_repository(db),
        )

    def get_risk_sync_service(self, db: AsyncSession) -> RiskSyncService:
        """获取风险同步服务（每次请求创建新实例）"""
        return create_risk_sync_service(
            db=db,
            cache=self.cache,
            alert=self.alert,
            address_repo=self.get_address_repository(db),
        )


# 全局容器实例（向后兼容，建议新代码使用 create_container）
_container: DIContainer | None = None


def create_container() -> DIContainer:
    """创建新的 DI 容器实例（用于测试隔离）"""
    return DIContainer()


def get_container() -> DIContainer:
    """获取全局 DI 容器（懒初始化）"""
    global _container
    if _container is None:
        _container = create_container()
    return _container


async def init_container() -> None:
    """初始化容器"""
    container = get_container()
    # [R2 CI FIX] TESTING 模式不再跳过初始化：initialize() 内部的 CacheService.connect()
    # 失败会被捕获降级（Redis 不可用时自动回落 L1 内存缓存），而跳过初始化会让
    # container.cache 属性抛 RuntimeError("CacheService not initialized")，导致所有
    # 触及缓存的 API 测试失败。
    await container.initialize()


async def shutdown_container() -> None:
    """关闭容器"""
    global _container
    if _container:
        await _container.shutdown()
        _container = None


# ==================== FastAPI 依赖函数 ====================


# [Deploy Fix] 不得加 @asynccontextmanager：FastAPI 只识别原生 async generator
# 依赖；加了装饰器后 Depends(get_db) 注入的是未进入的 ContextManager，
# 业务侧 db.execute 直接 AttributeError（生产 500 根因）。
async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """
    获取数据库会话（FastAPI 依赖）

    原生 async generator：FastAPI 自动进入/退出，确保会话正确提交与关闭
    """
    from app.database import get_async_session_maker

    session = get_async_session_maker()()
    publications = CachePublications(session)
    try:
        yield session
        await session.commit()
    except Exception:
        await session.rollback()
        raise
    else:
        await publications.publish()
    finally:
        await session.close()


async def get_risk_engine(db: AsyncSession = Depends(get_db)) -> RiskEngineService:
    """获取风险引擎（FastAPI 依赖）"""
    return get_container().get_risk_engine(db)


async def get_ws_manager() -> WebSocketManager:
    """获取 WebSocket 管理器（FastAPI 依赖）"""
    return get_container().ws_manager


async def get_risk_sync_service(db: AsyncSession = Depends(get_db)) -> RiskSyncService:
    """获取风险同步服务（FastAPI 依赖）"""
    return get_container().get_risk_sync_service(db)
