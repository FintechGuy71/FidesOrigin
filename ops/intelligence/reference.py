"""Build the public evidence bundle and a portable, data-only resume point."""

import gzip
import io
import json
import os
import sys
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from anchor import inspect_anchor
from audit import audit
from backfill import ReceiptCache
from chain import init_chain
from distribution import check, sha, validate, verify_bytes
from issuer import project
from run import _assemble, exclusive, sync
from store import connect, encode

# No SQL, executable serialization, local files, addresses queried by visitors or watch lists.
TABLES = {
    "sources": "name,version,checked,ok,error,attempted",
    "versions": "source,version,published,url,meta,count,observed,checksum",
    "facts": "id,source,fingerprint,evidence,since,until,first_version,end_version",
    "windows": "lo,hi,hash,at",
    "events": "tx,idx,block,body",
    "states": "asset,address,block,restricted,at,hash",
    "matches": "tx,fingerprint,status",
    "receipts": "tx,payload",
}


def compressed(value):
    return gzip.compress(encode(value).encode(), compresslevel=6, mtime=0)


def membership(labels):
    # Keep the exact Merkle preimages stable across daily state rechecks.
    return compressed([
        [r["asset"], r["address"], r["tx"], r["idx"]] for r in labels
    ])


def freeze(root):
    records = {}
    with closing(connect(root)) as db, closing(ReceiptCache(root)) as receipts:
        for table, columns in TABLES.items():
            src = receipts.db if table == "receipts" else db
            records[table] = [
                tuple(r)
                for r in src.execute(f"SELECT {columns} FROM {table} ORDER BY rowid")
            ]
    return compressed(records)


def thaw(root, raw):
    check(not root.exists(), "require a new workspace")
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as decoded:
        body = json.loads(decoded.read(192 * 1024 * 1024))
        check(not decoded.read(1), "unbounded checkpoint")
    check(body.keys() == TABLES.keys(), "unknown data tables")
    with closing(connect(root)) as db, closing(ReceiptCache(root)) as receipts:
        init_chain(db)
        with db, receipts.db:
            for table, columns in TABLES.items():
                dest = receipts.db if table == "receipts" else db
                placeholders = ",".join("?" for _ in columns.split(","))
                dest.executemany(
                    f"INSERT INTO {table} ({columns}) VALUES ({placeholders})",
                    body[table],
                )


def check_issuer_steps(steps):
    by_name = {s["name"]: s for s in steps}
    # A bounded batch may leave historical claims queued. They remain explicitly
    # unverified in the viewer and never enter the issuer log or state calculation.
    receipts = by_name.get("receipts", {})
    incomplete_batch = (
        receipts.get("pending", 0) > 0
        and "updated" in receipts
        and "error" not in receipts
        and not receipts.get("results", {}).get("mismatch")
    )
    check(
        all(by_name.get(key, {}).get("ok") for key in ("follow", "states"))
        and (receipts.get("ok") or incomplete_batch),
        "issuer verification incomplete",
    )


def package(directory, root, run_id):
    report = json.loads((root / "latest.json").read_bytes())
    checks = audit(root)
    check_issuer_steps(report["steps"])
    with closing(connect(root)) as db:
        data = _assemble(db)
    data["generated"] = report["generated"]
    data["sources"] = report["sources"]
    # Only the validated release (never a local watch list or user query) can
    # propose a root. A new commitment is pending until two readers finalize it.
    try:
        summary, labels = project(data)
    except ValueError:
        # Independent evidence remains useful even when promotion is unavailable.
        # An omitted label set never requests an empty commitment.
        summary, due = None, False
        report["steps"].append(
            {"name": "issuer_labels", "ok": False, "error": "ineligible evidence"}
        )
    else:
        summary["anchor"], due = inspect_anchor(
            summary, datetime.now(UTC), datetime.fromisoformat(report["generated"])
        )
        data.update(issuer_labels=summary, labels=labels)
        if not summary["anchor"] and not due:
            report["steps"].append(
                {"name": "issuer_labels", "ok": False, "error": "settlement unverified"}
            )
    check(len(encode(data).encode()) <= 32 * 1024 * 1024, "viewer capacity exceeded")
    doc = {
        key: report[key]
        for key in ("generated", "sources", "totals", "coverage", "steps")
    }
    doc.update(
        schema=1,
        run_id=run_id,
        audit=checks,
        checkpoint={},
        transaction_authorized=False,
        issuer_labels=summary,
        issuer_probe=labels[0] if summary and labels else None,
        anchor_due=due,
        dual_state_reads=True,
    )
    assets = [
        (doc, "evidence", compressed(data)),
        (doc["checkpoint"], "checkpoint", freeze(root)),
    ]
    if summary and (summary["anchor"] or due):
        doc["membership"] = {}
        assets.append((doc["membership"], "membership", membership(labels)))
    for target, prefix, raw in assets:
        digest = sha(raw)
        name = f"{prefix}-{digest}.json.gz"
        (directory / name).write_bytes(raw)
        target.update(file=name, sha256=digest, size=len(raw))
    validate(doc, candidate=True)
    (directory / "new.json").write_text(encode(doc), encoding="utf-8")
    print(
        encode(
            {
                "generated": doc["generated"],
                "steps": doc["steps"],
                "issuer_labels": summary,
                "anchor_due": due,
                "size": doc["size"],
                "audit": checks,
                "coverage": doc["coverage"],
            }
        )
    )


def build(directory, refresh=False):
    pointer = json.loads((directory / "previous.json").read_bytes())
    # Match the checkpoint selected by restore, even before a rotation settles.
    prior = pointer.get("staged", pointer)
    raw = (directory / "restore.gz").read_bytes()
    verify_bytes(prior["checkpoint"], raw)
    root = directory / "workspace"
    thaw(root, raw)
    with exclusive(root), closing(connect(root)) as db:
        report = sync(
            db,
            root,
            force=refresh,
            recheck_all_states=prior.get("dual_state_reads") is not True,
        )
        print(encode(report["steps"]), flush=True)
        package(directory, root, os.environ["GITHUB_RUN_ID"])


if __name__ == "__main__":
    build(Path(sys.argv[1]), "--refresh" in sys.argv[2:])
