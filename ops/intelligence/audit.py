"""Recompute counts and receipt matches from the local files, without network access."""

import hashlib
import json
import sqlite3
import sys
from collections import Counter, defaultdict
from contextlib import closing
from pathlib import Path

from backfill import _same
from chain import receipt_events, require
from store import digest, encode


def _read(path):
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    db.execute("BEGIN")
    require(
        db.execute("PRAGMA quick_check").fetchone()[0] == "ok",
        "SQLite integrity failed",
    )
    return db


def _facts(db, report):
    require(
        not db.execute("PRAGMA foreign_key_check").fetchall(),
        "broken version reference",
    )
    keys: dict[str, list[str]] = defaultdict(list)
    members: dict[str, set[str]] = defaultdict(set)
    checks = {}
    active = {
        r["name"]: r["version"] for r in db.execute("SELECT name,version FROM sources")
    }
    require(
        active == {s["name"]: s["version"] for s in report["sources"]},
        "out-of-date source versions",
    )
    for row in db.execute("SELECT * FROM facts"):
        require(digest(row["evidence"]) == row["fingerprint"], "changed evidence")
        if row["until"]:
            require(
                row["end_version"]
                and row["until"] >= row["since"]
                and db.execute(
                    "SELECT 1 FROM versions WHERE source=? AND version=?",
                    (row["source"], row["end_version"]),
                ).fetchone(),
                "bad withdrawal",
            )
            continue
        fact = json.loads(row["evidence"])
        source = row["source"]
        keys[source].append(row["fingerprint"])
        if source == "ofac":
            members[fact["entity"]].add(fact["chain"])
        if source == "trust" and fact["chain"] == "eip155:1":
            checks[row["fingerprint"]] = fact
    for state in report["sources"]:
        source = state["name"]
        if source == "ethereum" or not state["version"]:
            continue
        version = db.execute(
            "SELECT * FROM versions WHERE source=? AND version=?",
            (source, state["version"]),
        ).fetchone()
        require(
            version
            and version["count"] == len(keys[source]) == state["count"]
            and version["checksum"] == digest("".join(sorted(keys[source]))),
            "active version does not reconcile",
        )
    count = sum(map(len, keys.values()))
    require(count and count == report["totals"]["facts"], "empty or incomplete export")
    return {
        "verified_facts": count,
        "ofac_subjects": len(members),
        "ofac_multiple_resolved_chains": sum(
            len(s - {"evm"}) > 1 for s in members.values()
        ),
        "ofac_btc_tron": sum({"bitcoin", "tron"} <= s for s in members.values()),
    }, checks


def _events(db, root, report, checks):
    records = {}
    latest = {}
    for row in db.execute("SELECT * FROM events ORDER BY block,idx"):
        event = json.loads(row["body"])
        require(
            (event["tx"], event["idx"], event["block"])
            == (row["tx"], row["idx"], row["block"]),
            "bad event index",
        )
        records[(event["tx"], event["idx"])] = event
        if event["kind"] != "destroyed":
            latest[(event["asset"], event["address"])] = event
    require(len(records) == report["totals"]["issuer_events"], "wrong event total")
    matches: Counter[str] = Counter()
    if checks:
        with closing(_read(root / "receipts.sqlite3")) as cache:
            for claim in db.execute("SELECT * FROM matches"):
                if claim["fingerprint"] not in checks:
                    continue
                fact = checks[claim["fingerprint"]]
                tx = claim["tx"]
                raw = cache.execute(
                    "SELECT payload FROM receipts WHERE tx=?", (tx,)
                ).fetchone()
                require(raw and fact["ref"] == tx, "missing cached receipt")
                decoded = receipt_events(json.loads(raw[0]), tx)
                for event in decoded:
                    require(
                        records.get((tx, event["idx"])) == event,
                        "receipt disagrees with event",
                    )
                match = any(_same(fact, e) for e in decoded)
                require(
                    match == (claim["status"] == "matched"),
                    "incorrect receipt classification",
                )
                matches[claim["status"]] += 1
    states = db.execute("SELECT * FROM states").fetchall()
    require(len(states) == report["totals"]["states"], "wrong state count")
    conflicts = 0
    for item in states:
        require(
            db.execute(
                "SELECT 1 FROM windows WHERE hi=? AND hash=?",
                (item["block"], item["hash"]),
            ).fetchone(),
            "state lacks anchor",
        )
        event = latest.get((item["asset"], item["address"]))
        if event and event["block"] <= item["block"]:
            conflicts += int(
                (event["kind"] == "restricted") != bool(item["restricted"])
            )
    return {
        "receipts": dict(matches),
        "unverified_mainnet_claims": len(checks) - sum(matches.values()),
        "events": len(records),
        "state_reads": len(states),
        "state_differences": conflicts,
        "missing_state_reads": len(
            set(latest) - {(s["asset"], s["address"]) for s in states}
        ),
    }


def audit(root):
    report = json.loads((root / "latest.json").read_text(encoding="utf-8"))
    with (root / "index.html").open("rb") as stream:
        require(
            hashlib.file_digest(stream, "sha256").hexdigest() == report["html_sha256"],
            "changed HTML",
        )
    with closing(_read(root / "intelligence.sqlite3")) as db:
        facts, checks = _facts(db, report)
        return {
            "generated": report["generated"],
            "html_sha256": report["html_sha256"],
            **facts,
            **_events(db, root, report, checks),
            "unavailable_sources": [
                s["name"] for s in report["sources"] if not s["ok"]
            ],
        }


if __name__ == "__main__":
    print(encode(audit(Path(sys.argv[1]))))
