"""Read-only Sepolia RiskRegistry fallback for official sanctions queries.

[AUDIT FIX 2026-12-08 P1] 链读原本跑在风险请求路径内，且每次请求都新建一个
httpx 客户端：批量查 100 个地址最多串行发出 100 次外部 RPC，RPC 慢/死时占用
worker 约 100×10s ≈ 17 分钟；全部 RPC 失败时抛 RuntimeError 且策略未捕获 →
风险接口整体 500（可用性被第三方公共 RPC 绑定）。

本版改动：
  * 共享 httpx.AsyncClient（连接复用，不再每次新建）；
  * 全局信号量限制并发 RPC 数；
  * 请求级 deadline（单次链读的总时间预算）；
  * 熔断器（连续失败达阈值后快速失败，不再反复拖垮 worker）；
  * 链读失败抛 ChainRegistryUnavailableError（RuntimeError 子类），
    由策略层降级为 unknown 并回退数据库标签，绝不让整站风险接口 500。
"""

import asyncio
import logging
import re
import time
from contextlib import suppress
from datetime import UTC, datetime
from urllib.parse import urlsplit

import httpx

from app.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()


class ChainRegistryUnavailableError(RuntimeError):
    """链上事实不可得（RPC 全部失败 / 熔断开路 / 超过 deadline）。"""


def _redact_url(value: str) -> str:
    """Log only scheme/host/port, never credentials, paths, or query strings."""
    try:
        parsed = urlsplit(value)
        host = parsed.hostname or "unknown"
        port = f":{parsed.port}" if parsed.port else ""
        return f"{parsed.scheme}://{host}{port}"
    except Exception:
        return "[invalid-url]"


def _safe_error(error: Exception) -> str:
    return re.sub(r"https?://\S+", "[redacted-url]", str(error))[:300]


class ChainRegistryService:
    _IS_SANCTIONED_SELECTOR = "0xdf592f7d"  # isSanctioned(address)

    #: 熔断阈值：连续失败次数达该值后开路
    CIRCUIT_FAILURE_THRESHOLD = 5
    #: 熔断冷却时间（秒），冷却结束后放行一次半开探针
    CIRCUIT_COOLDOWN_SECONDS = 60.0
    #: 全局并发 RPC 上限（共享信号量）
    MAX_CONCURRENT_RPC = 5

    def __init__(self) -> None:
        self._cache: dict[tuple[str, str, str, str | None], tuple[float, bool, datetime]] = {}
        self._cache_ttl = 60
        self._client: httpx.AsyncClient | None = None
        self._client_loop: asyncio.AbstractEventLoop | None = None
        self._semaphore: asyncio.Semaphore | None = None
        self._failure_count = 0
        self._circuit_opened_at: float | None = None
        self._half_open_probe_active = False

    def _rpc_urls(self) -> list[str]:
        configured = settings.SEPOLIA_RPC_URLS or settings.SEPOLIA_RPC_URL
        return [value.strip() for value in configured.split(",") if value.strip()]

    # ==================== 共享客户端 / 并发控制 ====================

    async def _get_client(self) -> httpx.AsyncClient:
        """返回共享 httpx 客户端；跨事件循环时重建（连接池不可跨 loop 复用）。"""
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # pragma: no cover - 防御性
            loop = None

        if self._client is not None and self._client_loop is not loop:
            stale = self._client
            self._client = None
            aclose = getattr(stale, "aclose", None)
            if aclose is not None:
                with suppress(Exception):  # best effort cleanup
                    await aclose()

        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(settings.CHAIN_READ_TIMEOUT)
            )
            self._client_loop = loop
        if self._semaphore is None:
            self._semaphore = asyncio.Semaphore(self.MAX_CONCURRENT_RPC)
        return self._client

    async def close(self) -> None:
        """关闭共享客户端（应用停机时调用）。"""
        client = self._client
        self._client = None
        self._semaphore = None
        if client is not None:
            aclose = getattr(client, "aclose", None)
            if aclose is not None:
                with suppress(Exception):  # best effort cleanup
                    await aclose()

    # ==================== 熔断器 ====================

    def _circuit_state(self) -> str:
        if self._circuit_opened_at is None:
            return "closed"
        if (time.monotonic() - self._circuit_opened_at) >= self.CIRCUIT_COOLDOWN_SECONDS:
            return "half_open"
        return "open"

    def _allow_request(self) -> None:
        """熔断检查：开路时快速失败；冷却结束后放行一次半开探针。"""
        if self._circuit_opened_at is None:
            return
        if (time.monotonic() - self._circuit_opened_at) < self.CIRCUIT_COOLDOWN_SECONDS:
            raise ChainRegistryUnavailableError(
                "Sepolia RPC circuit breaker is open (cooldown active)"
            )
        if self._half_open_probe_active:
            raise ChainRegistryUnavailableError(
                "Sepolia RPC circuit breaker half-open probe already in flight"
            )
        self._half_open_probe_active = True

    def _record_success(self) -> None:
        self._failure_count = 0
        self._circuit_opened_at = None
        self._half_open_probe_active = False

    def _record_failure(self) -> None:
        self._failure_count += 1
        self._half_open_probe_active = False
        if self._failure_count >= self.CIRCUIT_FAILURE_THRESHOLD:
            self._circuit_opened_at = time.monotonic()
            logger.warning(
                "chain_registry_circuit_opened failure_count=%s threshold=%s",
                self._failure_count,
                self.CIRCUIT_FAILURE_THRESHOLD,
            )

    # ==================== 链读 ====================

    async def _rpc_call(
        self, rpc_url: str, payload: dict[str, object], timeout: float, *, retry_history: bool,
    ) -> bool:
        """执行一次 eth_call（受共享信号量与 deadline 约束）。"""
        client = await self._get_client()
        semaphore = self._semaphore
        if semaphore is None:
            raise RuntimeError("RPC client has been closed")

        async def read() -> dict[str, object]:
            async with semaphore:
                response = await client.post(rpc_url, json=payload)
            response.raise_for_status()
            data = response.json()
            if not isinstance(data, dict):
                raise RuntimeError("Invalid eth_call response")
            return data

        # A provider pool can briefly route a pinned read to a node without
        # history. One repeat must use the same canonical hash and deadline.
        async with asyncio.timeout(timeout):
            body = await read()
            error = body.get("error")
            if (
                retry_history and isinstance(error, dict) and error.get("code") == -32000
                and str(error.get("message", "")).startswith("state not available: historical state")
            ):
                await asyncio.sleep(0.05)
                body = await read()

        if "error" in body:
            raise RuntimeError(str(body["error"]))
        result = body.get("result")
        if not isinstance(result, str) or not re.fullmatch(r"0x0{0,63}[01]", result):
            raise RuntimeError("Invalid eth_call result")
        return bool(int(result, 16))

    async def is_sanctioned(
        self, address: str, chain: str, *, block_hash: str | None = None,
    ) -> bool | None:
        value, _ = await self.observe(address, chain, block_hash=block_hash)
        return value

    async def observe(
        self, address: str, chain: str, *, block_hash: str | None = None, refresh: bool = False,
    ) -> tuple[bool | None, datetime | None]:
        """读取 Sepolia RiskRegistry 的 isSanctioned(address)。

        返回 True/False 表示链上事实可得；返回 None 表示链读未启用/不适用。
        链读不可得（RPC 全部失败、熔断开路、超出 deadline）时抛
        ChainRegistryUnavailableError——调用方必须降级处理，不得让风险接口 500。
        """
        if chain.lower() != "sepolia" or not settings.CHAIN_READ_FALLBACK_ENABLED:
            return None, None
        if not re.fullmatch(r"0x[a-fA-F0-9]{40}", address):
            raise ValueError("Invalid EVM address")

        if block_hash is not None and not re.fullmatch(r"0x[a-fA-F0-9]{64}", block_hash):
            raise ValueError("Invalid block hash")
        key = (chain.lower(), settings.RISK_REGISTRY_ADDRESS.lower(), address.lower(), block_hash)
        cached = self._cache.get(key)
        if not refresh and cached and time.monotonic() - cached[0] < self._cache_ttl:
            return cached[1], cached[2]

        calldata = self._IS_SANCTIONED_SELECTOR + address.lower()[2:].rjust(64, "0")
        block = {"blockHash": block_hash, "requireCanonical": True} if block_hash else "latest"
        payload = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "eth_call",
            "params": [{"to": settings.RISK_REGISTRY_ADDRESS, "data": calldata}, block],
        }

        # 请求级 deadline：单次链读的总时间预算（跨所有 RPC 端点共享）
        deadline = time.monotonic() + min(6.0, max(1.0, float(settings.CHAIN_READ_TIMEOUT)))

        try:
            self._allow_request()
        except ChainRegistryUnavailableError as exc:
            raise ChainRegistryUnavailableError(
                "All Sepolia RPC endpoints failed: " + _safe_error(exc)
            ) from exc

        errors: list[str] = []
        try:
            urls = self._rpc_urls()
            retry_history = block_hash is not None and len(urls) == 1 and not self._half_open_probe_active
            for rpc_url in urls:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    errors.append("request deadline exceeded")
                    break
                try:
                    value = await self._rpc_call(
                        rpc_url, payload, remaining, retry_history=retry_history,
                    )
                except Exception as exc:
                    errors.append(_safe_error(exc))
                    self._record_failure()
                    logger.warning(
                        "chain_registry_rpc_failed rpc=%s error=%s",
                        _redact_url(rpc_url),
                        _safe_error(exc),
                    )
                    continue
                self._record_success()
                if len(self._cache) >= 10000:
                    self._cache.clear()
                observed_at = datetime.now(UTC)
                self._cache[key] = (time.monotonic(), value, observed_at)
                return value, observed_at
        finally:
            # 无论成功/失败，半开探针标记都必须复位，否则熔断器会永久锁死。
            self._half_open_probe_active = False

        raise ChainRegistryUnavailableError(
            "All Sepolia RPC endpoints failed: " + " | ".join(errors)
        )


chain_registry_service = ChainRegistryService()
