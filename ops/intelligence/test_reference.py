import gzip
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from backfill import ReceiptCache
from chain import init_chain
from distribution import canonical, restore, sha
from reference import build, check_issuer_steps, freeze, thaw
from store import connect
from test_distribution import Memory


class ReferenceTests(unittest.TestCase):
    def test_failed_batches_rotate_across_restores_and_stop_retrying_matched_receipts(self):
        from backfill import claims, reconcile
        from store import publish
        from test_chain import RCPT, TX, WHO
        from test_store import release

        hit = dict(chain="eip155:1", address=WHO, asset="USDT", ref=TX,
                   label="reported_restricted", entity="Tether",
                   details=dict(block=26687699, at="2026-12-22T18:21:11Z"))
        missing = [dict(hit, ref=f"0x{i:064x}", details=dict(block=26687700+i))
                   for i in range(1, 151)]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "initial"
            with closing(connect(root)) as db:
                publish(db, "trust", release("v1", hit, *missing))
                reconcile(db, lambda group: {}, 26688000, limit=150)
            for turn in range(4):
                raw = freeze(root)
                self.assertEqual(set(json.loads(gzip.decompress(raw))), {
                    "sources", "versions", "facts", "windows", "events",
                    "states", "matches", "receipts",
                })
                root = Path(tmp) / str(turn)
                thaw(root, raw)
                attempted = []

                def fetch(group):
                    attempted.extend(group)
                    return {TX: RCPT} if turn == 2 and TX in group else {}

                with closing(connect(root)) as db:
                    reconcile(db, fetch, 26688000, limit=150)
                    if turn == 0:
                        self.assertEqual(attempted[0], TX)
                    if turn == 1:
                        self.assertEqual(attempted[0], missing[0]["ref"])
                    if turn >= 2:
                        self.assertEqual(list(claims(db).values()), ["matched"])
                    if turn == 3:
                        self.assertNotIn(TX, attempted)

    def test_interrupted_rotation_resumes_the_staged_checkpoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            root = directory / "source"
            store = Memory()

            def checkpoint(height):
                with closing(connect(root)) as db, db:
                    init_chain(db)
                    db.execute("INSERT INTO windows VALUES(?,?,?,?)", (height, height, "hash", "time"))
                raw = freeze(root)
                name = f"checkpoint-{sha(raw)}.json.gz"
                store.put(name, raw)
                return {"file": name, "size": len(raw), "sha256": sha(raw)}

            active, pending = checkpoint(1), checkpoint(2)
            pointer = canonical({
                "checkpoint": active, "staged": {"checkpoint": pending, "dual_state_reads": True},
            })
            with patch("distribution.prior_version", return_value=pointer):
                restore(store, directory)
            # Stop at the first network step after the real checkpoint is thawed.
            with patch("reference.sync", side_effect=OSError("offline")):
                with self.assertRaisesRegex(OSError, "offline"):
                    build(directory)
            with closing(connect(directory / "workspace")) as db:
                self.assertEqual(db.execute("SELECT MAX(hi) FROM windows").fetchone()[0], 2)
            self.assertEqual((directory / "previous.json").read_bytes(), pointer)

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
            # Checkpoints and local databases predating the first reconcile
            # have no retry_queue. They must still be exportable.
            db.execute("DROP TABLE IF EXISTS retry_queue")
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
