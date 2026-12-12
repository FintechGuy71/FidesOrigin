"""长期运行循环的可靠性、边界和资源生命周期回归测试。"""

import asyncio
import json
import time

import pytest
from fastapi import WebSocketDisconnect

from app.core.lock_manager import DistributedLockManager
from app.core.message_queue import MessageQueue


@pytest.mark.asyncio
async def test_failed_message_exhausts_persistent_attempts_and_reaches_dlq(fake_redis):
    queue = MessageQueue(fake_redis)
    attempts = 0

    async def failing_handler(_message):
        nonlocal attempts
        attempts += 1
        raise RuntimeError("transient failure")

    await queue.subscribe(failing_handler)
    await queue._ensure_consumer_group()
    stream_id = await queue.publish_risk_update("0xabc", 80, "HIGH")
    messages = await fake_redis.xreadgroup(
        queue.CONSUMER_GROUP, queue.consumer_name, {queue.STREAM_RISK_UPDATES: ">"}
    )
    fields = messages[0][1][0][1]

    await queue._process_stream_message(stream_id, fields)
    for _ in range(queue.MAX_RETRY_COUNT - 1):
        claimed = await fake_redis.xautoclaim(
            queue.STREAM_RISK_UPDATES,
            queue.CONSUMER_GROUP,
            queue.consumer_name,
            min_idle_time=0,
            start_id="0-0",
        )
        await queue._process_stream_message(stream_id, claimed[1][0][1], reclaimed=True)

    assert attempts == queue.MAX_RETRY_COUNT
    assert await queue.is_message_pending(stream_id) is True

    claimed = await fake_redis.xautoclaim(
        queue.STREAM_RISK_UPDATES,
        queue.CONSUMER_GROUP,
        queue.consumer_name,
        min_idle_time=0,
        start_id="0-0",
    )
    await queue._process_stream_message(stream_id, claimed[1][0][1], reclaimed=True)

    assert attempts == queue.MAX_RETRY_COUNT
    assert await queue.is_message_pending(stream_id) is False
    dlq = await queue.get_dlq_messages()
    assert len(dlq) == 1
    assert dlq[0]["message"]["message_id"]
    assert await fake_redis.exists(queue._retry_key(stream_id)) == 0
    await queue.close()


@pytest.mark.asyncio
async def test_second_handler_failure_does_not_get_hidden_by_first_success(fake_redis):
    queue = MessageQueue(fake_redis)
    calls = []

    async def first(_message):
        calls.append("first")

    async def second(_message):
        calls.append("second")
        raise RuntimeError("failed")

    await queue.subscribe(first)
    await queue.subscribe(second)
    await queue._ensure_consumer_group()
    stream_id = await queue.publish_risk_update("0xabc", 80, "HIGH")
    messages = await fake_redis.xreadgroup(
        queue.CONSUMER_GROUP, queue.consumer_name, {queue.STREAM_RISK_UPDATES: ">"}
    )
    fields = messages[0][1][0][1]
    await queue._process_stream_message(stream_id, fields)

    assert calls == ["first", "second"]
    assert await queue.is_message_pending(stream_id) is True
    await queue.close()


@pytest.mark.asyncio
async def test_reclaimed_message_without_handler_is_acknowledged(fake_redis):
    queue = MessageQueue(fake_redis)
    await queue._ensure_consumer_group()
    stream_id = await queue.publish_custom("unhandled", {"value": 1})
    await fake_redis.xreadgroup(
        queue.CONSUMER_GROUP, queue.consumer_name, {queue.STREAM_RISK_UPDATES: ">"}
    )
    claimed = await fake_redis.xautoclaim(
        queue.STREAM_RISK_UPDATES,
        queue.CONSUMER_GROUP,
        queue.consumer_name,
        min_idle_time=0,
        start_id="0-0",
    )
    await queue._process_stream_message(stream_id, claimed[1][0][1], reclaimed=True)
    assert await queue.is_message_pending(stream_id) is False
    await queue.close()


@pytest.mark.asyncio
async def test_non_object_envelope_is_poison_acked_without_loop_failure(fake_redis):
    queue = MessageQueue(fake_redis)
    await queue._ensure_consumer_group()
    stream_id = await fake_redis.xadd(queue.STREAM_RISK_UPDATES, {"data": "[]"})
    await fake_redis.xreadgroup(
        queue.CONSUMER_GROUP, queue.consumer_name, {queue.STREAM_RISK_UPDATES: ">"}
    )
    await queue._process_stream_message(stream_id, {"data": "[]"})
    assert await queue.is_message_pending(stream_id) is False
    await queue.close()


@pytest.mark.asyncio
async def test_subscriber_start_failure_is_retryable_and_names_are_unique(fake_redis):
    first = MessageQueue(fake_redis)
    second = MessageQueue(fake_redis)
    assert first.consumer_name != second.consumer_name

    async def fail_group():
        raise ConnectionError("Redis unavailable")

    first._ensure_consumer_group = fail_group
    with pytest.raises(ConnectionError):
        await first.start_subscriber()
    assert first._running is False
    assert first._subscriber_task is None
    await first.close()
    await second.close()


@pytest.mark.asyncio
async def test_short_ttl_lock_is_renewed_before_expiry(fake_redis):
    manager = DistributedLockManager(fake_redis)
    token = await manager.acquire_lock("short-ttl", ttl=1, blocking=False)
    assert token
    await asyncio.sleep(1.2)
    assert await manager.is_locked("short-ttl") is True
    assert await manager.release_lock("short-ttl", token) is True
    await manager.close()


@pytest.mark.asyncio
async def test_wrong_token_cannot_stop_owner_watchdog(fake_redis):
    manager = DistributedLockManager(fake_redis)
    token = await manager.acquire_lock("owned", ttl=10, blocking=False)
    watchdog = manager._watchdog_tasks["owned"]

    assert await manager.release_lock("owned", "wrong-token") is False
    assert manager._watchdog_tasks["owned"] is watchdog
    assert not watchdog.done()
    assert await manager.is_locked("owned") is True

    assert await manager.release_lock("owned", token) is True
    await manager.close()


@pytest.mark.asyncio
async def test_lock_wait_timeout_and_ttl_validation(fake_redis):
    manager = DistributedLockManager(fake_redis)
    manager.RETRY_INTERVAL = 0.01

    async def not_acquired(*_args, **_kwargs):
        return None

    fake_redis.set = not_acquired
    started = time.monotonic()
    assert await manager.acquire_lock("busy", blocking_timeout=0.03) is None
    assert time.monotonic() - started < 0.25
    with pytest.raises(ValueError):
        await manager.acquire_lock("bad-ttl", ttl=0, blocking=False)
    with pytest.raises(ValueError):
        await manager.acquire_lock("bad-timeout", blocking_timeout=float("nan"))
    await manager.close()


class FakeAuthWebSocket:
    def __init__(self, incoming=None, accept_error=None):
        self.incoming = list(incoming or [])
        self.accept_error = accept_error
        self.headers = {}
        self.closed = None
        self.sent = []

    async def accept(self):
        if self.accept_error:
            raise self.accept_error

    async def receive_text(self):
        if not self.incoming:
            raise WebSocketDisconnect()
        value = self.incoming.pop(0)
        if isinstance(value, BaseException):
            raise value
        return value

    async def send_json(self, payload):
        self.sent.append(payload)

    async def close(self, code=1000, reason=""):
        self.closed = (code, reason)


VALID_ADDRESS = "0x" + "1" * 40


@pytest.mark.asyncio
async def test_auth_non_object_and_accept_failure_always_release_quota():
    from app.controllers import monitor
    from app.services.websocket_manager import WebSocketManager

    monitor._pending_auth_count = 0
    ws = FakeAuthWebSocket(["[]"])
    await monitor.monitor_stream(ws, VALID_ADDRESS, 0.0, None, WebSocketManager())
    assert ws.closed[0] == 4001
    assert monitor._pending_auth_count == 0

    failing = FakeAuthWebSocket(accept_error=RuntimeError("accept failed"))
    with pytest.raises(RuntimeError):
        await monitor.monitor_stream(failing, VALID_ADDRESS, 0.0, None, WebSocketManager())
    assert monitor._pending_auth_count == 0


@pytest.mark.asyncio
async def test_auth_verification_failure_does_not_leak_quota(monkeypatch):
    from app.controllers import monitor
    from app.core import security
    from app.services.websocket_manager import WebSocketManager

    async def fail_verify(_key, _db):
        raise ConnectionError("auth store unavailable")

    monkeypatch.setattr(security, "verify_api_key", fail_verify)
    monitor._pending_auth_count = 0
    ws = FakeAuthWebSocket([json.dumps({"type": "auth", "api_key": "secret"})])
    await monitor.monitor_stream(ws, VALID_ADDRESS, 0.0, None, WebSocketManager())
    assert ws.closed[0] == 1011
    assert monitor._pending_auth_count == 0


@pytest.mark.asyncio
async def test_initial_subscription_rejects_excessive_address_count():
    from app.controllers import monitor
    from app.services.websocket_manager import WebSocketManager

    monitor._pending_auth_count = 0
    addresses = ",".join([VALID_ADDRESS] * 101)
    ws = FakeAuthWebSocket()
    await monitor.monitor_stream(ws, addresses, 0.0, None, WebSocketManager())
    assert ws.closed[0] == 4001
    assert monitor._pending_auth_count == 0


@pytest.mark.asyncio
async def test_websocket_send_timeout_and_duplicate_id_cleanup():
    from app.schemas import MonitorStreamMessage, MonitorSubscription
    from app.services.websocket_manager import WebSocketManager

    class SlowWebSocket(FakeAuthWebSocket):
        async def send_json(self, _payload):
            await asyncio.sleep(60)

    manager = WebSocketManager()
    manager.SEND_TIMEOUT_SECONDS = 0.01
    slow = SlowWebSocket()
    await manager.connect(slow, "slow", MonitorSubscription(addresses=[VALID_ADDRESS]))
    assert (
        await asyncio.wait_for(
            manager.send_message("slow", MonitorStreamMessage(type="system", data={})),
            timeout=0.2,
        )
        is False
    )
    assert not manager.active_connections

    await manager.connect(
        FakeAuthWebSocket(), "same", MonitorSubscription(addresses=[VALID_ADDRESS])
    )
    replacement_address = "0x" + "2" * 40
    await manager.connect(
        FakeAuthWebSocket(), "same", MonitorSubscription(addresses=[replacement_address])
    )
    assert VALID_ADDRESS not in manager.address_subscriptions
    assert manager.address_subscriptions[replacement_address] == {"same"}
    await manager.close_all()


@pytest.mark.asyncio
async def test_close_all_is_bounded_and_clears_every_connection():
    from app.schemas import MonitorSubscription
    from app.services.websocket_manager import WebSocketManager

    class SlowCloseWebSocket(FakeAuthWebSocket):
        async def close(self, _code=1000, _reason=""):
            await asyncio.sleep(60)

    manager = WebSocketManager()
    manager.CLOSE_TIMEOUT_SECONDS = 0.01
    await manager.connect(
        SlowCloseWebSocket(), "one", MonitorSubscription(addresses=[VALID_ADDRESS])
    )
    await manager.connect(SlowCloseWebSocket(), "two", MonitorSubscription(addresses=[]))
    await asyncio.wait_for(manager.close_all(), timeout=0.2)
    assert not manager.active_connections
    assert not manager.connection_times
    assert not manager.address_subscriptions


@pytest.mark.asyncio
async def test_lifespan_cleans_up_on_body_and_startup_failures(monkeypatch):
    import app.main as main_module

    events = []

    async def initialize():
        events.append("initialized")

    async def shutdown():
        events.append("shutdown")

    monkeypatch.setattr(main_module, "init_container", initialize)
    monkeypatch.setattr(main_module, "shutdown_container", shutdown)
    monkeypatch.setattr(main_module.settings.__class__, "validate_security", lambda _self: None)

    with pytest.raises(RuntimeError, match="body failed"):
        async with main_module.lifespan(main_module.app):
            raise RuntimeError("body failed")
    assert events == ["initialized", "shutdown"]

    def invalid_settings(_self):
        raise ValueError("invalid production settings")

    monkeypatch.setattr(main_module.settings.__class__, "validate_security", invalid_settings)
    with pytest.raises(ValueError, match="invalid production settings"):
        async with main_module.lifespan(main_module.app):
            pass
    # [AUDIT FIX 2026-12-08 P3] 安全校验已前置到 init_db()/init_container() 之前
    # （app/main.py:49），配置不合法的生产实例不再先建表、先连 Redis 再退出。
    # 因此这一段不会再有 "initialized"，但失败路径仍必须走一次 shutdown_container()
    # 做防御性回收（未初始化时它是幂等空操作，di.py:227-232）。
    assert events == ["initialized", "shutdown", "shutdown"]


@pytest.mark.asyncio
async def test_broadcast_releases_clients_concurrently():
    from app.schemas import MonitorStreamMessage, MonitorSubscription
    from app.services.websocket_manager import WebSocketManager

    both_started = asyncio.Event()
    started = 0

    class BarrierWebSocket(FakeAuthWebSocket):
        async def send_json(self, payload):
            nonlocal started
            started += 1
            if started == 2:
                both_started.set()
            await both_started.wait()
            self.sent.append(payload)

    manager = WebSocketManager()
    await manager.connect(BarrierWebSocket(), "one", MonitorSubscription(addresses=[]))
    await manager.connect(BarrierWebSocket(), "two", MonitorSubscription(addresses=[]))
    sent = await asyncio.wait_for(
        manager.broadcast(MonitorStreamMessage(type="system", data={})), timeout=0.2
    )
    assert sent == 2
    await manager.close_all()


@pytest.mark.asyncio
async def test_di_risk_sync_factory_is_not_shadowed_by_dependency():
    from app.core.di import create_container
    from app.core.lock_manager import reset_lock_manager
    from app.core.message_queue import reset_message_queue
    from app.services.risk_sync_service import RiskSyncService

    container = create_container()
    container._cache = object()
    service = container.get_risk_sync_service(object())
    assert isinstance(service, RiskSyncService)
    await reset_lock_manager()
    await reset_message_queue()


@pytest.mark.asyncio
async def test_real_subscriber_loop_consumes_batch_and_stops_cleanly(fake_redis):
    queue = MessageQueue(fake_redis)
    queue.BLOCK_TIMEOUT = 5
    queue.RECLAIM_IDLE_TIME_MS = 0
    handled = 0
    all_handled = asyncio.Event()

    async def handler(_message):
        nonlocal handled
        handled += 1
        if handled == 50:
            all_handled.set()

    await queue.subscribe(handler)
    await queue.start_subscriber()
    for index in range(50):
        await queue.publish_risk_update("0xabc", index % 101, "LOW")
    await asyncio.wait_for(all_handled.wait(), timeout=3)
    await queue.stop_subscriber()
    assert handled == 50
    pending = await fake_redis.xpending(queue.STREAM_RISK_UPDATES, queue.CONSUMER_GROUP)
    assert pending["pending"] == 0
    await queue.close()


@pytest.mark.asyncio
async def test_fifty_concurrent_lock_attempts_have_exactly_one_winner(fake_redis):
    manager = DistributedLockManager(fake_redis)
    results = await asyncio.gather(
        *(manager.acquire_lock("contended", ttl=2, blocking=False) for _ in range(50))
    )
    tokens = [token for token in results if token]
    assert len(tokens) == 1
    assert await manager.release_lock("contended", tokens[0]) is True
    await manager.close()


@pytest.mark.asyncio
async def test_websocket_event_type_filtering():
    from app.schemas import MonitorStreamMessage, MonitorSubscription
    from app.services.websocket_manager import WebSocketManager

    manager = WebSocketManager()
    ws = FakeAuthWebSocket()
    await manager.connect(
        ws,
        "filtered",
        MonitorSubscription(addresses=[VALID_ADDRESS], event_types=["risk_alert"]),
    )
    transaction = MonitorStreamMessage(type="transaction", data={"risk_score": 100})
    risk_alert = MonitorStreamMessage(type="risk_alert", data={"risk_score": 100})
    assert await manager.broadcast_to_address(VALID_ADDRESS, transaction) == 0
    assert await manager.broadcast_to_address(VALID_ADDRESS, risk_alert) == 1
    await manager.close_all()


@pytest.mark.asyncio
async def test_subscribe_and_partial_update_preserve_protocol_state(monkeypatch):
    from app.controllers import monitor
    from app.core import security
    from app.services.websocket_manager import WebSocketManager

    async def valid_key(_key, _db):
        return True

    class EmptyRepository:
        async def get_by_address(self, _address):
            return None

    class Container:
        def get_address_repository(self, _db):
            return EmptyRepository()

    monkeypatch.setattr(security, "verify_api_key", valid_key)
    monkeypatch.setattr(monitor, "get_container", lambda: Container())
    ws = FakeAuthWebSocket(
        [
            json.dumps({"type": "auth", "api_key": "secret"}),
            json.dumps({"type": "subscribe", "data": {"eventTypes": ["risk_alert"]}}),
            json.dumps({"type": "update_subscription", "event_types": ["transaction"]}),
        ]
    )
    manager = WebSocketManager()
    await monitor.monitor_stream(ws, VALID_ADDRESS, 0.0, None, manager)

    updates = [
        item["data"]
        for item in ws.sent
        if item["type"] == "system" and item["data"].get("event") == "subscription_updated"
    ]
    assert updates[0]["event_types"] == ["risk_alert"]
    assert updates[1]["event_types"] == ["transaction"]
    assert updates[1]["addresses"] == [VALID_ADDRESS]
    assert monitor._pending_auth_count == 0
