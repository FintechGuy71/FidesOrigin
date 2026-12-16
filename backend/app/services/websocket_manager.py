"""
FidesOrigin WebSocket 管理器（重构版）
观察者模式：连接管理 + 消息广播 + 订阅过滤
"""

import asyncio
import math
from datetime import UTC, datetime, timedelta

from fastapi import WebSocket
from starlette.datastructures import State

from app.config import get_settings
from app.core.logging import get_logger
from app.schemas import MonitorStreamMessage, MonitorSubscription

logger = get_logger(__name__)
# settings = get_settings()  # 不再在模块级别缓存


class WebSocketManager:
    """
    WebSocket 连接管理器

    设计模式：观察者模式
    - 客户端订阅特定地址
    - 新交易/风险事件触发时广播给订阅者

    特性：
    - 连接数限制（防止资源耗尽）
    - 心跳检测（自动清理死连接）
    - 按地址索引（高效广播）
    - 风险评分过滤（只推送符合条件的）
    - [HIGH Fix #3] 每客户端消息速率限制（30条/分钟）
    """

    # [HIGH Fix #3] 每客户端最大消息速率：30条/分钟
    MAX_MESSAGES_PER_MINUTE = 30
    SEND_TIMEOUT_SECONDS = 10.0
    CLOSE_TIMEOUT_SECONDS = 5.0

    def __init__(self) -> None:
        self.active_connections: dict[str, WebSocket[State]] = {}
        self.address_subscriptions: dict[str, set[str]] = {}
        self.connection_configs: dict[str, MonitorSubscription] = {}
        self.connection_times: dict[str, datetime] = {}
        # [HIGH Fix #3] 客户端消息速率限制跟踪
        self._client_message_counts: dict[str, list[datetime]] = {}
        _settings = get_settings()
        self.max_connections = _settings.MONITOR_MAX_CONNECTIONS

    async def connect(
        self, websocket: WebSocket[State], client_id: str, subscription: MonitorSubscription
    ) -> bool:
        """
        接受新连接

        [LOW Fix #1] 注意：WebSocket accept 应由调用方（如 monitor.py）完成，
        本方法不再重复调用 accept()，避免 RuntimeError。

        Returns:
            bool: 是否成功连接
        """
        # 同一 client_id 的重建必须先移除旧索引，避免地址订阅残留。
        if client_id in self.active_connections:
            self.disconnect(client_id)
        # 检查连接数限制
        if len(self.active_connections) >= self.max_connections:
            logger.warning(
                "websocket_max_connections_reached",
                current=len(self.active_connections),
                max=self.max_connections,
            )
            await websocket.close(code=4003, reason="Server capacity exceeded")
            return False

        # [LOW Fix #1] 不再调用 websocket.accept() — 调用方已处理
        self.active_connections[client_id] = websocket
        self.connection_configs[client_id] = subscription
        self.connection_times[client_id] = datetime.now(UTC)
        # [HIGH Fix #3] 初始化消息计数
        # [AUDIT FIX 2026-12-10 P2] 用 setdefault 而非直接赋值：monitor.py 的
        # update_subscription 分支会 disconnect(keep_rate_limit=True) 后立刻
        # connect() 同一个 client_id。若此处重新置空，客户端只要交替发送
        # update_subscription 就能无限重置 30 条/分钟窗口，限速形同虚设。
        self._client_message_counts.setdefault(client_id, [])

        # 建立地址索引
        for address in subscription.addresses:
            address_lower = address.lower()
            if address_lower not in self.address_subscriptions:
                self.address_subscriptions[address_lower] = set()
            self.address_subscriptions[address_lower].add(client_id)

        logger.info(
            "websocket_client_connected",
            client_id=client_id,
            addresses_count=len(subscription.addresses),
            total_connections=len(self.active_connections),
        )
        return True

    def disconnect(self, client_id: str, *, keep_rate_limit: bool = False) -> None:
        """断开连接并清理

        [AUDIT FIX 2026-12-10 P2] `keep_rate_limit` 仅供 monitor.py 的
        update_subscription 分支使用 —— 那是「同一连接换订阅」而不是真正的断开，
        不应清空该客户端的 30 条/分钟窗口（否则限速可被无限重置）。
        """
        if client_id in self.active_connections:
            del self.active_connections[client_id]

        if client_id in self.connection_configs:
            subscription = self.connection_configs[client_id]
            for address in subscription.addresses:
                address_lower = address.lower()
                if address_lower in self.address_subscriptions:
                    self.address_subscriptions[address_lower].discard(client_id)
                    if not self.address_subscriptions[address_lower]:
                        del self.address_subscriptions[address_lower]
            del self.connection_configs[client_id]

        if client_id in self.connection_times:
            del self.connection_times[client_id]

        # [HIGH Fix #3] 清理消息计数
        if not keep_rate_limit and client_id in self._client_message_counts:
            del self._client_message_counts[client_id]

        logger.info(
            "websocket_client_disconnected",
            client_id=client_id,
            remaining_connections=len(self.active_connections),
        )

    async def send_message(
        self,
        client_id: str,
        message: MonitorStreamMessage,
        *,
        bypass_rate_limit: bool = False,
    ) -> bool:
        """发送消息给特定客户端（带速率限制）

        [AUDIT FIX 2026-12-10 P2] `bypass_rate_limit` 仅供服务端主动推送的握手
        / 初始快照帧使用（connected / initial_risk）。原实现对【所有】出站帧套用
        30 条/分钟限速，而 monitor.py 建连后要发 1 条 connected + 每个订阅地址
        1 条 initial_risk（上限 _MAX_SUBSCRIPTION_ADDRESSES = 100），订阅地址一多
        初始快照就被限速静默丢弃，且调用方从未检查返回值 —— 表现为「订阅成功但
        收不到任何风险数据」。这些帧由服务端生成、条数已被订阅上限约束，限速对
        它们没有防护意义。

        必须 keyword-only：既有调用方（tests/test_api_pending.py、
        tests/test_loop_regressions.py）用位置参数传 client_id / message。
        """
        config = self.connection_configs.get(client_id)
        if not config or client_id not in self.active_connections:
            return False
        if not self._matches_scope(config, message):
            return False

        # [HIGH Fix #3] 检查客户端消息速率
        if not bypass_rate_limit and not self._check_message_rate(client_id):
            logger.warning(
                "websocket_rate_limit_exceeded",
                client_id=client_id,
                max_per_minute=self.MAX_MESSAGES_PER_MINUTE,
            )
            return False

        try:
            websocket = self.active_connections[client_id]
            await asyncio.wait_for(
                websocket.send_json(message.model_dump(mode="json", exclude_none=True)),
                timeout=self.SEND_TIMEOUT_SECONDS,
            )
            self.mark_activity(client_id)
            return True
        except Exception as e:
            logger.warning(
                "websocket_send_failed",
                client_id=client_id,
                error_type=type(e).__name__,
            )
            self.disconnect(client_id)
            return False

    @staticmethod
    def _matches_scope(config: MonitorSubscription, message: MonitorStreamMessage) -> bool:
        # All delivery paths enforce the same envelope, including direct sends.
        scope = message.scope
        if any(key in message.data for key in ("tenant_id", "principal", "scope")):
            return False
        if scope is None:
            if message.tenant_id is not None:
                return False
            if any(key in message.data for key in ("asset", "purpose", "policy_version", "data_version")):
                return False
            if message.type == "system":
                return not any(key in message.data for key in ("address", "chain"))
            if config.scope is not None or message.data.get("chain", "ethereum") != "ethereum":
                return False
        elif (
            message.tenant_id is None
            or message.tenant_id != config.tenant_id
            or scope != config.scope
            or any(message.data.get(key, value) != value for key, value in scope.model_dump().items())
        ):
            return False
        address = message.data.get("address")
        if address is None:
            return scope is None
        return isinstance(address, str) and address.lower() in {a.lower() for a in config.addresses}

    def mark_activity(self, client_id: str) -> None:
        """刷新真实入站/出站活动，避免活跃连接被误判为 stale。"""
        if client_id in self.active_connections:
            self.connection_times[client_id] = datetime.now(UTC)

    def _check_message_rate(self, client_id: str) -> bool:
        """
        [HIGH Fix #3] 检查客户端消息速率是否超过限制。
        使用滑动窗口：统计最近 60 秒内的消息数。
        """
        now = datetime.now(UTC)
        minute_ago = now - timedelta(seconds=60)

        counts = self._client_message_counts.get(client_id, [])
        # 清理过期记录
        counts = [t for t in counts if t > minute_ago]

        if len(counts) >= self.MAX_MESSAGES_PER_MINUTE:
            self._client_message_counts[client_id] = counts
            return False

        counts.append(now)
        self._client_message_counts[client_id] = counts
        return True

    async def broadcast_to_address(
        self, address: str, message: MonitorStreamMessage, min_risk_score: float = 0.0
    ) -> int:
        """
        广播消息给订阅了特定地址的所有客户端

        Returns:
            int: 成功发送的客户端数量
        """
        address_lower = address.lower()
        target = message.data.get("address", address)
        if not isinstance(target, str) or target.lower() != address_lower:
            return 0
        if address_lower not in self.address_subscriptions:
            return 0

        client_ids = self.address_subscriptions[address_lower].copy()
        raw_risk_score = message.data.get("risk_score", 0)
        # [AUDIT FIX 2026-12-08 P3] risk_score 原本未校验：非数值（None/字符串）
        # 在比较时抛 TypeError，中断【整次】广播——一条坏消息会让该地址的所有
        # 订阅者都收不到推送。现做数值校验：非法则跳过并告警。
        try:
            msg_risk_score = float(raw_risk_score)
        except (TypeError, ValueError):
            logger.warning(
                "websocket_broadcast_invalid_risk_score",
                value_type=type(raw_risk_score).__name__,
            )
            return 0
        if not math.isfinite(msg_risk_score):
            logger.warning(
                "websocket_broadcast_invalid_risk_score",
                value_type=type(raw_risk_score).__name__,
            )
            return 0
        recipients = [
            client_id
            for client_id in client_ids
            if (config := self.connection_configs.get(client_id)) is not None
            and message.type in config.event_types
            and msg_risk_score >= max(min_risk_score, config.min_risk_score)
        ]
        results = await asyncio.gather(
            *(self.send_message(client_id, message) for client_id in recipients)
        )
        return sum(results)

    async def broadcast(self, message: MonitorStreamMessage) -> int:
        """并发广播；send_message 自身负责超时、失败清理与速率限制。"""
        if message.type != "system":
            address = message.data.get("address")
            if not isinstance(address, str):
                return 0
            return await self.broadcast_to_address(address, message)
        results = await asyncio.gather(
            *(self.send_message(client_id, message) for client_id in list(self.active_connections))
        )
        return sum(results)

    async def send_heartbeat(self, client_id: str) -> bool:
        """发送心跳消息"""
        return await self.send_message(
            client_id,
            MonitorStreamMessage(
                type="system",
                data={"event": "heartbeat", "timestamp": datetime.now(UTC).isoformat()},
            ),
        )

    def get_stats(self, *, principal: str | None = None) -> dict[str, object]:
        """获取连接统计"""
        clients = [
            client_id for client_id, config in self.connection_configs.items()
            if principal is None or (config.tenant_id and principal == f"apikey:{config.tenant_id}")
        ]
        addresses = {
            address.lower() for client_id in clients
            for address in self.connection_configs[client_id].addresses
        }
        return {
            "total_connections": len(clients),
            "total_subscribed_addresses": len(addresses),
            "max_connections": self.max_connections,
            "connections": clients,
            "connection_times": {k: self.connection_times[k].isoformat() for k in clients},
        }

    async def _close_client(self, client_id: str, code: int, reason: str) -> None:
        try:
            websocket = self.active_connections.get(client_id)
            if websocket:
                await asyncio.wait_for(
                    websocket.close(code=code, reason=reason),
                    timeout=self.CLOSE_TIMEOUT_SECONDS,
                )
        except Exception as e:
            logger.debug("websocket_close_failed", client_id=client_id, error_type=type(e).__name__)
        finally:
            self.disconnect(client_id)

    async def close_all(self) -> None:
        """并发关闭所有连接；单个慢客户端不能无限拖延停机。"""
        await asyncio.gather(
            *(
                self._close_client(client_id, 1001, "Server shutting down")
                for client_id in list(self.active_connections)
            )
        )
        logger.info("websocket_all_connections_closed")

    async def cleanup_stale_connections(self, max_age_seconds: int = 300) -> int:
        """清理长时间无活动的连接，关闭和索引回收均受超时保护。"""
        if isinstance(max_age_seconds, bool) or max_age_seconds <= 0:
            raise ValueError("max_age_seconds must be positive")
        now = datetime.now(UTC)
        stale_clients = [
            client_id
            for client_id, active_at in list(self.connection_times.items())
            if (now - active_at).total_seconds() > max_age_seconds
        ]
        await asyncio.gather(
            *(
                self._close_client(client_id, 4002, "Connection timeout")
                for client_id in stale_clients
            )
        )
        if stale_clients:
            logger.info("websocket_stale_connections_cleaned", count=len(stale_clients))
        return len(stale_clients)
