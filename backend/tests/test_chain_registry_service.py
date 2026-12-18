from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING
from unittest.mock import Mock

import httpx
import pytest

from app.services import chain_registry_service as module
from app.services.chain_registry_service import ChainRegistryService

if TYPE_CHECKING:
    from typing import Any, Self

ADDRESS = "0x175d44451403Edf28469dF03A9280c1197ADb92c"
BLOCK = "0x" + "a1" * 32
MEMBER = "0x" + "ab" * 20
OTHER = "0x" + "cd" * 20
PUBLIC = "https://ethereum-sepolia-rpc.publicnode.com"
ARCHIVE = "https://sepolia.gateway.tenderly.co"
PRUNED = {"code": -32000, "message": "state not available: historical state 0x" + "b2" * 32}
_HTTP_CLIENT = httpx.AsyncClient


class FakeResponse:
    status_code = 200

    def __init__(self, body: dict[str, object]) -> None:
        self._body = body

    def raise_for_status(self) -> None:
        return None

    def json(self, **_kwargs: object) -> dict[str, object]:
        return self._body


class FakeClient:
    calls: list[tuple[str, dict[str, object]]] = []
    responses: list[dict[str, object] | Exception] = []

    def __init__(self, timeout: httpx.Timeout) -> None:
        self.timeout = timeout

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *args: object) -> None:
        return None

    async def post(self, url: str, json: dict[str, object]) -> FakeResponse:
        self.calls.append((url, json))
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return FakeResponse(response)


@pytest.fixture(autouse=True)
def reset_fake(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeClient.calls = []
    FakeClient.responses = []
    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    monkeypatch.setattr(module.settings, "CHAIN_READ_FALLBACK_ENABLED", True)
    monkeypatch.setattr(module.settings, "SEPOLIA_RPC_URLS", "https://rpc-one,https://rpc-two")


@pytest.mark.asyncio
async def test_chain_registry_reads_sanctioned_and_caches_result() -> None:
    FakeClient.responses = [{"result": "0x01"}]
    service = ChainRegistryService()
    assert await service.is_sanctioned(ADDRESS, "sepolia") is True
    assert await service.is_sanctioned(ADDRESS, "sepolia") is True
    assert len(FakeClient.calls) == 1
    payload = FakeClient.calls[0][1]
    params = payload["params"]
    assert isinstance(params, list)
    assert params[0]["data"].startswith("0xdf592f7d")
    assert ADDRESS.lower()[2:] in params[0]["data"]


@pytest.mark.asyncio
async def test_chain_registry_uses_backup_rpc() -> None:
    FakeClient.responses = [RuntimeError("primary unavailable"), {"result": "0x00"}]
    service = ChainRegistryService()
    assert await service.is_sanctioned(ADDRESS, "sepolia") is False
    assert [call[0] for call in FakeClient.calls] == ["https://rpc-one", "https://rpc-two"]


async def test_confirmed_reads_are_canonical_and_never_share_a_latest_or_old_block_entry() -> None:
    first, second = "0x" + "1" * 64, "0x" + "2" * 64
    FakeClient.responses = [{"result": "0x01"}, {"result": "0x00"}, {"result": "0x01"}]
    service = ChainRegistryService()
    assert await service.is_sanctioned(ADDRESS, "sepolia") is True
    assert await service.is_sanctioned(ADDRESS, "sepolia", block_hash=first) is False
    assert await service.is_sanctioned(ADDRESS, "sepolia", block_hash=second) is True
    params = FakeClient.calls[1][1]["params"]
    assert isinstance(params, list)
    assert params[1] == {"blockHash": first, "requireCanonical": True}


@pytest.mark.asyncio
async def test_chain_registry_fails_explicitly_instead_of_false_unknown() -> None:
    FakeClient.responses = [RuntimeError("one down"), {"error": {"message": "two invalid"}}]
    service = ChainRegistryService()
    with pytest.raises(RuntimeError, match="All Sepolia RPC endpoints failed"):
        await service.is_sanctioned(ADDRESS, "sepolia")


def test_rpc_logging_helpers_remove_credentials_and_urls() -> None:
    redacted = module._redact_url("https://user:pass@example.com:8443/v2/secret?key=value")
    assert redacted == "https://example.com:8443"
    assert "pass" not in redacted
    assert "secret" not in redacted
    error = module._safe_error(RuntimeError("failed https://user:pass@example.com/v2/secret"))
    assert "example.com" not in error
    assert "secret" not in error
    calldata = "0xdf592f7d" + ADDRESS[2:].zfill(64)
    assert ADDRESS[2:] not in module._safe_error(RuntimeError(f"reverted {calldata}"))


@pytest.mark.asyncio
async def test_repeated_rpc_failures_open_the_circuit_without_breaking_fallback() -> None:
    service = ChainRegistryService()
    FakeClient.responses = [RuntimeError("unavailable") for _ in range(6)]
    for _ in range(4):
        with pytest.raises(
            module.ChainRegistryUnavailableError, match="All Sepolia RPC endpoints failed"
        ):
            await service.is_sanctioned(ADDRESS, "sepolia")
    assert len(FakeClient.calls) == 6


def abi(*members: str) -> str:
    return "0x" + f"{32:064x}{len(members):064x}" + "".join(a[2:].zfill(64) for a in members)


@pytest.fixture
def confirmed() -> module.ConfirmedRegistry:
    now = datetime.now(UTC)
    return module.ConfirmedRegistry(
        BLOCK, frozenset({MEMBER, OTHER}), now - timedelta(hours=1), now + timedelta(hours=12)
    )


@pytest.fixture
def nodes(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    state: dict[str, Any] = {
        "calls": [],
        "primary": {"jsonrpc": "2.0", "id": 1, "error": PRUNED},
        "chain": {"jsonrpc": "2.0", "id": 1, "result": "0xaa36a7"},
        "set": {"jsonrpc": "2.0", "id": 2, "result": abi(OTHER, MEMBER)},
    }

    async def reply(_transport: httpx.AsyncHTTPTransport, request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        stage = "primary"
        if request.url == httpx.URL(ARCHIVE):
            stage = "chain" if payload["method"] == "eth_chainId" else "set"
        state["calls"].append(stage)
        if stage == state.get("stall_once"):
            state.pop("stall_once")
            state["entered"].set()
            await state.get("resume", asyncio.Event()).wait()
        if stage in state.get("delay", {}):
            await asyncio.sleep(state["delay"][stage])
        body = state[stage]
        if isinstance(body, Exception):
            raise body
        if isinstance(body, bytes):
            return httpx.Response(200, content=body)
        return httpx.Response(200, json=body)

    monkeypatch.setattr(httpx, "AsyncClient", _HTTP_CLIENT)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reply)
    monkeypatch.setattr(module.settings, "SEPOLIA_RPC_URL", PUBLIC)
    monkeypatch.setattr(module.settings, "SEPOLIA_RPC_URLS", None)
    monkeypatch.setattr(
        module.settings, "RISK_REGISTRY_ADDRESS", "0x953f985f38f94d6159c0600d1f15D543895cE896"
    )
    return state


@pytest.mark.parametrize(
    "error",
    [
        {"code": -32000, "message": "execution reverted"},
        {**PRUNED, "code": -32001},
        {**PRUNED, "code": -32000.0},
        {**PRUNED, "message": str(PRUNED["message"]) + " extra"},
        {**PRUNED, "message": str(PRUNED["message"])[:-1]},
        {**PRUNED, "data": "unexpected"},
    ],
)
async def test_archive_requires_exact_historical_state_error(
    confirmed: module.ConfirmedRegistry, nodes: dict[str, Any], error: dict[str, object]
) -> None:
    nodes["primary"]["error"] = error
    with pytest.raises(module.ChainRegistryUnavailableError):
        await ChainRegistryService().observe(
            MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed
        )
    assert nodes["calls"] == ["primary"]


@pytest.mark.parametrize(
    ("stage", "bad"),
    [
        ("primary", httpx.ConnectError("unavailable")),
        ("primary", {"jsonrpc": "2.0", "id": True, "error": PRUNED}),
        ("primary", {"jsonrpc": "2.0", "id": 1, "error": PRUNED, "result": "0x0"}),
        ("chain", {"jsonrpc": "2.0", "id": 1, "result": "0x1"}),
        ("chain", {"jsonrpc": "2.0", "id": 1, "result": 11155111}),
        ("chain", {"jsonrpc": "2.0", "id": True, "result": "0xaa36a7"}),
        ("set", {"jsonrpc": "2.0", "id": 2, "error": PRUNED, "result": abi(MEMBER, OTHER)}),
        ("set", {"jsonrpc": "2.0", "id": 1, "result": abi(MEMBER, OTHER)}),
        ("set", {"jsonrpc": "1.0", "id": 2, "result": abi(MEMBER, OTHER)}),
        ("set", b'{"jsonrpc":"2.0","id":2,"id":2,"result":"' + abi(MEMBER, OTHER).encode() + b'"}'),
        ("set", b" " * 2048),
    ],
)
async def test_bad_rpc_responses_are_unavailable_and_count_once(
    confirmed: module.ConfirmedRegistry, nodes: dict[str, Any], stage: str, bad: object
) -> None:
    nodes[stage] = bad
    service = ChainRegistryService()
    with pytest.raises(module.ChainRegistryUnavailableError):
        await service.observe(MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    assert nodes["calls"][-1] == stage
    assert service._failure_count == 1


@pytest.mark.parametrize(
    "result",
    [
        "0x" + f"{64:064x}" + abi(MEMBER, OTHER)[66:],
        abi(MEMBER, OTHER)[:66] + f"{3:064x}" + abi(MEMBER, OTHER)[130:],
        abi(MEMBER, OTHER)[:130] + "1" + abi(MEMBER, OTHER)[131:],
        abi(MEMBER, OTHER) + "00",
        abi(MEMBER, OTHER)[:-2],
        abi(MEMBER, OTHER)[:-2] + "gg",
        abi(MEMBER, MEMBER),
        abi(MEMBER, "0x" + "0" * 40),
        abi(MEMBER),
        abi(MEMBER, ADDRESS),
        abi(MEMBER, OTHER, ADDRESS),
    ],
)
async def test_archive_requires_complete_canonical_abi_and_exact_set_equality(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry, result: str
) -> None:
    nodes["set"]["result"] = result
    with pytest.raises(module.ChainRegistryUnavailableError):
        await ChainRegistryService().observe(
            MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed
        )
    assert nodes["calls"] == ["primary", "chain", "set"]


async def test_archive_logs_no_member_data_and_does_not_cache_forced_reads(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry, caplog: pytest.LogCaptureFixture
) -> None:
    service = ChainRegistryService()
    caplog.set_level(logging.INFO, logger=module.__name__)
    value, observed = await service.observe(
        MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed
    )
    assert value and observed is not None
    assert "chain_registry_confirmed_set_verified" in caplog.messages
    assert all(value not in caplog.text for value in (MEMBER, OTHER, ADDRESS, BLOCK))
    nodes["set"]["result"] = abi(MEMBER)
    with pytest.raises(module.ChainRegistryUnavailableError):
        await service.observe(
            MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed, refresh=True
        )
    assert nodes["calls"] == ["primary", "chain", "set"] * 2
    assert service._failure_count == 1


async def test_cancelled_first_archive_read_does_not_cancel_the_waiting_reader(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry
) -> None:
    service = ChainRegistryService()
    nodes.update(stall_once="set", entered=asyncio.Event())
    first = asyncio.create_task(
        service.observe(MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    )
    await asyncio.wait_for(nodes["entered"].wait(), 2)
    other = asyncio.create_task(
        service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    )
    await asyncio.sleep(0)
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    value, observed = await asyncio.wait_for(other, 2)
    assert value is False and observed is not None
    assert nodes["calls"].count("set") == 2 and service._failure_count == 0


@pytest.mark.parametrize(
    "body",
    [
        {"jsonrpc": "2.0", "id": 1, "result": "0x0"},
        {"jsonrpc": "2.0", "id": True, "result": "0x" + "0" * 64},
        {"jsonrpc": "2.0", "id": 2, "result": "0x" + "0" * 64},
        {"jsonrpc": "1.0", "id": 1, "result": "0x" + "0" * 64},
        {"result": "0x" + "0" * 64},
    ],
)
async def test_default_pinned_primary_cannot_report_a_malformed_negative(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry, body: dict[str, object]
) -> None:
    nodes["primary"] = body
    with pytest.raises(module.ChainRegistryUnavailableError):
        await ChainRegistryService().observe(
            ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed
        )
    assert nodes["calls"] == ["primary"]


async def test_same_block_conflict_arriving_during_the_archive_read_is_preserved(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry
) -> None:
    service = ChainRegistryService()
    nodes.update(stall_once="set", entered=asyncio.Event(), resume=asyncio.Event())
    first = asyncio.create_task(
        service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    )
    await asyncio.wait_for(nodes["entered"].wait(), 2)
    nodes["primary"] = {"jsonrpc": "2.0", "id": 1, "result": "0x" + f"{1:064x}"}
    direct = await service.observe(
        ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed, refresh=True
    )
    assert direct[0] is True
    nodes["resume"].set()
    with pytest.raises(module.ChainRegistryConflictError):
        await first


def direct(flag: bool) -> dict[str, object]:
    return {"jsonrpc": "2.0", "id": 1, "result": "0x" + f"{int(flag):064x}"}


@pytest.mark.parametrize(("address", "expected"), [(ADDRESS, False), (MEMBER, True)])
async def test_late_matching_direct_response_cannot_erase_a_concurrent_conflict(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry, address: str, expected: bool
) -> None:
    service = ChainRegistryService()
    nodes.update(stall_once="primary", entered=asyncio.Event(), resume=asyncio.Event())
    slow = asyncio.create_task(
        service.observe(address, "sepolia", block_hash=BLOCK, confirmed=confirmed, refresh=True)
    )
    await asyncio.wait_for(nodes["entered"].wait(), 2)
    nodes["primary"] = direct(not expected)
    first = await service.observe(
        address.lower(), "sepolia", block_hash=BLOCK, confirmed=confirmed, refresh=True
    )
    assert first[0] is not expected
    nodes["primary"] = direct(expected)
    nodes["resume"].set()
    with pytest.raises(module.ChainRegistryConflictError):
        await slow
    for _ in range(service.CIRCUIT_FAILURE_THRESHOLD):
        with pytest.raises(module.ChainRegistryConflictError):
            await service.observe(
                address, "sepolia", block_hash=BLOCK, confirmed=confirmed, refresh=True
            )
    # A local conflict must not trip the transport circuit for an unrelated release.
    new = replace(confirmed, block_hash="0x" + "b2" * 32)
    fresh, _ = await service.observe(address, "sepolia", block_hash=new.block_hash, confirmed=new)
    assert fresh is expected


async def test_conflict_outlives_cache_eviction_and_matching_unverified_reads(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module, "_MAX_CACHE_ENTRIES", 1)
    service = ChainRegistryService()
    pruned = nodes["primary"]
    nodes["primary"] = direct(True)
    assert (await service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed))[0]
    # Reading an unrelated member evicts the previous ordinary cache entry.
    assert (await service.observe(MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed))[0]
    nodes["primary"] = pruned
    with pytest.raises(module.ChainRegistryConflictError):
        await service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    assert nodes["calls"] == ["primary"] * 3
    nodes["primary"] = direct(False)
    assert (await service.observe(ADDRESS, "sepolia"))[0] is False
    assert (await service.observe(ADDRESS, "sepolia", block_hash=BLOCK))[0] is False
    with pytest.raises(module.ChainRegistryConflictError):
        await service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    assert nodes["calls"] == ["primary"] * 5


async def test_conflict_retained_until_release_expiration(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = ChainRegistryService()
    nodes["primary"] = direct(False)
    first, _ = await service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    assert first is False
    nodes["primary"] = direct(True)
    contrary, _ = await service.observe(
        ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed, refresh=True
    )
    assert contrary is True
    clock = Mock(wraps=datetime)
    monkeypatch.setattr(module, "datetime", clock)
    nodes["primary"] = direct(False)
    clock.now.return_value = confirmed.expires_at - timedelta(microseconds=1)
    with pytest.raises(module.ChainRegistryConflictError):
        await service.observe(
            ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed, refresh=True
        )
    clock.now.return_value = confirmed.expires_at
    renewed = replace(confirmed, expires_at=confirmed.expires_at + timedelta(hours=1))
    fresh = await service.observe(
        ADDRESS, "sepolia", block_hash=BLOCK, confirmed=renewed, refresh=True
    )
    assert fresh[0] is False


async def test_conflict_capacity_seals_instead_of_evicting_until_expiry(
    nodes: dict[str, Any],
    confirmed: module.ConfirmedRegistry,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(module, "_MAX_CONFLICT_ADDRESSES", 1)
    monkeypatch.setattr(module, "_MAX_CONFLICT_BLOCKS", 1)
    service = ChainRegistryService()
    nodes["primary"] = direct(True)
    for address in [ADDRESS, "0x" + "01" * 20]:
        assert (await service.observe(address, "sepolia", block_hash=BLOCK, confirmed=confirmed))[0]
    with pytest.raises(module.ChainRegistryConflictError):
        await service.observe(MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    second = replace(
        confirmed, block_hash="0x" + "b2" * 32, expires_at=confirmed.expires_at + timedelta(hours=1)
    )
    for address in [MEMBER, ADDRESS]:
        observed, _ = await service.observe(
            address, "sepolia", block_hash=second.block_hash, confirmed=second
        )
        assert observed is True
    assert "chain_registry_conflict_address_limit" in caplog.messages
    assert "chain_registry_conflict_block_limit" in caplog.messages
    assert ADDRESS.lower() not in caplog.text.lower() and MEMBER not in caplog.text.lower()
    clock = Mock(wraps=datetime)
    monkeypatch.setattr(module, "datetime", clock)
    clock.now.return_value = confirmed.expires_at
    with pytest.raises(module.ChainRegistryConflictError):
        await service.observe(MEMBER, "sepolia", block_hash=second.block_hash, confirmed=second)
    clock.now.return_value = second.expires_at
    third = replace(
        confirmed, block_hash="0x" + "c3" * 32, expires_at=second.expires_at + timedelta(hours=1)
    )
    fresh, _ = await service.observe(
        MEMBER, "sepolia", block_hash=third.block_hash, confirmed=third
    )
    assert fresh is True


async def test_pruned_reads_share_total_deadline_but_not_another_callers_timeout(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module.settings, "CHAIN_READ_TIMEOUT", 1)
    service = ChainRegistryService()
    nodes.update(stall_once="set", entered=asyncio.Event(), delay={"primary": 0.5})
    first = asyncio.create_task(
        service.observe(MEMBER, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    )
    await asyncio.wait_for(nodes["entered"].wait(), 2)
    del nodes["delay"]
    second = asyncio.create_task(
        service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    )
    with pytest.raises(module.ChainRegistryUnavailableError):
        await first
    value, observed = await second
    assert value is False and observed is not None and nodes["calls"].count("set") == 2


@pytest.mark.parametrize(
    "case",
    [
        "latest",
        "no_manifest",
        "wrong_block",
        "custom_url",
        "explicit_urls",
        "custom_registry",
        "stale",
        "oversized",
    ],
)
async def test_public_archive_is_disabled_outside_verified_default_scope(
    case: str,
    nodes: dict[str, Any],
    confirmed: module.ConfirmedRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if case == "custom_url":
        monkeypatch.setattr(module.settings, "SEPOLIA_RPC_URL", "https://rpc.example.test")
    if case == "explicit_urls":
        monkeypatch.setattr(module.settings, "SEPOLIA_RPC_URLS", PUBLIC)
    if case == "custom_registry":
        monkeypatch.setattr(module.settings, "RISK_REGISTRY_ADDRESS", MEMBER)
    if case == "stale":
        confirmed = replace(confirmed, expires_at=datetime.now(UTC))
    if case == "oversized":
        confirmed = replace(confirmed, members=frozenset(f"0x{i:040x}" for i in range(1, 4098)))
    block = "0x" + "12" * 32 if case == "wrong_block" else BLOCK
    with pytest.raises(module.ChainRegistryUnavailableError):
        await ChainRegistryService().observe(
            MEMBER,
            "sepolia",
            block_hash=None if case == "latest" else block,
            confirmed=None if case == "no_manifest" else confirmed,
        )
    assert nodes["calls"] == ["primary"]


async def test_disabled_chain_and_open_circuit_do_not_attempt_archive(
    nodes: dict[str, Any], confirmed: module.ConfirmedRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = ChainRegistryService()
    assert await service.observe(ADDRESS, "ethereum", block_hash=BLOCK, confirmed=confirmed) == (
        None,
        None,
    )
    monkeypatch.setattr(module.settings, "CHAIN_READ_FALLBACK_ENABLED", False)
    assert await service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed) == (
        None,
        None,
    )
    monkeypatch.setattr(module.settings, "CHAIN_READ_FALLBACK_ENABLED", True)
    nodes["set"]["result"] = abi(OTHER)
    for _ in range(service.CIRCUIT_FAILURE_THRESHOLD):
        with pytest.raises(module.ChainRegistryUnavailableError):
            await service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    with pytest.raises(module.ChainRegistryUnavailableError, match="open"):
        await service.observe(ADDRESS, "sepolia", block_hash=BLOCK, confirmed=confirmed)
    assert nodes["calls"] == ["primary", "chain", "set"] * service.CIRCUIT_FAILURE_THRESHOLD
