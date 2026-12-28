"""Verified, request-independent Ethereum issuer membership for public EVM aggregates."""

from __future__ import annotations

import asyncio
import gzip
import io
import json
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import Any

import httpx

BASE = "https://github.com/FintechGuy71/FidesOrigin/releases/download/intelligence-data-v1/"
REGISTRY = "0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7"
LIMIT = 1_000_000


def require(ok: bool) -> None:
    if not ok:
        raise ValueError("unverified issuer index")


@dataclass(frozen=True)
class IssuerIndex:
    accounts: frozenset[str]
    root: str
    labels: int
    generated: datetime
    expires: datetime
    block: int

    def combine(self, screening: set[str], deadline: datetime) -> dict[str, Any] | None:
        expires = min(self.expires, deadline)
        if datetime.now(UTC) >= expires:
            return None
        daily = {address.lower() for address in screening}
        require(len(daily) == len(screening))
        return {
            "methodology": "evm-address-union-v1",
            "total": len(daily | self.accounts),
            "screening": len(daily),
            "issuer_addresses": len(self.accounts),
            "issuer_labels": self.labels,
            "overlap": len(daily & self.accounts),
            "issuer_root": self.root,
            "issuer_block": self.block,
            "issuer_generated_at": self.generated.isoformat(),
            "expires_at": expires.isoformat(),
        }


def descriptor(doc: dict[str, Any]) -> str:
    item = doc["membership"]
    digest = item["sha256"]
    require(
        bool(re.fullmatch("[0-9a-f]{64}", digest))
        and 0 < item["size"] <= LIMIT
        and item["file"] == f"membership-{digest}.json.gz"
    )
    return str(item["file"])


def verify(doc: dict[str, Any], raw: bytes) -> IssuerIndex:
    descriptor(doc)
    meta, info = doc["membership"], doc["issuer_labels"]
    require(len(raw) == meta["size"] and sha256(raw).hexdigest() == meta["sha256"])
    require(
        doc["transaction_authorized"] is False
        and doc["dual_state_reads"] is True
        and all(
            doc["audit"][key] == 0
            for key in ("state_differences", "missing_state_reads", "unverified_mainnet_claims")
        )
    )
    anchor = info["anchor"]
    require(
        isinstance(anchor, dict)
        and anchor["chain"] == "eip155:11155111"
        and anchor["contract"] == REGISTRY
        and anchor["block"] > 0
    )
    require(
        info["chain"] == "eip155:1"
        and info["schema"] == 1
        and 0 < anchor["source_block"] <= info["as_of_block"] == doc["coverage"]["end"]
    )
    issued = datetime.fromisoformat(doc["generated"])
    head = datetime.fromisoformat(doc["coverage"]["latest"])
    expires = min(
        datetime.fromisoformat(info["expires_at"]), datetime.fromisoformat(anchor["valid_until"])
    )
    require(head <= issued <= datetime.now(UTC) < expires <= head + timedelta(hours=3))
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
        payload = stream.read(4_000_001)
    require(len(payload) <= 4_000_000)
    rows = json.loads(payload)
    require(isinstance(rows, list) and 0 < len(rows) == info["active"])
    keys: list[tuple[str, str]] = []
    level: list[bytes] = []
    for asset, address, tx, idx in rows:
        require(
            asset in ("USDC", "USDT")
            and bool(re.fullmatch("0x[0-9a-f]{40}", address))
            and int(address, 16) > 0
            and bool(re.fullmatch("0x[0-9a-f]{64}", tx))
            and int(tx, 16) > 0
            and type(idx) is int
            and 0 <= idx < 2**32
        )
        key = (asset, address)
        require(not keys or keys[-1] < key)
        keys.append(key)
        level.append(
            sha256(
                b"\x00FidesOrigin:issuer:v1:eip155:1:"
                + asset.encode("ascii")
                + bytes.fromhex(address[2:] + tx[2:])
                + idx.to_bytes(4, "big")
            ).digest()
        )
    addresses = frozenset(address for _, address in keys)
    count = sum(asset == "USDC" for asset, _ in keys)
    require(
        count == info["usdc"]
        and len(keys) - count == info["usdt"]
        and len(addresses) == info["addresses"]
    )
    while len(level) > 1:
        pairs = zip(level[::2], level[1::2], strict=False)
        parents = [sha256(b"\x01" + min(a, b) + max(a, b)).digest() for a, b in pairs]
        if len(level) % 2:
            parents.append(level[-1])
        level = parents
    require("0x" + level[0].hex() == info["root"])
    return IssuerIndex(addresses, info["root"], len(keys), issued, expires, info["as_of_block"])


async def download(name: str) -> bytes:
    # Never use a caller-controlled URL or send a wallet, API key or cookie.
    require(
        name == "current.json" or bool(re.fullmatch(r"membership-[0-9a-f]{64}\.json\.gz", name))
    )
    url = httpx.URL(BASE + name)
    limit = 131072 if name == "current.json" else LIMIT
    headers = {"Accept-Encoding": "identity", "Cache-Control": "no-cache"}
    async with httpx.AsyncClient(timeout=3, headers=headers, follow_redirects=False) as client:
        for step in range(2):
            async with client.stream("GET", url) as r:
                if r.is_redirect and step == 0:
                    url = httpx.URL(r.headers["location"])
                    require(
                        url.scheme == "https"
                        and url.host
                        in {"release-assets.githubusercontent.com", "objects.githubusercontent.com"}
                        and not url.userinfo
                        and url.port in (None, 443)
                    )
                    continue
                if r.status_code == 404 and name == "current.json":
                    raise FileNotFoundError("manifest being replaced")
                require(r.status_code == 200)
                data = bytearray()
                async for chunk in r.aiter_raw():
                    data.extend(chunk)
                    require(len(data) <= limit)
                return bytes(data)
    raise ValueError("missing index")


class Reader:
    """Coalesce reads, including failures. Never reuse a membership after its expiry."""

    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.until = 0.0
        self.current_index: IssuerIndex | None = None
        self.blob: tuple[str, bytes] | None = None
        self.latest: datetime | None = None
        self.refresh_after = 0.0

    async def current(self, expected_root: str | None = None) -> IssuerIndex | None:
        async with self.lock:
            now = time.monotonic()
            # A caller can hint at a rotation, never select a historical file.
            refresh = (
                now >= self.refresh_after
                and expected_root is not None
                and re.fullmatch("0x[0-9a-f]{64}", expected_root) is not None
                and (not self.current_index or self.current_index.root != expected_root)
            )
            if now >= self.until or refresh:
                if refresh:
                    self.refresh_after = now + 15
                try:
                    async with asyncio.timeout(4):
                        try:
                            pointer = await download("current.json")
                        except FileNotFoundError:
                            await asyncio.sleep(0.75)
                            pointer = await download("current.json")
                        doc = json.loads(pointer)
                        name = descriptor(doc)
                        raw = (
                            self.blob[1]
                            if self.blob and self.blob[0] == name
                            else await download(name)
                        )
                        index = await asyncio.to_thread(verify, doc, raw)
                        require(self.latest is None or index.generated >= self.latest)
                        self.latest = index.generated
                        self.blob = (name, raw)
                        self.current_index = index
                except Exception:
                    # Independent screening statistics must remain available on upstream failure.
                    if now >= self.until:
                        self.current_index = None
                    self.until = time.monotonic() + 5
                else:
                    remaining = (index.expires - datetime.now(UTC)).total_seconds()
                    self.until = time.monotonic() + max(0, min(60, remaining))
            value = self.current_index
            return value if value and value.expires > datetime.now(UTC) else None


issuer_reader = Reader()
