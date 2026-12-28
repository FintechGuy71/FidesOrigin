"""The homepage counts EVM identifiers once, not token memberships or historical records."""

import gzip
import hashlib
import json
import unittest
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, patch

from app.services.issuer_union import IssuerIndex, Reader, verify

A, B, C = ["0x" + v * 20 for v in ("ab", "cd", "ef")]
TX = "0x" + "12" * 32
now = datetime.now(UTC)


def fixture() -> tuple[dict[str, Any], bytes]:
    raw = gzip.compress(json.dumps([["USDC", A, TX, 1], ["USDT", A, TX, 2]]).encode())
    digest = hashlib.sha256(raw).hexdigest()
    leaves = sorted(
        hashlib.sha256(
            b"\x00FidesOrigin:issuer:v1:eip155:1:"
            + asset
            + bytes.fromhex(A[2:] + TX[2:])
            + idx.to_bytes(4, "big")
        ).digest()
        for asset, idx in [(b"USDC", 1), (b"USDT", 2)]
    )
    root = "0x" + hashlib.sha256(b"\1" + b"".join(leaves)).hexdigest()
    expiry = (now + timedelta(hours=2)).isoformat()
    return {
        "generated": now.isoformat(),
        "coverage": {"end": 105, "latest": now.isoformat()},
        "dual_state_reads": True,
        "transaction_authorized": False,
        "audit": {"missing_state_reads": 0, "state_differences": 0, "unverified_mainnet_claims": 0},
        "membership": {"sha256": digest, "file": f"membership-{digest}.json.gz", "size": len(raw)},
        "issuer_labels": {
            "schema": 1,
            "chain": "eip155:1",
            "root": root,
            "as_of_block": 105,
            "usdc": 1,
            "usdt": 1,
            "active": 2,
            "addresses": 1,
            "expires_at": expiry,
            "anchor": {
                "chain": "eip155:11155111",
                "contract": "0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7",
                "block": 45,
                "source_block": 103,
                "valid_until": expiry,
            },
        },
    }, raw


class Tests(unittest.IsolatedAsyncioTestCase):
    async def test_pointer_replacement_retries_once_inside_the_existing_budget(self) -> None:
        doc, raw = fixture()
        with (
            patch("app.services.issuer_union.download",
                  new=AsyncMock(side_effect=[FileNotFoundError, json.dumps(doc).encode(), raw])) as fetch,
            patch("app.services.issuer_union.asyncio.sleep", new=AsyncMock()) as wait,
        ):
            self.assertIsNotNone(await Reader().current())
            self.assertEqual(fetch.call_count, 3)
            wait.assert_awaited_once()
        with patch("app.services.issuer_union.download",
                   new=AsyncMock(side_effect=FileNotFoundError)) as missing:
            self.assertIsNone(await Reader().current())
            self.assertEqual(missing.call_count, 2)

    def test_exact_overlap_and_expiry(self) -> None:
        doc, raw = fixture()
        index = verify(doc, raw)
        self.assertIsInstance(index, IssuerIndex)
        combined = index.combine({A.upper(), B, C}, now + timedelta(days=1))
        assert combined is not None
        self.assertEqual(
            (combined["total"], combined["overlap"], combined["issuer_labels"]), (3, 1, 2)
        )
        self.assertNotIn(A, json.dumps(combined))
        disjoint = index.combine({B, C}, now + timedelta(days=1))
        assert disjoint is not None
        self.assertEqual(disjoint["total"], 3)
        self.assertIsNone(index.combine({B}, now - timedelta(hours=1)))

    def test_rejects_pending_expired_corrupt_or_inconsistent(self) -> None:
        for key, value in [
            ("anchor", None),
            ("as_of_block", 99),
            ("addresses", 2),
            ("active", 0),
            ("root", "0x" + "11" * 32),
            ("expires_at", (now - timedelta(hours=1)).isoformat()),
        ]:
            doc, raw = fixture()
            doc["issuer_labels"][key] = value
            with self.assertRaises(ValueError):
                verify(doc, raw)
        doc, raw = fixture()
        with self.assertRaises(ValueError):
            verify(doc, raw + b"bad")

    async def test_refresh_hint_cannot_choose_an_asset_or_force_unbounded_downloads(self) -> None:
        doc, raw = fixture()
        reader = Reader()
        encoded = json.dumps(doc).encode()
        with patch("app.services.issuer_union.download",
                   new=AsyncMock(side_effect=[encoded, raw, encoded])) as fetch:
            first = await reader.current()
            assert first is not None
            self.assertEqual(await reader.current(first.root), first)
            self.assertEqual(await reader.current("arbitrary"), first)
            self.assertEqual(fetch.call_count, 2)
            for i in range(3):
                self.assertEqual(await reader.current("0x" + str(i) * 64), first)
            self.assertEqual(fetch.call_count, 3)
            fetch.assert_called_with("current.json")

    async def test_immutable_cache_and_degradation(self) -> None:
        doc, raw = fixture()
        reader = Reader()
        with patch(
            "app.services.issuer_union.download",
            new=AsyncMock(side_effect=[json.dumps(doc).encode(), raw]),
        ) as fetch:
            first = await reader.current()
            self.assertIsNotNone(first)
            self.assertEqual(await reader.current(), first)
            self.assertEqual(fetch.call_count, 2)
        with patch("app.services.issuer_union.download", new=AsyncMock(side_effect=TimeoutError)):
            self.assertIsNone(await Reader().current())
