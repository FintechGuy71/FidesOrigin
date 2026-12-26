import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from net import get, rpc


class NetworkPolicy(unittest.TestCase):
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
