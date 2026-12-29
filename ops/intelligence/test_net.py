import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from net import get, rpc


class NetworkPolicy(unittest.TestCase):
    def test_receipt_transport_timeout_is_retryable_but_corrupt_and_forbidden_replies_are_not(self):
        from contextlib import closing
        from pathlib import Path
        from tempfile import TemporaryDirectory

        from backfill import ReceiptCache
        from net import ReceiptFetchError, UpstreamHTTPError

        with (TemporaryDirectory() as tmp, closing(ReceiptCache(Path(tmp))) as cache,
              patch("net._read") as wire, patch("backfill.time.sleep")):
            wire.side_effect = TimeoutError()
            with self.assertRaises(ReceiptFetchError):
                cache.fetch(["tx"])
            wire.side_effect = UpstreamHTTPError("HTTP 403 from peer")
            with self.assertRaises(UpstreamHTTPError):
                cache.fetch(["tx"])
            wire.side_effect = None
            for payload in (b"[]", b'[{"id":0,"jsonrpc":"2.0","error":null}]',
                            b'[{"id":0,"jsonrpc":"2.0","result":{"transactionHash":"other"}}]'):
                wire.return_value = (payload, {})
                with self.assertRaises(ValueError):
                    cache.fetch(["tx"])

    def test_only_explicit_rpc_null_allows_archive_fallback(self):
        from net import MissingRPCResult, _rpc

        with patch("net._read") as wire:
            for payload, error in [
                (b'{"jsonrpc":"2.0","id":1,"result":null}', MissingRPCResult),
                (b'{"jsonrpc":"2.0","id":1}', ValueError),
                (b'{"jsonrpc":"2.0","id":2,"result":null}', ValueError),
                (b'{"jsonrpc":"2.0","id":2,"error":{"code":4444}}', ValueError),
                (b'{"jsonrpc":"2.0","id":1,"error":{"code":-1}}', ValueError),
            ]:
                wire.return_value = (payload, {})
                with self.assertRaises(error) as raised:
                    _rpc("https://rpc.flashbots.net", "eth_getLogs", [])
                self.assertIs(type(raised.exception), error)

    def test_temporary_upstream_failures_retry_only_bounded_public_reads(self):
        address = "https://api.github.com"
        for status, headers, attempts in (
            (503, {}, 2),
            (408, {}, 2),
            (503, {"Retry-After": "600"}, 1),
            (429, {}, 1),
            (403, {}, 1),
        ):
            with (
                self.subTest(status=status, headers=headers),
                patch("net.time.sleep"),
                patch("net.build_opener") as build,
            ):
                wire = build.return_value.open
                wire.side_effect = HTTPError(address, status, "", headers, None)
                with self.assertRaisesRegex(OSError, f"HTTP {status} "):
                    get(address)
                self.assertEqual(wire.call_count, attempts)

    def test_archive_request_timeout_can_recover_without_retrying_rate_limits(self):
        address = "https://rpc.flashbots.net"
        with patch("net.time.sleep"), patch("net.build_opener") as build:
            wire = build.return_value.open
            wire.side_effect = [
                HTTPError(address, 408, "", {}, None),
                HTTPError(address, 429, "", {}, None),
            ]
            with self.assertRaisesRegex(OSError, "HTTP 429 "):
                rpc(address, "eth_getLogs", [])
            self.assertEqual(wire.call_count, 2)

    def test_nonpublic_urls_and_writes_fail_before_io(self):
        for url in [
            "file:///tmp/test",
            "http://api.github.com",
            "https://api.github.com@localhost/",
            "https://api.github.com:8000/",
            "https://api.github.com.evil/",
            "https://0.0.0.0/",
        ]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                get(url)
        with self.assertRaises(ValueError):
            rpc("https://eth.drpc.org", "eth_sendRawTransaction", [])
        with self.assertRaises(ValueError):
            get("https://api.github.com", method="POST")
