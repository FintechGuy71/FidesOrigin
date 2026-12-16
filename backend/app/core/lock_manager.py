"""基于 Redis 的分布式锁，提供安全释放与自适应续租。"""

import asyncio
import math
import secrets
import time
from types import TracebackType
from typing import Self

import redis.asyncio as redis
from redis.asyncio import Redis

from app.config import get_settings
from app.core.logging import get_logger
from app.core.redis_policy import single_attempt

logger = get_logger(__name__)
settings = get_settings()


class DistributedLockManager:
    """单 Redis 实例的 ownership-token 分布式锁（非多节点 Redlock）。"""

    LOCK_PREFIX = "fides:lock"
    DEFAULT_LOCK_TTL = 30
    WATCHDOG_INTERVAL = 10
    RETRY_INTERVAL = 0.5

    def __init__(self, redis_client: Redis | None = None) -> None:
        self._redis = redis_client
        self._watchdog_tasks: dict[str, asyncio.Task[None]] = {}
        self._watchdog_tokens: dict[str, str] = {}

    async def _get_redis(self) -> Redis:
        if self._redis is None:
            self._redis = redis.Redis(
                host=settings.REDIS_HOST,
                port=settings.REDIS_PORT,
                password=settings.REDIS_PASSWORD,
                db=settings.REDIS_DB,
                max_connections=settings.REDIS_POOL_SIZE,
                socket_connect_timeout=settings.REDIS_POOL_TIMEOUT,
                socket_timeout=settings.REDIS_POOL_TIMEOUT,
                retry=single_attempt(),
                socket_keepalive=True,
                health_check_interval=30,
                decode_responses=True,
            )
        return self._redis

    def _lock_key(self, resource: str) -> str:
        if not isinstance(resource, str) or not resource.strip() or len(resource) > 200:
            raise ValueError("resource must be a non-empty string of at most 200 characters")
        return f"{self.LOCK_PREFIX}:{resource}"

    def _generate_token(self) -> str:
        return secrets.token_urlsafe(32)

    @staticmethod
    def _validate_ttl(ttl: int) -> None:
        if isinstance(ttl, bool) or not isinstance(ttl, int) or ttl <= 0:
            raise ValueError("ttl must be a positive integer")

    async def acquire_lock(
        self,
        resource: str,
        ttl: int = DEFAULT_LOCK_TTL,
        blocking: bool = True,
        blocking_timeout: float | None = None,
    ) -> str | None:
        self._validate_ttl(ttl)
        if blocking_timeout is not None and (
            isinstance(blocking_timeout, bool)
            or not isinstance(blocking_timeout, (int, float))
            or not math.isfinite(blocking_timeout)
            or blocking_timeout < 0
        ):
            raise ValueError("blocking_timeout must be a finite non-negative number or None")

        redis_client = await self._get_redis()
        lock_key = self._lock_key(resource)
        token = self._generate_token()
        start_time = time.monotonic()

        while True:
            acquired = await redis_client.set(lock_key, token, nx=True, ex=ttl)
            if acquired:
                logger.info(
                    "lock_acquired",
                    resource=resource,
                    lock_key=lock_key,
                    token=token[:8] + "...",
                    ttl=ttl,
                )
                self._start_watchdog(resource, lock_key, token, ttl)
                return token

            if not blocking:
                logger.debug("lock_not_acquired_nonblocking", resource=resource, lock_key=lock_key)
                return None

            if blocking_timeout is not None:
                remaining = blocking_timeout - (time.monotonic() - start_time)
                if remaining <= 0:
                    logger.warning(
                        "lock_acquire_timeout",
                        resource=resource,
                        lock_key=lock_key,
                        blocking_timeout=blocking_timeout,
                    )
                    return None
                await asyncio.sleep(min(self.RETRY_INTERVAL, remaining))
            else:
                await asyncio.sleep(self.RETRY_INTERVAL)

    async def release_lock(self, resource: str, token: str) -> bool:
        redis_client = await self._get_redis()
        lock_key = self._lock_key(resource)
        # 错误 token 不得停止真实持有者的 watchdog。
        self._stop_watchdog(resource, expected_token=token)

        lua_script = """
        if redis.call("get", KEYS[1]) == ARGV[1] then
            return redis.call("del", KEYS[1])
        else
            return 0
        end
        """
        try:
            result = await redis_client.eval(lua_script, 1, lock_key, token)
            released = bool(result)
            if released:
                logger.info("lock_released", resource=resource, lock_key=lock_key)
            else:
                logger.warning(
                    "lock_release_failed_or_expired", resource=resource, lock_key=lock_key
                )
            return released
        except Exception as exc:
            logger.error("lock_release_error", resource=resource, lock_key=lock_key, error=str(exc))
            return False

    async def is_locked(self, resource: str) -> bool:
        redis_client = await self._get_redis()
        return bool(await redis_client.exists(self._lock_key(resource)))

    async def get_lock_ttl(self, resource: str) -> int:
        redis_client = await self._get_redis()
        return max(0, await redis_client.ttl(self._lock_key(resource)))

    async def _extend_lock_once(self, lock_key: str, token: str, ttl: int) -> bool:
        redis_client = await self._get_redis()
        lua_script = """
        if redis.call("get", KEYS[1]) == ARGV[1] then
            return redis.call("expire", KEYS[1], ARGV[2])
        else
            return 0
        end
        """
        result = await redis_client.eval(lua_script, 1, lock_key, token, str(ttl))
        return bool(result)

    async def extend_lock(self, resource: str, token: str, additional_ttl: int) -> bool:
        """将锁的剩余 TTL 设置为 ``additional_ttl`` 秒。"""
        self._validate_ttl(additional_ttl)
        lock_key = self._lock_key(resource)
        try:
            return await self._extend_lock_once(lock_key, token, additional_ttl)
        except Exception as exc:
            logger.error("lock_extend_error", resource=resource, error=str(exc))
            return False

    def _start_watchdog(self, resource: str, lock_key: str, token: str, ttl: int) -> None:
        self._stop_watchdog(resource)
        # 短 TTL 也必须至少在到期前续租一次；长 TTL 保持原有 10 秒上限。
        interval = max(0.1, min(float(self.WATCHDOG_INTERVAL), ttl / 3.0))

        async def watchdog() -> None:
            try:
                while True:
                    await asyncio.sleep(interval)
                    try:
                        extended = await self._extend_lock_once(lock_key, token, ttl)
                        if not extended:
                            logger.warning(
                                "watchdog_lock_lost", resource=resource, lock_key=lock_key
                            )
                            break
                        logger.debug("watchdog_lock_extended", resource=resource, lock_key=lock_key)
                    except asyncio.CancelledError:
                        raise
                    except Exception as exc:
                        # 瞬时 Redis 故障不应永久停用续租；下次到期前继续尝试。
                        logger.error("watchdog_error", resource=resource, error=str(exc))
            finally:
                current = asyncio.current_task()
                if self._watchdog_tasks.get(resource) is current:
                    self._watchdog_tasks.pop(resource, None)
                    self._watchdog_tokens.pop(resource, None)

        task = asyncio.create_task(watchdog())
        self._watchdog_tasks[resource] = task
        self._watchdog_tokens[resource] = token
        logger.debug("watchdog_started", resource=resource, lock_key=lock_key, interval=interval)

    def _stop_watchdog(
        self, resource: str, expected_token: str | None = None
    ) -> asyncio.Task[None] | None:
        if expected_token is not None and self._watchdog_tokens.get(resource) != expected_token:
            return None
        task = self._watchdog_tasks.pop(resource, None)
        self._watchdog_tokens.pop(resource, None)
        if task and not task.done():
            task.cancel()
            logger.debug("watchdog_stopped", resource=resource)
        return task

    async def close(self) -> None:
        tasks = []
        for resource in list(self._watchdog_tasks):
            task = self._stop_watchdog(resource)
            if task:
                tasks.append(task)
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if self._redis:
            await self._redis.aclose()
            self._redis = None
        logger.info("lock_manager_closed")

    async def acquire_chain_write_lock(
        self,
        blocking: bool = True,
        blocking_timeout: float | None = 60.0,
        ttl: int = 30,
    ) -> str | None:
        return await self.acquire_lock(
            resource="chain:write",
            ttl=ttl,
            blocking=blocking,
            blocking_timeout=blocking_timeout,
        )

    async def release_chain_write_lock(self, token: str) -> bool:
        return await self.release_lock("chain:write", token)

    async def is_chain_write_locked(self) -> bool:
        return await self.is_locked("chain:write")

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, exc_type: type[BaseException] | None, exc_val: BaseException | None, exc_tb: TracebackType | None) -> None:
        await self.close()


_lock_manager: DistributedLockManager | None = None


def get_lock_manager(redis_client: Redis | None = None) -> DistributedLockManager:
    global _lock_manager
    if _lock_manager is None:
        _lock_manager = DistributedLockManager(redis_client)
    return _lock_manager


async def reset_lock_manager() -> None:
    global _lock_manager
    if _lock_manager:
        await _lock_manager.close()
    _lock_manager = None
