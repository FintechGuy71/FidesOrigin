"""Receipt-led history is sparse. Only the contiguous log reader advances coverage."""

import json
import sqlite3
import time
from collections import defaultdict
from urllib.error import HTTPError, URLError

from chain import PUBLIC, init_chain, insert_event, receipt_events
from net import ReceiptFetchError, TemporaryHTTPError, receipts
from store import encode


class ReceiptCache:
    def __init__(self, directory):
        self.db = sqlite3.connect(directory / "receipts.sqlite3", timeout=10)
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS receipts(tx TEXT PRIMARY KEY,payload TEXT NOT NULL)"
        )
        self.last = 0.0

    def lookup(self, tx):
        row = self.db.execute(
            "SELECT payload FROM receipts WHERE tx=?", (tx,)
        ).fetchone()
        if row:
            receipt = json.loads(row[0])
            if all(e["at"] for e in receipt_events(receipt, tx)):
                return receipt
        return None

    def fetch(self, group):
        result = {}
        for tx in group:
            receipt = self.lookup(tx)
            if receipt is not None:
                result[tx] = receipt
        missing = [tx for tx in group if tx not in result]
        if missing:
            time.sleep(max(0, 1 - (time.monotonic() - self.last)))
            self.last = time.monotonic()
            incomplete = False
            try:
                fetched = receipts(PUBLIC, missing)
            except ReceiptFetchError as exc:
                fetched = exc.partial
                incomplete = True
            except HTTPError:
                raise
            except (TemporaryHTTPError, TimeoutError, ConnectionError, URLError) as exc:
                raise ReceiptFetchError("receipt transport unavailable") from exc
            with self.db:
                for tx, receipt in fetched.items():
                    if not all(e["at"] for e in receipt_events(receipt, tx)):
                        continue
                    self.db.execute(
                        "INSERT OR REPLACE INTO receipts VALUES(?,?)",
                        (tx, encode(receipt)),
                    )
            result.update(fetched)
            if incomplete:
                raise ReceiptFetchError("incomplete receipt batch", result)
        return result

    def close(self):
        self.db.close()


def claims(db):
    return dict(
        db.execute("""SELECT fingerprint,status FROM matches
                               JOIN facts USING(fingerprint) WHERE until IS NULL""")
    )


def _same(fact, event):
    kind = {"reported_restricted": "restricted", "reported_released": "released"}[
        fact["label"]
    ]
    return (
        fact["asset"] == event["asset"]
        and fact["address"] == event["address"]
        and event["kind"] == kind
        and fact["details"]["block"] == event["block"]
        and fact["details"]["at"] == event["at"]
    )


def reconcile(db, fetch, finalized, limit=10000):
    init_chain(db)
    todo = defaultdict(list)
    for fingerprint, body in db.execute(
        """SELECT fingerprint,evidence FROM facts
        LEFT JOIN retry_queue ON retry_queue.tx=json_extract(evidence,'$.ref')
        WHERE source='trust' AND until IS NULL AND json_extract(evidence,'$.chain')='eip155:1'
        AND json_extract(evidence,'$.details.block')<=?
        AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.fingerprint=facts.fingerprint)
        ORDER BY attempt ASC, json_extract(evidence,'$.details.block') DESC LIMIT ?""",
        (finalized, limit),
    ):
        f = json.loads(body)
        if f["details"]["block"] <= finalized:
            todo[f["ref"]].append((fingerprint, f))
    keys = list(todo)
    count = 0
    for pos in range(0, len(keys), 10):
        group = keys[pos : pos + 10]
        with db:
            db.executemany(
                "INSERT OR REPLACE INTO retry_queue VALUES(?,?)",
                ((tx, time.time_ns()) for tx in group),
            )
        failure = None
        try:
            results = fetch(group)
        except ReceiptFetchError as exc:
            results = exc.partial
            failure = exc
        with db:
            for tx in group:
                if tx not in results:
                    continue
                events = receipt_events(results[tx], tx)
                if any(e["block"] > finalized or not e["at"] for e in events):
                    continue
                for event in events:
                    insert_event(db, event)
                db.execute("DELETE FROM retry_queue WHERE tx=?", (tx,))
                for fingerprint, report in todo[tx]:
                    status = (
                        "matched"
                        if any(_same(report, e) for e in events)
                        else "mismatch"
                    )
                    db.execute(
                        "INSERT INTO matches VALUES (?,?,?)", (tx, fingerprint, status)
                    )
                    count += 1
        # Save independently verified siblings first. Keep the failed group
        # visible to the scheduler and stop this round without signing.
        if failure is not None:
            raise failure
    return count
