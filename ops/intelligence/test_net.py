import unittest

from net import get, rpc


class NetworkPolicy(unittest.TestCase):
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
