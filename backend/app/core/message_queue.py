"""Redis Streams message queue with bounded, persistent retry semantics."""

import asyncio
import contextlib
import json
import os
import socket
import time
import uuid
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any

import redis.asyncio as redis
from redis.asyncio import Redis

from app.config import get_settings
from app.core.logging import get_logger
from app.core.redis_policy import redis_text, single_attempt

logger = get_logger(__name__)
settings = get_settings()


@dataclass
class RiskUpdateMessage:
    """风险更新消息。"""

    address: str
    score: float
    tier: str
    timestamp: int
    source: str
    chain: str = "sepolia"

    def to_payload(self) -> dict[str, Any]:
        return {
            "address": self.address,
            "score": self.score,
            "tier": self.tier,
            "chain": self.chain,
        }


@dataclass
class MessageEnvelope:
    """消息信封（包含元数据）。"""

    type: str
    payload: dict[str, Any]
    timestamp: int
    source: str
    message_id: str
    retry_count: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "type": self.type,
            "payload": self.payload,
            "timestamp": self.timestamp,
            "source": self.source,
            "message_id": self.message_id,
            "retry_count": self.retry_count,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "MessageEnvelope":
        if not isinstance(data, dict):
            raise ValueError("Message envelope must be a JSON object")
        payload = data.get("payload", {})
        message_type = data.get("type", "")
        if not isinstance(payload, dict) or not isinstance(message_type, str) or not message_type:
            raise ValueError("Message envelope requires a type and object payload")
        retry_count = data.get("retry_count", 0)
        if isinstance(retry_count, bool) or not isinstance(retry_count, int) or retry_count < 0:
            raise ValueError("retry_count must be a non-negative integer")
        return cls(
            type=message_type,
            payload=payload,
            timestamp=data.get("timestamp", 0),
            source=data.get("source", ""),
            message_id=data.get("message_id", ""),
            retry_count=retry_count,
        )


class MessageQueue:
    """Redis Streams 消息队列。

    每条消息最多执行 ``MAX_RETRY_COUNT`` 次（含首次执行）。重投次数使用带 TTL 的
    Redis key 持久化，避免进程重启或 XAUTOCLAIM 后重试计数归零。
    """

    STREAM_RISK_UPDATES = "fides:stream:risk_updates"
    STREAM_DLQ = "fides:stream:dlq"
    CONSUMER_GROUP = "fides:cg:backend"
    DLQ_KEY = "fides:mq:dlq"
    MAX_RETRY_COUNT = 3
    BLOCK_TIMEOUT = 5000
    RECLAIM_IDLE_TIME_MS = 60_000
    RECLAIM_BATCH_SIZE = 5
    READ_BATCH_SIZE = 10
    HANDLER_TIMEOUT_SECONDS = 120.0
    RETRY_STATE_TTL_SECONDS = 24 * 60 * 60
    CONSUMER_NAME = "consumer"

    def __init__(self, redis_client: Redis | None = None) -> None:
        self._redis = redis_client
        self._handlers: dict[str, list[Callable[[MessageEnvelope], Awaitable[None]]]] = {}
        self._subscriber_task: asyncio.Task[None] | None = None
        self._running = False
        self._processing_message = False
        self._lifecycle_lock = asyncio.Lock()
        self.consumer_name = (
            f"{self.CONSUMER_NAME}-{socket.gethostname()}-{os.getpid()}-{uuid.uuid4().hex[:8]}"
        )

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

    async def _ensure_consumer_group(self) -> None:
        redis_client = await self._get_redis()
        try:
            await redis_client.xgroup_create(
                self.STREAM_RISK_UPDATES,
                self.CONSUMER_GROUP,
                id="0",
                mkstream=True,
            )
            logger.info(
                "consumer_group_created",
                stream=self.STREAM_RISK_UPDATES,
                group=self.CONSUMER_GROUP,
            )
        except redis.ResponseError as exc:
            if "BUSYGROUP" not in str(exc):
                raise

    async def publish_risk_update(
        self,
        address: str,
        score: float,
        tier: str,
        source: str = "backend",
        chain: str = "sepolia",
    ) -> str:
        message = MessageEnvelope(
            type="risk_update",
            payload={"address": address, "score": score, "tier": tier, "chain": chain},
            timestamp=int(time.time()),
            source=source,
            message_id=str(uuid.uuid4()),
        )
        redis_client = await self._get_redis()
        stream_id = await redis_client.xadd(
            self.STREAM_RISK_UPDATES,
            {"data": json.dumps(message.to_dict())},
            maxlen=10000,
            approximate=True,
        )
        logger.info(
            "message_published",
            stream=self.STREAM_RISK_UPDATES,
            stream_id=stream_id,
            message_id=message.message_id,
            source=source,
            address=address,
            score=score,
            tier=tier,
        )
        return redis_text(stream_id)

    async def publish_custom(
        self,
        message_type: str,
        payload: dict[str, Any],
        source: str = "backend",
    ) -> str:
        message = MessageEnvelope(
            type=message_type,
            payload=payload,
            timestamp=int(time.time()),
            source=source,
            message_id=str(uuid.uuid4()),
        )
        redis_client = await self._get_redis()
        stream_id = await redis_client.xadd(
            self.STREAM_RISK_UPDATES,
            {"data": json.dumps(message.to_dict())},
            maxlen=10000,
            approximate=True,
        )
        logger.info(
            "message_published",
            stream=self.STREAM_RISK_UPDATES,
            stream_id=stream_id,
            message_id=message.message_id,
            type=message_type,
            source=source,
        )
        return redis_text(stream_id)

    def _retry_key(self, stream_id: str) -> str:
        return f"fides:mq:delivery:{self.CONSUMER_GROUP}:{stream_id}"

    async def acknowledge_message(self, stream_id: str) -> bool:
        redis_client = await self._get_redis()
        result = await redis_client.xack(
            self.STREAM_RISK_UPDATES,
            self.CONSUMER_GROUP,
            stream_id,
        )
        if result:
            try:
                await redis_client.delete(self._retry_key(stream_id))
            except Exception as exc:
                # ACK 已成功；重试状态 TTL 保证残留 key 最终回收。
                logger.warning("message_retry_state_cleanup_failed", error=str(exc))
            logger.debug("message_acknowledged", stream_id=stream_id)
        return bool(result)

    async def is_message_pending(self, stream_id: str) -> bool:
        """精确检查指定消息是否仍在当前消费者组的 PEL 中。"""
        redis_client = await self._get_redis()
        pending = await redis_client.xpending_range(
            self.STREAM_RISK_UPDATES,
            self.CONSUMER_GROUP,
            min=stream_id,
            max=stream_id,
            count=1,
        )
        for item in pending:
            message_id = item.get("message_id")
            if isinstance(message_id, (bytes, str)) and redis_text(message_id) == stream_id:
                return True
        return False

    async def send_to_dlq(self, message: MessageEnvelope, reason: str) -> None:
        redis_client = await self._get_redis()
        dlq_entry = {
            "message": message.to_dict(),
            "reason": reason[:500],
            "failed_at": int(time.time()),
        }
        await redis_client.xadd(
            self.STREAM_DLQ,
            {"data": json.dumps(dlq_entry)},
            maxlen=1000,
            approximate=True,
        )
        await redis_client.lpush(self.DLQ_KEY, json.dumps(dlq_entry))
        await redis_client.ltrim(self.DLQ_KEY, 0, 999)
        logger.warning(
            "message_sent_to_dlq",
            message_id=message.message_id,
            reason=reason[:500],
            retry_count=message.retry_count,
        )

    async def get_dlq_messages(self, limit: int = 100) -> list[dict[str, Any]]:
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 0:
            raise ValueError("limit must be a non-negative integer")
        if limit == 0:
            return []
        redis_client = await self._get_redis()
        messages = await redis_client.lrange(self.DLQ_KEY, 0, limit - 1)
        result = []
        for msg_data in messages:
            try:
                result.append(json.loads(msg_data))
            except json.JSONDecodeError:
                logger.warning("dlq_message_parse_failed")
        return result

    async def retry_dlq_message(self, message_id: str) -> str | None:
        """重投 DLQ；先写主 Stream 再删 DLQ，确保发布失败不会丢消息。"""
        redis_client = await self._get_redis()
        messages = await redis_client.lrange(self.DLQ_KEY, 0, -1)
        for msg_data in messages:
            try:
                entry = json.loads(msg_data)
                if entry["message"]["message_id"] != message_id:
                    continue
                message = MessageEnvelope.from_dict(entry["message"])
                message.retry_count = 0
                message.message_id = str(uuid.uuid4())
                message.timestamp = int(time.time())
                stream_id = await redis_client.xadd(
                    self.STREAM_RISK_UPDATES,
                    {"data": json.dumps(message.to_dict())},
                    maxlen=10000,
                    approximate=True,
                )
                removed = await redis_client.lrem(self.DLQ_KEY, 1, redis_text(msg_data))
                if removed != 1:
                    logger.warning("dlq_retry_remove_race", message_id=message_id)
                logger.info(
                    "dlq_message_retried",
                    original_message_id=message_id,
                    new_message_id=message.message_id,
                    stream_id=stream_id,
                )
                return redis_text(stream_id)
            except (json.JSONDecodeError, KeyError, TypeError, ValueError):
                logger.warning("dlq_message_invalid")
        return None

    async def subscribe(
        self,
        handler: Callable[[MessageEnvelope], Awaitable[None]],
        message_type: str = "risk_update",
    ) -> None:
        if not callable(handler) or not message_type:
            raise ValueError("A callable handler and non-empty message_type are required")
        self._handlers.setdefault(message_type, []).append(handler)
        logger.info("message_handler_registered", type=message_type)

    async def start_subscriber(self) -> None:
        async with self._lifecycle_lock:
            if self._running and self._subscriber_task and not self._subscriber_task.done():
                return
            await self._ensure_consumer_group()
            self._running = True
            self._subscriber_task = asyncio.create_task(self._message_loop())
            logger.info(
                "message_subscriber_started",
                stream=self.STREAM_RISK_UPDATES,
                group=self.CONSUMER_GROUP,
                consumer=self.consumer_name,
            )

    async def stop_subscriber(self) -> None:
        async with self._lifecycle_lock:
            self._running = False
            task = self._subscriber_task
            self._subscriber_task = None
            if task and not task.done():
                try:
                    if self._processing_message:
                        # 让已开始的 handler 完成并 ACK；超时后才强制取消。
                        await asyncio.wait_for(
                            asyncio.shield(task),
                            timeout=self.HANDLER_TIMEOUT_SECONDS + 5,
                        )
                    else:
                        task.cancel()
                except TimeoutError:
                    task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
            logger.info("message_subscriber_stopped")

    async def _next_retry_count(self, stream_id: str) -> int:
        redis_client = await self._get_redis()
        script = """
        local count = redis.call('incr', KEYS[1])
        if count == 1 then redis.call('expire', KEYS[1], ARGV[1]) end
        return count
        """
        return int(
            await redis_client.eval(
                script,
                1,
                self._retry_key(stream_id),
                self.RETRY_STATE_TTL_SECONDS,
            )
        )

    async def _process_stream_message(
        self,
        stream_id: str,
        fields: dict[str, str],
        reclaimed: bool = False,
    ) -> None:
        try:
            data = json.loads(fields.get("data", ""))
            envelope = MessageEnvelope.from_dict(data)
        except (json.JSONDecodeError, TypeError, ValueError) as exc:
            logger.error(
                "message_parse_failed",
                error=str(exc),
                stream_id=stream_id,
            )
            await self.acknowledge_message(stream_id)
            return

        if reclaimed:
            persistent_count = await self._next_retry_count(stream_id)
            envelope.retry_count = max(envelope.retry_count + 1, persistent_count)
            if envelope.retry_count >= self.MAX_RETRY_COUNT:
                await self.send_to_dlq(envelope, "Max processing attempts exceeded")
                await self.acknowledge_message(stream_id)
                return

        handlers = self._handlers.get(envelope.type, [])
        if not handlers:
            logger.warning("message_handler_missing", type=envelope.type, stream_id=stream_id)
            await self.acknowledge_message(stream_id)
            return

        all_success = True
        for handler in handlers:
            try:
                await asyncio.wait_for(handler(envelope), timeout=self.HANDLER_TIMEOUT_SECONDS)
            except TimeoutError:
                all_success = False
                logger.error(
                    "message_handler_timeout",
                    stream_id=stream_id,
                    message_id=envelope.message_id,
                    handler=getattr(handler, "__name__", type(handler).__name__),
                    timeout=self.HANDLER_TIMEOUT_SECONDS,
                )
            except Exception as exc:
                all_success = False
                logger.error(
                    "message_handler_failed",
                    stream_id=stream_id,
                    message_id=envelope.message_id,
                    handler=getattr(handler, "__name__", type(handler).__name__),
                    error=str(exc),
                )

        if all_success:
            await self.acknowledge_message(stream_id)
            return

        logger.warning(
            "message_not_acknowledged",
            stream_id=stream_id,
            message_id=envelope.message_id,
            retry_count=envelope.retry_count,
        )
        if envelope.retry_count >= self.MAX_RETRY_COUNT:
            await self.send_to_dlq(envelope, "Message handler failed after all attempts")
            await self.acknowledge_message(stream_id)

    async def _process_with_tracking(
        self,
        stream_id: bytes | str,
        fields: Mapping[bytes, bytes] | Mapping[str, str],
        reclaimed: bool = False,
    ) -> None:
        self._processing_message = True
        try:
            # XAUTOCLAIM and XREADGROUP follow the client's decode_responses setting.
            normalized = {redis_text(k): redis_text(v) for k, v in fields.items()}
            await self._process_stream_message(redis_text(stream_id), normalized, reclaimed)
        finally:
            self._processing_message = False

    async def _message_loop(self) -> None:
        while self._running:
            try:
                redis_client = await self._get_redis()
                claimed = await redis_client.xautoclaim(
                    self.STREAM_RISK_UPDATES,
                    self.CONSUMER_GROUP,
                    self.consumer_name,
                    min_idle_time=self.RECLAIM_IDLE_TIME_MS,
                    start_id="0-0",
                    count=self.RECLAIM_BATCH_SIZE,
                )
                for stream_id, fields in claimed[1] if len(claimed) > 1 else []:
                    if not self._running:
                        break
                    await self._process_with_tracking(stream_id, fields, reclaimed=True)

                if not self._running:
                    break
                messages = await redis_client.xreadgroup(
                    groupname=self.CONSUMER_GROUP,
                    consumername=self.consumer_name,
                    streams={self.STREAM_RISK_UPDATES: ">"},
                    count=self.READ_BATCH_SIZE,
                    block=self.BLOCK_TIMEOUT,
                )
                # RESP2 returns pairs, RESP3 can return a mapping with a nested batch.
                streams = messages.items() if isinstance(messages, dict) else messages or []
                for _stream_name, stream_messages in streams:
                    if stream_messages and isinstance(stream_messages[0], list):
                        stream_messages = stream_messages[0]
                    for stream_id, fields, *_ in stream_messages:
                        if not self._running:
                            break
                        if stream_id is not None and fields is not None:
                            await self._process_with_tracking(stream_id, fields)
                    if not self._running:
                        break
            except asyncio.CancelledError:
                raise
            except redis.ResponseError as exc:
                # [AUDIT FIX 2026-12-08 P2] Redis 重启 / FLUSHALL 之后消费组会
                # 消失，xautoclaim/xreadgroup 抛 NOGROUP。原实现只记日志并
                # sleep，循环往复 → 消费组永不重建，消息队列永久停摆。
                if "NOGROUP" in str(exc):
                    logger.warning(
                        "consumer_group_missing_recreating",
                        stream=self.STREAM_RISK_UPDATES,
                        group=self.CONSUMER_GROUP,
                    )
                    try:
                        await self._ensure_consumer_group()
                    except Exception as recreate_exc:
                        logger.error(
                            "consumer_group_recreate_failed",
                            error=str(recreate_exc),
                        )
                    if self._running:
                        await asyncio.sleep(0.5)
                    continue
                logger.error("message_loop_error", error=str(exc))
                if self._running:
                    await asyncio.sleep(1)
            except Exception as exc:
                logger.error("message_loop_error", error=str(exc))
                if self._running:
                    await asyncio.sleep(1)

    async def close(self) -> None:
        await self.stop_subscriber()
        if self._redis:
            await self._redis.aclose()
            self._redis = None
        logger.info("message_queue_closed")


_message_queue: MessageQueue | None = None


def get_message_queue(redis_client: Redis | None = None) -> MessageQueue:
    global _message_queue
    if _message_queue is None:
        _message_queue = MessageQueue(redis_client)
    return _message_queue


async def reset_message_queue() -> None:
    global _message_queue
    if _message_queue:
        await _message_queue.close()
    _message_queue = None
