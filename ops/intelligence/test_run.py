import json
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from run import exclusive, export, lookup, refresh
from store import connect, publish
from test_store import SAMPLE, release


class Integration(unittest.TestCase):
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
