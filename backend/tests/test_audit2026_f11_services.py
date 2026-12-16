"""2026-12-10 审查单元 11（后端服务层与仓储层）收口修复的回归测试。

覆盖本轮 F1-F4 与两条新发现（N49 / N50）：

* **F1 / #4** Blockscout 响应体有界读取：`Content-Length` 预检 + 逐块累计，
  超限抛 `_ResponseTooLarge`（status 413，不重试）。
* **N49** 成功只在 JSON 解析成功之后记录 —— `200 + 非法 JSON` 必须让熔断计数
  单调递增并最终打开断路器，而不是先被 `_record_success()` 清零。
* **F2 / #8** 握手帧与初始快照帧绕过 30 条/分钟限速；不绕过时限速仍然生效。
* **N50** `update_subscription`（disconnect + connect 同一 client_id）不再重置
  速率窗口；真正的 disconnect 仍然重置。
* **F3 / #5 残余** 活跃规则超过 `MAX_ACTIVE_RULES` 时必须告警，恰好等于上限时
  不告警。
* **F4 / #13** `risk_engine.py` 的 sqlalchemy 导入已上提到模块顶部，模块底部
  不再有 import；公开名称仍可导入。

环境：Python 3.12.14 / SQLAlchemy 2.0.27 / httpx 0.27.0（`backend/.venv`）。

运行方式（必须使用独立数据库，见 `.verify/scratch/run-backend-pytest.py`）::

    Set-Location <root>\\backend
    & "<root>\\backend\\.venv\\Scripts\\python.exe" -m pytest -q tests/test_audit2026_f11_services.py
"""

from __future__ import annotations

import ast
import inspect
from pathlib import Path
from typing import TYPE_CHECKING
from unittest.mock import MagicMock

import httpx
import pytest
import sqlalchemy
from sqlalchemy.ext.asyncio import AsyncSession

import app.repositories.rule_repository as rule_repo_module
import app.services.blockscout_service as bss_module
from app.core.exceptions import BlockscoutAPIException
from app.repositories.rule_repository import RuleRepository
from app.schemas import MonitorStreamMessage, MonitorSubscription
from app.services.blockscout_service import BlockscoutService, _ResponseTooLarge
from app.services.websocket_manager import WebSocketManager
from tests.http_support import FakeWebSocket

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable

    from sqlalchemy import Select

    from app.models import RiskRule

BACKEND_ROOT = Path(__file__).resolve().parents[1]
LIMIT = BlockscoutService.MAX_RESPONSE_BYTES
ALLOWED_BASE_URL = "https://eth.blockscout.com"


async def _agen(total: int, chunk: int = 65536) -> AsyncIterator[bytes]:
    """流式响应体生成器：不带 Content-Length，强制走逐块累计路径。"""
    remaining = total
    while remaining > 0:
        size = min(chunk, remaining)
        yield b"x" * size
        remaining -= size


def _make_service(handler: Callable[[httpx.Request], httpx.Response], monkeypatch: pytest.MonkeyPatch) -> BlockscoutService:
    """构造一个把 HTTP 换成 MockTransport 的 BlockscoutService。"""
    monkeypatch.setattr(bss_module.settings, "BLOCKSCOUT_BASE_URL", ALLOWED_BASE_URL)
    service = BlockscoutService()
    # 预置 _client，_request 就不会再调用 connect() 覆盖它。
    service._client = httpx.AsyncClient(
        transport=httpx.MockTransport(handler),
        timeout=httpx.Timeout(5.0),
        follow_redirects=False,
    )
    return service


# ==================== F1：响应体有界读取 ====================


def test_max_response_bytes_is_eight_mib() -> None:
    assert LIMIT == 8 * 1024 * 1024


def test_response_too_large_is_a_blockscout_exception() -> None:
    assert issubclass(_ResponseTooLarge, BlockscoutAPIException)
    assert _ResponseTooLarge(LIMIT).status_code == 413


def test_oversized_response_is_not_retryable() -> None:
    """413 不在 _should_retry_blockscout 的重试集合内（5xx / 429 / 无状态码）。"""
    assert BlockscoutService._should_retry_blockscout(_ResponseTooLarge(LIMIT)) is False
    assert (
        BlockscoutService._should_retry_blockscout(
            BlockscoutAPIException("x", status_code=500)
        )
        is True
    )
    assert (
        BlockscoutService._should_retry_blockscout(
            BlockscoutAPIException("x", status_code=429)
        )
        is True
    )
    assert (
        BlockscoutService._should_retry_blockscout(
            BlockscoutAPIException("x", status_code=404)
        )
        is False
    )


async def test_read_bounded_rejects_declared_content_length_over_limit() -> None:
    response = httpx.Response(200, content=b"")
    response.headers["content-length"] = str(LIMIT + 1)
    with pytest.raises(_ResponseTooLarge):
        await BlockscoutService._read_bounded(response, LIMIT)


async def test_read_bounded_accepts_body_at_exact_limit() -> None:
    """边界是闭区间：恰好 LIMIT 字节必须放行。"""
    response = httpx.Response(200, content=b"x" * LIMIT)
    body = await BlockscoutService._read_bounded(response, LIMIT)
    assert isinstance(body, bytearray)
    assert len(body) == LIMIT


async def test_read_bounded_rejects_streamed_body_over_limit() -> None:
    """无 Content-Length（chunked）时必须靠逐块累计兜底。"""
    response = httpx.Response(200, content=_agen(LIMIT + 1))
    with pytest.raises(_ResponseTooLarge):
        await BlockscoutService._read_bounded(response, LIMIT)


async def test_read_bounded_ignores_non_integer_content_length() -> None:
    response = httpx.Response(200, content=b"ok")
    response.headers["content-length"] = "not-a-number"
    body = await BlockscoutService._read_bounded(response, LIMIT)
    assert bytes(body) == b"ok"


async def test_request_raises_and_counts_failure_on_oversized_body(monkeypatch: pytest.MonkeyPatch) -> None:
    service = _make_service(
        lambda _request: httpx.Response(200, content=_agen(LIMIT + 1)), monkeypatch
    )
    try:
        with pytest.raises(_ResponseTooLarge) as exc_info:
            await service._request("GET", "/big")
        assert exc_info.value.status_code == 413
        assert service._failure_count == 1
    finally:
        await service.close()


async def test_request_rejects_body_over_eight_mib_absolute(monkeypatch: pytest.MonkeyPatch) -> None:
    """用**绝对**字节数（不引用 MAX_RESPONSE_BYTES）钉住 8 MiB 上限本身。

    其余超限用例的 body 尺寸取自 `MAX_RESPONSE_BYTES`，若有人把常量调大到
    1 GiB，那些用例会照常通过 —— 只有绝对尺寸用例能抓住这种回归。
    """
    service = _make_service(
        lambda _request: httpx.Response(200, content=b"x" * (12 * 1024 * 1024)),
        monkeypatch,
    )
    try:
        with pytest.raises(_ResponseTooLarge):
            await service._request("GET", "/big")
    finally:
        await service.close()


async def test_request_accepts_body_under_eight_mib_absolute(monkeypatch: pytest.MonkeyPatch) -> None:
    """4 MiB 的合法 JSON body 必须被接受（绝对尺寸，另一方向）。"""
    payload = b'{"a":"' + b"x" * (4 * 1024 * 1024) + b'"}'
    service = _make_service(lambda _request: httpx.Response(200, content=payload), monkeypatch)
    try:
        data = await service._request("GET", "/ok")
        assert len(data["a"]) == 4 * 1024 * 1024
    finally:
        await service.close()


async def test_request_ssrf_still_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    service = _make_service(lambda _request: httpx.Response(200, json={}), monkeypatch)
    try:
        with pytest.raises(BlockscoutAPIException):
            await service._request("GET", "http://evil.com/api")
    finally:
        await service.close()

# ==================== N49：成功只在解析之后记录 ====================


async def test_success_not_recorded_before_json_parse(monkeypatch: pytest.MonkeyPatch) -> None:
    """200 + 非法 JSON 必须让熔断计数单调递增并最终打开断路器。

    修复前 `_record_success()` 在 `response.json()` 之前调用：计数先被清零再 +1，
    永远在 0/1 之间摆动 —— 连续 5 次「200 + 坏 body」也开不了断路器。
    """
    service = _make_service(
        lambda _request: httpx.Response(200, content=b"not-json-at-all"), monkeypatch
    )
    try:
        service._failure_count = 4  # 距阈值 5 只差 1
        with pytest.raises(BlockscoutAPIException) as exc_info:
            await service._request("GET", "/badjson")
        assert exc_info.value.status_code == 502
        assert service._failure_count == 5, "熔断计数必须递增，而不是被清零后回到 1"
        assert service._circuit_open is True, "连续 5 次失败必须打开断路器"
    finally:
        await service.close()


async def test_success_resets_failure_count(monkeypatch: pytest.MonkeyPatch) -> None:
    service = _make_service(
        lambda _request: httpx.Response(200, json={"ok": True}), monkeypatch
    )
    try:
        service._failure_count = 3
        data = await service._request("GET", "/ok")
        assert data == {"ok": True}
        assert service._failure_count == 0
    finally:
        await service.close()


async def test_4xx_does_not_count_as_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    """确定性 4xx 不计入熔断（#2 的既有修复必须保持）。"""
    service = _make_service(
        lambda _request: httpx.Response(404, json={"message": "Not Found"}), monkeypatch
    )
    try:
        with pytest.raises(BlockscoutAPIException) as exc_info:
            await service._request("GET", "/missing")
        assert exc_info.value.status_code == 404
        assert service._failure_count == 0
    finally:
        await service.close()


async def test_5xx_counts_as_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    service = _make_service(
        lambda _request: httpx.Response(500, json={"message": "boom"}), monkeypatch
    )
    try:
        with pytest.raises(BlockscoutAPIException) as exc_info:
            await service._request("GET", "/servererror")
        assert exc_info.value.status_code == 500
        assert service._failure_count == 1
    finally:
        await service.close()


async def test_error_body_snippet_survives_stream_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    """stream 模式下不得访问未读响应的 .text（会抛 ResponseNotRead）。"""
    service = _make_service(
        lambda _request: httpx.Response(404, json={"message": "Not Found"}), monkeypatch
    )
    try:
        with pytest.raises(BlockscoutAPIException) as exc_info:
            await service._request("GET", "/missing")
        assert "Not Found" in str(exc_info.value)
    finally:
        await service.close()


# ==================== F2 / N50：WebSocket 限速 ====================


def _snapshot(address: str) -> MonitorStreamMessage:
    return MonitorStreamMessage(
        type="risk_alert",
        data={"event": "initial_risk", "address": address, "risk_score": 42},
    )


def _hundred_addresses() -> list[str]:
    return [f"0x{i:040x}" for i in range(100)]


def test_new_rate_limit_flags_are_keyword_only() -> None:
    """必须 keyword-only：既有调用方用位置参数传 client_id / message。"""
    send = inspect.signature(WebSocketManager.send_message).parameters
    assert send["bypass_rate_limit"].kind is inspect.Parameter.KEYWORD_ONLY
    assert send["bypass_rate_limit"].default is False
    disconnect = inspect.signature(WebSocketManager.disconnect).parameters
    assert disconnect["keep_rate_limit"].kind is inspect.Parameter.KEYWORD_ONLY
    assert disconnect["keep_rate_limit"].default is False


async def test_initial_snapshot_bypasses_rate_limit() -> None:
    """1 条 connected + 100 条 initial_risk 必须全部送达（#8 的原始缺陷）。"""
    manager = WebSocketManager()
    websocket = FakeWebSocket()
    addresses = _hundred_addresses()
    await manager.connect(
        websocket, "c1", MonitorSubscription(addresses=addresses, min_risk_score=0.0)
    )
    assert (
        await manager.send_message(
            "c1",
            MonitorStreamMessage(type="system", data={"event": "connected"}),
            bypass_rate_limit=True,
        )
        is True
    )
    delivered = 0
    for address in addresses:
        if await manager.send_message("c1", _snapshot(address), bypass_rate_limit=True):
            delivered += 1
    assert delivered == 100
    assert len(websocket.sent) == 101
    assert manager._client_message_counts["c1"] == []


async def test_rate_limit_still_applies_without_bypass() -> None:
    manager = WebSocketManager()
    websocket = FakeWebSocket()
    addresses = _hundred_addresses()
    await manager.connect(
        websocket, "c2", MonitorSubscription(addresses=addresses, min_risk_score=0.0)
    )
    delivered = 0
    for address in addresses:
        if await manager.send_message("c2", _snapshot(address)):
            delivered += 1
    assert delivered == WebSocketManager.MAX_MESSAGES_PER_MINUTE


async def test_update_subscription_preserves_rate_window() -> None:
    """N50：disconnect + connect 同一 client_id 不得重置速率窗口。"""
    manager = WebSocketManager()
    websocket = FakeWebSocket()
    subscription = MonitorSubscription(addresses=["0x1"], min_risk_score=0.0)
    await manager.connect(websocket, "c3", subscription)
    for _ in range(WebSocketManager.MAX_MESSAGES_PER_MINUTE):
        await manager.send_message("c3", _snapshot("0x1"))
    manager.disconnect("c3", keep_rate_limit=True)
    await manager.connect(websocket, "c3", subscription)
    assert (
        len(manager._client_message_counts["c3"])
        == WebSocketManager.MAX_MESSAGES_PER_MINUTE
    )
    assert await manager.send_message("c3", _snapshot("0x1")) is False


async def test_real_disconnect_clears_rate_window() -> None:
    manager = WebSocketManager()
    websocket = FakeWebSocket()
    subscription = MonitorSubscription(addresses=["0x1"], min_risk_score=0.0)
    await manager.connect(websocket, "c4", subscription)
    for _ in range(WebSocketManager.MAX_MESSAGES_PER_MINUTE):
        await manager.send_message("c4", _snapshot("0x1"))
    manager.disconnect("c4")
    await manager.connect(websocket, "c4", subscription)
    assert manager._client_message_counts["c4"] == []
    assert await manager.send_message("c4", _snapshot("0x1")) is True

# ==================== F3：规则截断告警 ====================


class _StubScalars:
    def __init__(self, rows: list[str]) -> None:
        self._rows = rows

    def all(self) -> list[str]:
        return list(self._rows)


class _StubResult:
    def __init__(self, rows: list[str]) -> None:
        self._rows = rows

    def scalars(self) -> _StubScalars:
        return _StubScalars(self._rows)


def _statement_limit(statement: Select[tuple[RiskRule]]) -> int | None:
    """用**公开 API** 读取语句的 LIMIT 绑定值。

    不依赖 `statement._limit_clause`（SQLAlchemy 私有属性，版本升级可能改名）。
    `Select.compile().params` 是公开接口，返回绑定参数字典。
    """
    try:
        params = statement.compile().params
    except Exception:
        return None
    ints = [v for v in params.values() if isinstance(v, int) and not isinstance(v, bool)]
    return ints[-1] if ints else None


class _StubSession:
    """按语句的 LIMIT 截断行数，模拟数据库侧的行为。"""

    def __init__(self, row_count: int) -> None:
        self.row_count = row_count
        self.statements: list[Select[tuple[RiskRule]]] = []

    async def execute(self, statement: Select[tuple[RiskRule]]) -> _StubResult:
        self.statements.append(statement)
        limit = _statement_limit(statement)
        rows = [f"rule_{i}" for i in range(self.row_count)]
        return _StubResult(rows[:limit] if limit is not None else rows)


def _capture_logger(monkeypatch: pytest.MonkeyPatch, sink: list[tuple[str, dict[str, object]]]) -> None:
    class _Logger:
        def warning(self, event: str, **kwargs: object) -> None:
            sink.append((event, kwargs))

        def info(self, event: str, **kwargs: object) -> None:
            pass

        def debug(self, event: str, **kwargs: object) -> None:
            pass

        def error(self, event: str, **kwargs: object) -> None:
            pass

    monkeypatch.setattr(rule_repo_module, "logger", _Logger())


@pytest.mark.parametrize("row_count", [0, 1, 49, 50])
async def test_get_active_rules_no_warning_at_or_below_limit(row_count: int, monkeypatch: pytest.MonkeyPatch) -> None:
    """恰好等于上限不算截断 —— 只看 `>=` 会天天误报。"""
    sink: list[tuple[str, dict[str, object]]] = []
    _capture_logger(monkeypatch, sink)
    session = _StubSession(row_count)
    rules = await RuleRepository(MagicMock(spec_set=AsyncSession, execute=session.execute)).get_active_rules()
    assert len(rules) == min(row_count, RuleRepository.MAX_ACTIVE_RULES)
    assert sink == []
    # 多取 1 条用于判定是否真的发生截断
    assert _statement_limit(session.statements[0]) == RuleRepository.MAX_ACTIVE_RULES + 1


@pytest.mark.parametrize("row_count", [51, 120])
async def test_get_active_rules_warns_on_truncation(row_count: int, monkeypatch: pytest.MonkeyPatch) -> None:
    sink: list[tuple[str, dict[str, object]]] = []
    _capture_logger(monkeypatch, sink)
    session = _StubSession(row_count)
    rules = await RuleRepository(MagicMock(spec_set=AsyncSession, execute=session.execute)).get_active_rules()
    assert len(rules) == RuleRepository.MAX_ACTIVE_RULES
    assert [event for event, _ in sink] == ["active_rules_truncated"]
    assert sink[0][1]["limit"] == RuleRepository.MAX_ACTIVE_RULES


# ==================== F4：legacy risk_engine 导入上提 ====================


def _legacy_source() -> str:
    return (BACKEND_ROOT / "app" / "services" / "risk_engine.py").read_text(encoding="utf-8")


def test_legacy_risk_engine_has_no_bottom_imports() -> None:
    tree = ast.parse(_legacy_source())
    seen_code = False
    offenders = []
    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if seen_code:
                offenders.append(node.lineno)
        elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            continue  # 模块 docstring
        else:
            seen_code = True
    assert offenders == [], f"模块底部仍有 import: {offenders}"


def test_legacy_risk_engine_still_exports_public_names() -> None:
    from app.services import risk_engine as legacy

    assert hasattr(legacy, "RiskEngine")
    assert hasattr(legacy, "AlertService")
    assert vars(legacy)["sa_cast"] is sqlalchemy.cast
    assert vars(legacy)["Numeric"] is sqlalchemy.Numeric


def test_legacy_risk_engine_has_deprecation_banner() -> None:
    source = _legacy_source()
    assert ".. deprecated::" in source
    assert "risk_engine_service" in source


# ==================== monitor.py 接线 ====================


def _monitor_tree() -> ast.Module:
    return ast.parse(
        (BACKEND_ROOT / "app" / "controllers" / "monitor.py").read_text(encoding="utf-8")
    )


def _count_true_keyword(tree: ast.AST, func_name: str, keyword: str) -> int:
    total = 0
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if getattr(node.func, "attr", None) != func_name:
            continue
        for kw in node.keywords:
            if (
                kw.arg == keyword
                and isinstance(kw.value, ast.Constant)
                and kw.value.value is True
            ):
                total += 1
    return total


def test_monitor_bypasses_rate_limit_on_handshake_and_snapshot() -> None:
    assert _count_true_keyword(_monitor_tree(), "send_message", "bypass_rate_limit") == 2


def test_monitor_update_subscription_keeps_rate_limit() -> None:
    assert _count_true_keyword(_monitor_tree(), "disconnect", "keep_rate_limit") == 1
