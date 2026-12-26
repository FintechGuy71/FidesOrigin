import json
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from audit import audit
from run import export
from store import connect, publish
from test_store import SAMPLE, release


class Integrity(unittest.TestCase):
    def test_tampered_evidence_or_viewer_is_not_accepted(self):
        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            root = Path(tmp)
            publish(db, "ofac", release("v1", SAMPLE))
            export(db, root, [])
            self.assertEqual(audit(root)["verified_facts"], 1)
            index = root / "index.html"
            index.write_text("tampered", encoding="utf-8")
            with self.assertRaises(ValueError):
                audit(root)
            export(db, root, [])
            with db:
                db.execute(
                    "UPDATE facts SET evidence=?",
                    (json.dumps(dict(SAMPLE, asset="BTC")),),
                )
            with self.assertRaises(ValueError):
                audit(root)
