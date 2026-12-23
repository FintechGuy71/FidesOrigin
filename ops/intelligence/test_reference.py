import gzip
import sqlite3
import tempfile
import unittest
from pathlib import Path

from backfill import ReceiptCache
from chain import init_chain
from reference import freeze, thaw, check_issuer_steps
from store import connect


class ReferenceTests(unittest.TestCase):
    def test_pending_claims_are_only_hints_while_the_verified_cursor_advances(self):
        receipts = {
            "name": "receipts",
            "ok": False,
            "updated": 150,
            "pending": 1,
            "results": {"matched": 150},
        }
        steps = [{"name": k, "ok": True} for k in ("follow", "states")] + [receipts]
        check_issuer_steps(steps)
        for failure in (
            {"error": "HTTP 403"},
            {"results": {"mismatch": 1}},
            {"pending": 0},
        ):
            with self.assertRaises(ValueError):
                check_issuer_steps(steps[:-1] + [{**receipts, **failure}])

    def test_resume_uses_only_public_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db = connect(root)
            init_chain(db)
            db.execute("CREATE TABLE private_notes(text)")
            db.execute("INSERT INTO private_notes VALUES ('private')")
            db.execute("INSERT INTO windows VALUES(1,2,'anchor','time')")
            db.commit()
            db.close()
            ReceiptCache(root).close()
            data = freeze(root)
            self.assertNotIn(b"private", gzip.decompress(data))
            target = root / "next"
            thaw(target, data)
            db = connect(target)
            self.assertEqual(db.execute("SELECT hi FROM windows").fetchone()[0], 2)
            with self.assertRaises(sqlite3.OperationalError):
                db.execute("SELECT * FROM private_notes")
            db.close()
