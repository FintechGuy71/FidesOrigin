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
    def test_one_rpc_error_keeps_valid_neighbors_across_restore(self):
        from backfill import claims, reconcile
        from net import ReceiptFetchError
        from store import publish
        from test_chain import RCPT, WHO
        from test_store import release

        facts = [dict(chain="eip155:1", address=WHO, asset="USDT", ref=f"0x{i:064x}",
                      label="reported_restricted", entity="Tether",
                      details=dict(block=26687699, at="2026-12-22T18:21:11Z")) for i in range(1, 11)]

        def reply(url, hosts, method, limit, body):
            items = []
            for req in json.loads(body):
                i, tx = req["id"], req["params"][0]
                item = dict(jsonrpc="2.0", id=i)
                if tx == facts[0]["ref"]:
                    item["error"] = dict(code=-32000, message="unavailable")
                else:
                    log = dict(RCPT["logs"][0], transactionHash=tx, logIndex=hex(i))
                    item["result"] = dict(RCPT, transactionHash=tx, logs=[log])
                items.append(item)
            return canonical(items), {}

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with (closing(connect(root)) as db, closing(ReceiptCache(root)) as cache,
                  patch("net._read", side_effect=reply)):
                publish(db, "trust", release("v1", *facts))
                with self.assertRaises(ReceiptFetchError):
                    reconcile(db, cache.fetch, 26688000)
            thaw(root / "next", freeze(root))
            attempted = []
            with closing(connect(root / "next")) as db:
                self.assertEqual(list(claims(db).values()), ["matched"] * 9)
                reconcile(db, lambda group: attempted.extend(group) or {}, 26688000)
            self.assertEqual(attempted, [facts[0]["ref"]])

    def test_fetch_exception_advances_only_checkpoint_and_rotates_the_failed_batch(self):
        import time

        from backfill import reconcile
        from chain import decode_log, insert_event, iso
        from distribution import approval, public_pointer
        from reference import package
        from run import SOURCES, sync
        from store import publish
        from test_chain import HASH, LOG, WHO
        from test_store import SAMPLE, release

        head = 26688000
        stamp = int(time.time()) - 120

        def rpc(node, method, args):
            if method == "eth_chainId":
                return "0x1"
            if method == "eth_getLogs":
                return []
            self.assertEqual(method, "eth_getBlockByNumber")
            return dict(number=hex(head) if args[0] == "finalized" else args[0],
                        timestamp=hex(stamp), hash=HASH)

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            root = folder / "source"
            batch = [dict(id=i, jsonrpc="2.0", result=None) for i in range(10)]
            batch[0] = dict(id=0, jsonrpc="2.0", error=dict(code=-32000, message="unavailable"))
            with (closing(connect(root)) as db, patch.dict(SOURCES, {}, clear=True),
                  patch("run.rpc", side_effect=rpc),
                  patch("net._read", return_value=(canonical(batch), {}))):
                init_chain(db)
                for source in ("ofac", "uksl", "aave", "erc7730"):
                    publish(db, source, release("v1", SAMPLE))
                claims = [dict(SAMPLE, chain="eip155:1", ref=f"0x{i:064x}", details={"block": 26687700+i})
                          for i in range(1, 12)]
                publish(db, "trust", release("v1", *claims))
                with db:
                    db.execute("INSERT INTO windows VALUES(?,?,?,?)", (26687000, head, HASH, iso(stamp)))
                    db.execute("INSERT INTO states VALUES(?,?,?,?,?,?)", ("USDT", WHO, head, 1, iso(stamp), HASH))
                    insert_event(db, decode_log(dict(LOG, blockTimestamp=hex(stamp-60))))
                report = sync(db, root)
                step = next(s for s in report["steps"] if s["name"] == "receipts")
                self.assertFalse(step["ok"])
                self.assertEqual(step["pending"], 11)
                self.assertIn("error", step)
            with patch("anchor.confirmed", return_value=(500, None)):
                package(folder, root, "12")
            doc = json.loads((folder / "new.json").read_bytes())
            self.assertIsNone(approval(doc, "12"))
            self.assertFalse(doc["anchor_due"])
            self.assertNotIn("membership", doc)
            for anchor in (None, {"source_block": head - 10}):
                active = dict(issuer_labels={"anchor": anchor}, generated="old")
                self.assertEqual(public_pointer(active, doc), dict(active, checkpoint=doc["checkpoint"]))
            target = folder / "restored"
            thaw(target, (folder / doc["checkpoint"]["file"]).read_bytes())
            attempted = []
            with closing(connect(target)) as db:
                reconcile(db, lambda group: attempted.extend(group) or {}, head, limit=10)
            self.assertEqual(attempted[0], claims[0]["ref"])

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
            {"error": "ValueError"},
            {"error": "ReceiptFetchError", "results": {"mismatch": 1}},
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
