
from __future__ import annotations

from typing import TYPE_CHECKING

import httpx
import pytest

from app.services import chain_registry_service as module
from app.services.chain_registry_service import ChainRegistryService

if TYPE_CHECKING:
    from typing import Self

ADDRESS = "0x175d44451403Edf28469dF03A9280c1197ADb92c"


class FakeResponse:
    def __init__(self, body: dict[str, object]) -> None:
        self._body = body

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, object]:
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


@pytest.mark.asyncio
async def test_repeated_rpc_failures_open_the_circuit_without_breaking_fallback() -> None:
    service = ChainRegistryService()
    FakeClient.responses = [RuntimeError("unavailable") for _ in range(6)]
    for _ in range(4):
        with pytest.raises(module.ChainRegistryUnavailableError, match="All Sepolia RPC endpoints failed"):
            await service.is_sanctioned(ADDRESS, "sepolia")
    assert len(FakeClient.calls) == 6
