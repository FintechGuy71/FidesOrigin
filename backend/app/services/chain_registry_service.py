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
import hashlib
import json
import logging
import re
import time
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from urllib.parse import urlsplit

import httpx

from app.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

_PUBLIC_NODE = "https://ethereum-sepolia-rpc.publicnode.com"
_ARCHIVE = "https://sepolia.gateway.tenderly.co"
_REGISTRY = "0x953f985f38f94d6159c0600d1f15D543895cE896"
_MAX_MEMBERS = 4096
_MAX_CACHE_ENTRIES = 10_000
_MAX_CONFLICT_BLOCKS = 4
_MAX_CONFLICT_ADDRESSES = 4096


class ChainRegistryUnavailableError(RuntimeError):
    """链上事实不可得（RPC 全部失败 / 熔断开路 / 超过 deadline）。"""


class ChainRegistryConflictError(ChainRegistryUnavailableError):
    """A direct observation at the same block contradicts the release."""


class _PrunedStateError(RuntimeError):
    """Only the exact historical-state error can initiate a public set read."""


@dataclass
class _RequestVerification:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    observed_at: datetime | None = None
    seen: set[str] = field(default_factory=set)


@dataclass
class _BlockConflicts:
    expires_at: datetime
    # None means the block exceeded its address budget and cannot clear anyone.
    fingerprints: set[bytes] | None = field(default_factory=set)


@dataclass(frozen=True)
class ConfirmedRegistry:
    """Expected membership of a complete, verified active daily release."""

    block_hash: str
    members: frozenset[str]
    evidence_at: datetime
    expires_at: datetime
    verification: _RequestVerification = field(
        default_factory=_RequestVerification, init=False, compare=False, repr=False
    )
    refreshed: _RequestVerification = field(
        default_factory=_RequestVerification, init=False, compare=False, repr=False
    )

    def current(self) -> bool:
        return self.evidence_at <= datetime.now(UTC) < self.expires_at


def _unique_fields(items: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(items)
    if len(fields) != len(items):
        raise ValueError("Duplicate RPC field")
    return fields


def _registry_members(value: str, count: int) -> frozenset[str]:
    # ABI address[] has one offset, one length, and exactly count padded words.
    if (
        not 0 < count <= _MAX_MEMBERS
        or len(value) != 130 + count * 64
        or not value.startswith(f"0x{32:064x}{count:064x}")
        or not re.fullmatch(r"(?:0{24}[a-fA-F0-9]{40})+", value[130:])
    ):
        raise ValueError("Invalid registry array")
    members = frozenset("0x" + value[i + 24 : i + 64].lower() for i in range(130, len(value), 64))
    if len(members) != count or "0x" + "0" * 40 in members:
        raise ValueError("Invalid registry member")
    return members


async def _public_result(
    client: httpx.AsyncClient, request_id: int, method: str, params: list[object], limit: int
) -> str:
    # Construct a new request. Never inherit query data, auth, or cookies from either RPC.
    request = httpx.Request(
        "POST",
        _ARCHIVE,
        headers={"Accept-Encoding": "identity"},
        json={"jsonrpc": "2.0", "id": request_id, "method": method, "params": params},
    )
    response = await client.send(request, stream=True, auth=None, follow_redirects=False)
    try:
        if (
            response.status_code != 200
            or response.headers.get("content-encoding", "identity") != "identity"
        ):
            raise ValueError("Invalid public RPC response")
        data = bytearray()
        async for chunk in response.aiter_bytes():
            if len(data) + len(chunk) > limit:
                raise ValueError("Oversized public RPC response")
            data.extend(chunk)
    finally:
        await response.aclose()
    body = json.loads(data.decode("utf-8"), object_pairs_hook=_unique_fields)
    if (
        not isinstance(body, dict)
        or set(body) != {"jsonrpc", "id", "result"}
        or body["jsonrpc"] != "2.0"
        or type(body["id"]) is not int
        or body["id"] != request_id
        or not isinstance(body["result"], str)
    ):
        raise ValueError("Invalid public RPC envelope")
    return body["result"]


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
    text = re.sub(r"https?://\S+", "[redacted-url]", str(error), flags=re.IGNORECASE)
    return re.sub(r"0x[0-9a-f]{40,}", "[redacted-hex]", text, flags=re.IGNORECASE)[:300]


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
        self._conflicts: dict[str, _BlockConflicts] = {}
        self._overflow_until: datetime | None = None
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
            self._client = httpx.AsyncClient(timeout=httpx.Timeout(settings.CHAIN_READ_TIMEOUT))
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
        self,
        rpc_url: str,
        payload: dict[str, object],
        timeout: float,
        *,
        strict: bool,
    ) -> bool:
        """执行一次 eth_call（受共享信号量与 deadline 约束）。"""
        client = await self._get_client()
        semaphore = self._semaphore
        if semaphore is None:
            raise RuntimeError("RPC client has been closed")
        async with asyncio.timeout(timeout), semaphore:
            response = await client.post(rpc_url, json=payload)
        response.raise_for_status()
        body = response.json(object_pairs_hook=_unique_fields) if strict else response.json()
        if strict and (
            response.status_code != 200
            or not isinstance(body, dict)
            or body.get("jsonrpc") != "2.0"
            or type(body.get("id")) is not int
            or body["id"] != 1
            or set(body) not in ({"jsonrpc", "id", "error"}, {"jsonrpc", "id", "result"})
        ):
            raise ValueError("Invalid pinned registry envelope")
        if "error" in body:
            error = body["error"]
            if (
                strict
                and isinstance(error, dict)
                and set(error) == {"code", "message"}
                and type(error["code"]) is int
                and error["code"] == -32000
                and isinstance(error["message"], str)
                and re.fullmatch(
                    r"state not available: historical state 0x[0-9a-fA-F]{64}", error["message"]
                )
            ):
                raise _PrunedStateError("Historical state unavailable")
            raise RuntimeError("Registry RPC error")
        result = body.get("result")
        pattern = r"0x0{63}[01]" if strict else r"0x0{0,63}[01]"
        if not isinstance(result, str) or not re.fullmatch(pattern, result):
            raise RuntimeError("Invalid eth_call result")
        return bool(int(result, 16))

    async def _verify_set(self, confirmed: ConfirmedRegistry, deadline: float) -> datetime:
        remaining = deadline - time.monotonic()
        semaphore = self._semaphore
        if remaining <= 0 or semaphore is None or not 0 < len(confirmed.members) <= _MAX_MEMBERS:
            raise ChainRegistryUnavailableError("Registry verification unavailable")
        async with (
            asyncio.timeout(remaining),
            semaphore,
            httpx.AsyncClient(
                trust_env=False,
                timeout=remaining,
            ) as client,
        ):
            if not confirmed.current() or self._circuit_state() == "open":
                raise ChainRegistryUnavailableError("Registry verification unavailable")
            if await _public_result(client, 1, "eth_chainId", [], 1024) != "0xaa36a7":
                raise ValueError("Unexpected registry chain")
            if not confirmed.current() or self._circuit_state() == "open":
                raise ChainRegistryUnavailableError("Registry verification unavailable")
            params: list[object] = [
                {"to": _REGISTRY, "data": "0x93f8a1dc"},
                {"blockHash": confirmed.block_hash, "requireCanonical": True},
            ]
            count = len(confirmed.members)
            result = await _public_result(client, 2, "eth_call", params, 1024 + count * 64)
            members = _registry_members(result, count)
            if members != confirmed.members:
                raise ValueError("Registry membership mismatch")
        if (
            time.monotonic() >= deadline
            or not confirmed.current()
            or self._circuit_state() == "open"
        ):
            raise ChainRegistryUnavailableError("Registry verification unavailable")
        logger.info("chain_registry_confirmed_set_verified")
        return datetime.now(UTC)

    async def _confirmed_at(
        self,
        confirmed: ConfirmedRegistry,
        deadline: float,
        refresh: bool,
        address: str,
    ) -> datetime:
        # One validated manifest per screening request. Share only success within
        # that request. Cancellation or failure releases the lock for the next reader.
        verification = confirmed.refreshed if refresh else confirmed.verification
        async with asyncio.timeout(deadline - time.monotonic()), verification.lock:
            if (
                time.monotonic() >= deadline
                or not confirmed.current()
                or self._circuit_state() == "open"
            ):
                raise ChainRegistryUnavailableError("Registry verification unavailable")
            if refresh and address in verification.seen:
                verification.observed_at = None
                verification.seen.clear()
            if verification.observed_at is None:
                verification.observed_at = await self._verify_set(confirmed, deadline)
            if refresh:
                verification.seen.add(address)
            return verification.observed_at

    def _guard_pinned(
        self,
        key: tuple[str, str, str, str | None],
        confirmed: ConfirmedRegistry | None,
        value: bool,
    ) -> None:
        # Only a live, validated release defines expected membership. Never
        # pin latest values or use a different contract as a reference.
        if (
            confirmed is None
            or key[1] != _REGISTRY.lower()
            or key[3] is None
            or key[3].lower() != confirmed.block_hash.lower()
        ):
            return
        now = datetime.now(UTC)
        if not confirmed.evidence_at <= now < confirmed.expires_at:
            return
        address, block = key[2], confirmed.block_hash.lower()
        for old in [h for h, entry in self._conflicts.items() if entry.expires_at <= now]:
            del self._conflicts[old]
        entry = self._conflicts.get(block)
        fingerprint = hashlib.sha256(f"{block}:{address}".encode()).digest()
        if value != (address in confirmed.members):
            # Preserve the actual contrary flag for the first decision. A later
            # matching response cannot erase it, even after ordinary cache eviction.
            if entry is None:
                if len(self._conflicts) >= _MAX_CONFLICT_BLOCKS:
                    if self._overflow_until is None or now >= self._overflow_until:
                        logger.warning("chain_registry_conflict_block_limit")
                    self._overflow_until = max(self._overflow_until or now, confirmed.expires_at)
                    return
                entry = self._conflicts[block] = _BlockConflicts(confirmed.expires_at)
            entry.expires_at = max(entry.expires_at, confirmed.expires_at)
            if entry.fingerprints is not None:
                entry.fingerprints.add(fingerprint)
                if len(entry.fingerprints) > _MAX_CONFLICT_ADDRESSES:
                    entry.fingerprints = None
                    logger.warning("chain_registry_conflict_address_limit")
            return
        if (self._overflow_until and now < self._overflow_until) or (
            entry and (entry.fingerprints is None or fingerprint in entry.fingerprints)
        ):
            raise ChainRegistryConflictError("Conflicting direct registry observation")

    def _check_direct(
        self, key: tuple[str, str, str, str | None], expected: bool, confirmed: ConfirmedRegistry
    ) -> None:
        direct = self._cache.get(key)
        if direct is not None and direct[1] != expected:
            self._guard_pinned(key, confirmed, direct[1])
            raise ChainRegistryConflictError("Conflicting direct registry observation")
        self._guard_pinned(key, confirmed, expected)

    async def is_sanctioned(
        self,
        address: str,
        chain: str,
        *,
        block_hash: str | None = None,
    ) -> bool | None:
        value, _ = await self.observe(address, chain, block_hash=block_hash)
        return value

    async def observe(
        self,
        address: str,
        chain: str,
        *,
        block_hash: str | None = None,
        refresh: bool = False,
        confirmed: ConfirmedRegistry | None = None,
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
        if (
            not refresh
            and cached
            and self._circuit_opened_at is None
            and time.monotonic() - cached[0] < self._cache_ttl
        ):
            self._guard_pinned(key, confirmed, cached[1])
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
            for rpc_url in self._rpc_urls():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    errors.append("request deadline exceeded")
                    break
                archive = False
                strict = (
                    block_hash is not None
                    and rpc_url == settings.SEPOLIA_RPC_URL == _PUBLIC_NODE
                    and not settings.SEPOLIA_RPC_URLS
                )
                try:
                    try:
                        value = await self._rpc_call(rpc_url, payload, remaining, strict=strict)
                        self._guard_pinned(key, confirmed, value)
                    except _PrunedStateError:
                        if (
                            confirmed is None
                            or block_hash != confirmed.block_hash
                            or block_hash == "0x" + "0" * 64
                            or settings.RISK_REGISTRY_ADDRESS.lower() != _REGISTRY.lower()
                        ):
                            raise
                        logger.warning("chain_registry_historical_state_unavailable")
                        expected = address.lower() in confirmed.members
                        self._check_direct(key, expected, confirmed)
                        archive = True
                        observed_at = await self._confirmed_at(
                            confirmed, deadline, refresh, address.lower()
                        )
                        self._check_direct(key, expected, confirmed)
                        self._record_success()
                        # Keep public-set observations out of the direct-read cache.
                        return expected, observed_at
                except ChainRegistryConflictError:
                    # A retained contradiction is local evidence, not a transport
                    # failure. Re-reading it must not trip the global RPC circuit.
                    logger.warning("chain_registry_direct_conflict")
                    raise
                except Exception as exc:
                    category = type(exc).__name__
                    errors.append(category)
                    self._record_failure()
                    if archive:
                        logger.warning("chain_registry_archive_failed category=%s", category)
                    else:
                        logger.warning(
                            "chain_registry_rpc_failed rpc=%s category=%s",
                            _redact_url(rpc_url),
                            category,
                        )
                    continue
                self._record_success()
                if len(self._cache) >= _MAX_CACHE_ENTRIES:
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
