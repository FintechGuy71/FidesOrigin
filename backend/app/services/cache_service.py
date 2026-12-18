"""
FidesOrigin 缓存服务(重构版)
Redis 连接池管理 + 多级缓存策略 + 缓存穿透保护
"""
import asyncio
import json
import json as _json_compat  # [LOW Fix #25] 使用 JSON 替代 pickle
import secrets
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from time import monotonic
from typing import Any, Literal, NotRequired, TypedDict, TypeVar

import redis.asyncio as redis
from redis.asyncio import Redis
from redis.asyncio.client import Pipeline
from redis.asyncio.retry import Retry

from app.config import get_settings
from app.core.logging import get_logger
from app.core.redis_policy import redis_text, single_attempt

logger = get_logger(__name__)
# settings = get_settings()  # 不再在模块级别缓存

T = TypeVar("T")


class _ConnectionOptions(TypedDict):
    max_connections: int
    socket_connect_timeout: float
    socket_timeout: float
    retry: Retry
    socket_keepalive: bool
    health_check_interval: int
    decode_responses: bool
    ssl: NotRequired[bool]
    ssl_cert_reqs: NotRequired[str]


class CacheService:
    """
    缓存服务

    特性:
    - 连接池管理(自动复用连接)
    - 多级缓存:内存(L1)+ Redis(L2)
    - 缓存穿透保护:布隆过滤器 + 空值缓存
    - 序列化:仅 JSON（pickle 已移除，见 [AUDIT FIX 2026-09-22]）
    """

    _PING_TIMEOUT = 2.0
    _FAILED_POOL_CLOSE_TIMEOUT = 0.25
    _MAX_BACKOFF = 30.0

    def __init__(self) -> None:
        self._redis: Redis | None = None
        self._lifecycle = asyncio.Lock()
        self._readiness: asyncio.Task[bool] | None = None
        self._retry_at: float | None = None
        self._backoff = 1.0
        self._local_cache: OrderedDict[str, str] = OrderedDict()
        self._local_ttl: dict[str, float] = {}
        self._local_max_entries = 10_000

    async def connect(self) -> None:
        """显式启动。容器会记录异常文本，所以不向上传递连接配置或原始错误。"""
        async with self._lifecycle:
            if self._redis is None and not await self._probe():
                raise ConnectionError("Redis connection failed")

    @staticmethod
    def _new_client() -> Redis:
        _settings = get_settings()
        common: _ConnectionOptions = {
            "max_connections": _settings.REDIS_POOL_SIZE,
            "socket_connect_timeout": _settings.REDIS_POOL_TIMEOUT,
            "socket_timeout": _settings.REDIS_POOL_TIMEOUT,
            "retry": single_attempt(),
            "socket_keepalive": True,
            "health_check_interval": 30,
            "decode_responses": True,
        }
        if _settings.REDIS_SSL:
            common["ssl"] = True
            common["ssl_cert_reqs"] = "required"
        if _settings.REDIS_URL:
            return redis.from_url(_settings.REDIS_URL, **common)
        return redis.Redis(
            host=_settings.REDIS_HOST,
            port=_settings.REDIS_PORT,
            password=_settings.REDIS_PASSWORD,
            db=_settings.REDIS_DB,
            **common,
        )

    async def _probe(self) -> bool:
        """仅在生命周期锁内执行。失败后由下一次探针触发退避重试，不重放业务命令。"""
        if self._retry_at is not None and monotonic() < self._retry_at:
            return False
        client = self._redis
        try:
            async with asyncio.timeout(self._PING_TIMEOUT):
                if client is None:
                    client = self._new_client()
                if await client.ping() is not True:
                    raise ConnectionError("Invalid Redis PING response")
        except (Exception, asyncio.CancelledError) as exc:
            # 已发布的连接池可能仍有在途请求，由 redis-py 负责其后续连接。
            if self._redis is None and client is not None:
                try:
                    async with asyncio.timeout(self._FAILED_POOL_CLOSE_TIMEOUT):
                        await client.aclose()
                except Exception:
                    logger.warning("cache_failed_pool_close_failed")
            if isinstance(exc, asyncio.CancelledError):
                raise
            self._retry_at = monotonic() + self._backoff
            self._backoff = min(self._backoff * 2, self._MAX_BACKOFF)
            logger.warning("cache_ping_failed", error_type=type(exc).__name__)
            return False
        self._retry_at = None
        self._backoff = 1.0
        if self._redis is None:
            # 断连期的本地写入未提交到 Redis，恢复后不能继续遮蔽共享值。
            self._local_cache.clear()
            self._local_ttl.clear()
            self._redis = client
            logger.info("cache_service_connected")
        return True

    async def _check_ready(self) -> bool:
        async with self._lifecycle:
            if self._redis is None and self._retry_at is None:
                # 从未启动或已经关闭，探针不能主动启动服务。
                return False
            return await self._probe()

    async def check_ready(self) -> bool:
        """同一进程的并发探针共享一次真实 PING，后续请求不复用历史成功结果。"""
        if self._readiness is None or self._readiness.done():
            self._readiness = asyncio.create_task(self._check_ready())
        return await asyncio.shield(self._readiness) and self.is_connected

    async def close(self) -> None:
        """关闭 Redis 连接"""
        async with self._lifecycle:
            client = self._redis
            self._redis = None
            self._retry_at = None
            self._backoff = 1.0
        if client is not None:
            await client.aclose()
            logger.info("cache_service_disconnected")

    @property
    def redis(self) -> Redis:
        if self._redis is None:
            raise RuntimeError("Cache service not connected. Call connect() first.")
        return self._redis

    # [AUDIT FIX 2026-09-24 B2] 公开连接状态探测。
    # 背景：CacheService 在未连接时对 get/set/incr 等一律返回软默认值
    # （None/False/1）而非抛异常。这使 security.RateLimiter 与 auth 登录锁定
    # 等"异常→本地降级"的错误处理路径在 Redis 启动期未连接时永远不会触发，
    # 安全控制（限流/账户锁定）被静默禁用。调用方现在可以用该属性显式判断
    # 连接状态并走降级路径。
    @property
    def is_connected(self) -> bool:
        """是否已建立 Redis 连接（connect() 成功过且未被 close）"""
        return self._redis is not None

    # L1 内存缓存默认 TTL(秒),比 Redis 更短以平衡一致性和性能
    L1_DEFAULT_TTL = 60

    def _is_local_expired(self, key: str) -> bool:
        """检查 L1 内存缓存是否过期"""
        expire_at = self._local_ttl.get(key)
        if expire_at is None:
            return True
        return datetime.now(UTC).timestamp() > expire_at

    def _set_local(self, key: str, value: str, ttl: int | None = None) -> None:
        """Write a bounded LRU entry; expired entries cannot accumulate forever."""
        now = datetime.now(UTC).timestamp()
        for old_key in list(self._local_cache):
            if self._is_local_expired(old_key):
                self._local_cache.pop(old_key, None)
                self._local_ttl.pop(old_key, None)
        self._local_cache[key] = value
        self._local_cache.move_to_end(key)
        self._local_ttl[key] = now + (ttl if ttl is not None else self.L1_DEFAULT_TTL)
        while len(self._local_cache) > self._local_max_entries:
            oldest, _ = self._local_cache.popitem(last=False)
            self._local_ttl.pop(oldest, None)

    def _get_local(self, key: str) -> str | None:
        """读取 L1 内存缓存,过期返回 None"""
        if self._is_local_expired(key):
            self._local_cache.pop(key, None)
            self._local_ttl.pop(key, None)
            return None
        value = self._local_cache.get(key)
        if value is not None:
            self._local_cache.move_to_end(key)
        return value

    def _delete_local(self, key: str) -> None:
        """删除 L1 内存缓存"""
        self._local_cache.pop(key, None)
        self._local_ttl.pop(key, None)

    @staticmethod
    def key(*parts: str) -> str:
        """生成缓存 key"""
        return ":".join(["fides"] + list(parts))

    @staticmethod
    def address_key(address: str, chain: str = "ethereum") -> str:
        return CacheService.key("address", chain.lower(), address.lower())

    @staticmethod
    def tx_key(tx_hash: str, chain: str = "ethereum") -> str:
        return CacheService.key("tx", chain.lower(), tx_hash.lower())

    @staticmethod
    def risk_key(address: str, chain: str = "ethereum") -> str:
        return CacheService.key("risk", chain.lower(), address.lower())

    @staticmethod
    def rules_key() -> str:
        return CacheService.key("rules", "active")

    # ==================== 基础操作 ====================

    async def get(self, key: str) -> str | None:
        """获取字符串缓存(L1 -> L2)"""
        # 1. 优先查 L1 内存缓存
        local_value = self._get_local(key)
        if local_value is not None:
            return local_value

        # 2. L1 未命中,查 Redis
        if self._redis is None:
            return None
        value = await self._redis.get(key)
        if value is not None:
            # decode_responses=True already returns str, no need for .decode()
            text = redis_text(value)
            self._set_local(key, text)
            return text
        return None

    async def set(
        self,
        key: str,
        value: str,
        expire: int | None = None,
        nx: bool = False
    ) -> bool:
        """设置字符串缓存(L1 + L2)，NX 失败不得污染本地副本。"""
        if self._redis is None:
            if nx and self._get_local(key) is not None:
                return False
            self._set_local(key, value, ttl=expire)
            # Preserve the legacy soft-failure result for unavailable Redis.
            return False
        result = await self._redis.set(key, value, ex=expire, nx=nx)
        if result:
            self._set_local(key, value, ttl=expire)
        return bool(result)

    async def delete(self, key: str) -> int:
        """删除缓存(L1 + L2)"""
        self._delete_local(key)
        if self._redis is None:
            return 0
        return await self._redis.delete(key)

    async def exists(self, key: str) -> bool:
        if self._redis is None:
            return False
        return await self._redis.exists(key) > 0

    async def ttl(self, key: str) -> int:
        if self._redis is None:
            return -2
        return await self._redis.ttl(key)

    async def incr(self, key: str) -> int:
        """原子递增"""
        if self._redis is None:
            return 1
        return await self._redis.incr(key)

    async def expire(self, key: str, seconds: int) -> bool:
        """设置过期时间"""
        if self._redis is None:
            return False
        return await self._redis.expire(key, seconds)

    # ==================== JSON 序列化 ====================

    async def get_optional_json(self, key: str) -> Any | None:
        """Redis latency and outages must not prevent a fresh risk evaluation."""
        try:
            async with asyncio.timeout(0.25):
                return await self.get_json(key)
        except Exception as exc:
            logger.warning("risk_cache_unavailable", error_type=type(exc).__name__)
            return None

    async def get_json(self, key: str) -> Any | None:
        """获取 JSON 缓存"""
        value = await self.get(key)
        if value is None:
            return None
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            logger.warning("cache_json_decode_failed", key=key)
            return None

    async def set_json(
        self,
        key: str,
        value: Any,
        expire: int | None = None
    ) -> bool:
        """设置 JSON 缓存"""
        return await self.set(key, json.dumps(value), expire=expire)

    # ==================== Pickle 序列化(二进制对象) ====================
    # [LOW Fix #25] 安全警告:pickle 反序列化存在任意代码执行风险
    # 推荐使用 get_json/set_json 替代。以下方法保留向后兼容但标记为不安全。
    # 如果必须缓存二进制对象,建议使用 JSON 序列化替代方案。

    async def get_object(self, key: str) -> Any | None:
        """获取对象缓存([LOW Fix #25] 仅 JSON 反序列化，pickle 反序列化已移除)"""
        if self._redis is None:
            return None
        # [AUDIT FIX 2026-09-24 B20] 把 redis.get 移入 try：decode_responses=True 时
        # 遗留的非 UTF-8 二进制数据（如历史 pickle 载荷）会在 redis 客户端解码阶段
        # 抛 UnicodeDecodeError——原位置在 try 之外，异常直接穿透本方法。
        try:
            value = await self._redis.get(key)
            if value is None:
                return None
            # [AUDIT FIX 2026-09-22] 移除 pickle.loads 回退：pickle 反序列化存在
            # 任意代码执行（RCE）风险——任何能写 Redis 的实体（含被攻破的内部服务）
            # 都可借此执行代码。get_object 无生产调用方，旧 pickle 数据已随
            # JSON 迁移废弃，安全优于向后兼容。
            if isinstance(value, bytes):
                value = value.decode()
            return _json_compat.loads(value)
        except (json.JSONDecodeError, UnicodeDecodeError, TypeError, ValueError) as e:
            logger.warning("cache_object_decode_failed", key=key, error=str(e))
            return None

    async def set_object(
        self,
        key: str,
        value: Any,
        expire: int | None = None
    ) -> bool:
        """设置对象缓存([LOW Fix #25] 仅 JSON 序列化，pickle 回退已移除)"""
        if self._redis is None:
            return False
        # [AUDIT FIX 2026-09-22] 移除 pickle.dumps 回退，与 get_object 的 JSON-only
        # 语义保持一致；不可 JSON 序列化的对象如实报错并记日志，不再静默降级。
        # （不使用 default=str，避免把任意对象静默字符串化后再读回时发生类型突变。）
        try:
            return bool(await self._redis.set(key, _json_compat.dumps(value), ex=expire))
        except (TypeError, ValueError) as e:
            logger.warning("cache_object_encode_failed", key=key, error=str(e))
            return False

    # ==================== Hash 操作 ====================

    async def hget(self, key: str, field: str) -> str | None:
        value = await self.redis.hget(key, field)
        # decode_responses=True already returns str
        return redis_text(value) if value else None

    async def hset(self, key: str, field: str, value: str) -> int:
        return await self.redis.hset(key, field, value)

    async def hgetall(self, key: str) -> dict[str, str]:
        data = await self.redis.hgetall(key)
        # decode_responses=True already returns str keys and values
        return {redis_text(k): redis_text(v) for k, v in data.items()}

    # ==================== 分布式锁 ====================

    async def acquire_lock(self, key: str, timeout: int = 30) -> str | Literal[False] | None:
        """Acquire a lock with an unguessable ownership token."""
        if self._redis is None:
            return False
        token = secrets.token_urlsafe(32)
        try:
            acquired = await self.redis.set(f"lock:{key}", token, nx=True, ex=timeout)
            return token if acquired else None
        except Exception:
            return None

    async def release_lock(self, key: str, token: str | None = None) -> int:
        """Release only the lock still owned by this exact token."""
        if self._redis is None or not token:
            return 0
        script = """
        if redis.call('GET', KEYS[1]) == ARGV[1] then
            return redis.call('DEL', KEYS[1])
        end
        return 0
        """
        try:
            return int(await self.redis.eval(script, 1, f"lock:{key}", token))
        except Exception:
            return 0

    # ==================== 缓存穿透保护 ====================

    async def get_or_set(
        self,
        key: str,
        factory: Callable[[], Awaitable[object]],
        expire: int = 300,
        null_expire: int = 60
    ) -> Any:
        """Execute a cache factory with bounded, ownership-safe single-flight."""
        cached = await self.get_json(key)
        if cached is not None:
            return None if cached == "__NULL__" else cached

        lock_key = f"lock:{key}"
        locked = await self.acquire_lock(lock_key, timeout=10)
        if not locked:
            import asyncio
            for attempt in range(3):
                await asyncio.sleep(0.1 * (attempt + 1))
                cached = await self.get_json(key)
                if cached is not None:
                    return None if cached == "__NULL__" else cached
                locked = await self.acquire_lock(lock_key, timeout=10)
                if locked:
                    break
            else:
                cached = await self.get_json(key)
                if cached is not None:
                    return None if cached == "__NULL__" else cached
                value = await factory()
                await self.set_json(key, "__NULL__" if value is None else value, expire=null_expire if value is None else expire)
                return value

        try:
            cached = await self.get_json(key)
            if cached is not None:
                return None if cached == "__NULL__" else cached
            value = await factory()
            await self.set_json(key, "__NULL__" if value is None else value, expire=null_expire if value is None else expire)
            return value
        finally:
            await self.release_lock(lock_key, locked)

    # ==================== 批量操作 ====================

    async def mget_json(self, keys: list[str]) -> list[Any | None]:
        """批量获取 JSON 缓存"""
        values = await self.redis.mget(keys)
        result: list[object] = []
        for v in values:
            if v is None:
                result.append(None)
            else:
                try:
                    # decode_responses=True already returns str
                    result.append(json.loads(v))
                except json.JSONDecodeError:
                    result.append(None)
        return result

    async def pipeline(self) -> Pipeline:
        """获取管道对象用于批量操作"""
        return self.redis.pipeline()

    # ==================== 清理操作 ====================

    async def clear_pattern(self, pattern: str) -> int:
        """按 pattern 清除缓存"""
        keys = []
        async for key in self.redis.scan_iter(match=pattern):
            keys.append(key)
        if keys:
            return await self.redis.delete(*keys)
        return 0
