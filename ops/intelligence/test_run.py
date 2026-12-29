import json
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from run import exclusive, export, lookup, refresh
from store import connect, publish
from test_store import SAMPLE, release


class Integration(unittest.TestCase):
    def test_unfinalized_trust_report_is_pending_without_fetching_its_receipt(self):
        import time

        from run import SOURCES, sync
        from test_chain import HASH, TX

        def read(node, method, args):
            if method == "eth_chainId":
                return "0x1"
            if method == "eth_getLogs":
                return []
            self.assertEqual(method, "eth_getBlockByNumber")
            return {"number": hex(26687699) if args[0] == "finalized" else args[0],
                    "timestamp": hex(int(time.time()) - 300), "hash": HASH}

        with (TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db,
              patch.dict(SOURCES, {}, clear=True), patch("run.rpc", side_effect=read),
              patch("backfill.receipts") as fetch):
            claim = dict(SAMPLE, chain="eip155:1", ref=TX, details={"block": 26687700})
            publish(db, "trust", release("v1", claim))
            report = sync(db, Path(tmp))
            step = next(s for s in report["steps"] if s["name"] == "receipts")
            fetch.assert_not_called()
            self.assertEqual((step["ok"], step["pending"], step["updated"]), (False, 1, 0))
            self.assertEqual(step["awaiting_finality"], 1)

    def test_failure_preserves_prior_version_and_does_not_publish_html_injection(self):
        def broken(get, previous_version=None):
            raise OSError("example-secret")

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            f = dict(SAMPLE, entity="</script><script>unsafe()</script>")
            publish(db, "ofac", release("v1", f))
            result = refresh(db, "ofac", broken, True)
            self.assertFalse(result["ok"])
            export(db, Path(tmp), [result])
            html = (Path(tmp) / "index.html").read_text(encoding="utf-8")
            self.assertNotIn(f["entity"], html)
            self.assertNotIn("example-secret", html)
            self.assertNotIn("/*__PAYLOAD__*/null", html)
            state = json.loads((Path(tmp) / "latest.json").read_text(encoding="utf-8"))
            self.assertFalse(state["sources"][0]["ok"])
            self.assertEqual(
                lookup(db, "tron", "T123")["facts"][0]["entity"], f["entity"]
            )
            self.assertEqual(lookup(db, "bitcoin", "T123")["facts"], [])

    def test_no_overlapping_jobs(self):
        with (
            TemporaryDirectory() as tmp,
            exclusive(Path(tmp)),
            self.assertRaises(BlockingIOError),
            exclusive(Path(tmp)),
        ):
            self.fail()

    def test_preserves_verification_when_publisher_removes_a_report(self):
        from backfill import reconcile
        from test_chain import RCPT, TX, WHO

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            hit = {
                "address": WHO,
                "chain": "eip155:1",
                "entity": "Tether",
                "asset": "USDT",
                "ref": TX,
                "label": "reported_restricted",
                "details": {"block": 26687699, "at": "2026-12-22T18:21:11Z"},
            }
            publish(db, "trust", release("v1", hit))
            reconcile(db, lambda group: {TX: RCPT}, 26687699)
            publish(db, "trust", release("v2", SAMPLE))
            past = lookup(db, "eip155:1", WHO)["facts"][0]
            self.assertTrue(past["until"])
            self.assertEqual(past["details"]["check"], "matched")
