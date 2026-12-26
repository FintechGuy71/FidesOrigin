"""Build the public evidence bundle and a portable, data-only resume point."""

import gzip
import io
import json
import os
import sys
from contextlib import closing
from pathlib import Path

from audit import audit
from backfill import ReceiptCache
from chain import init_chain
from distribution import check, sha, validate, verify_bytes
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
    )
    for target, prefix, raw in (
        (doc, "evidence", compressed(data)),
        (doc["checkpoint"], "checkpoint", freeze(root)),
    ):
        digest = sha(raw)
        name = f"{prefix}-{digest}.json.gz"
        (directory / name).write_bytes(raw)
        target.update(file=name, sha256=digest, size=len(raw))
    validate(doc)
    (directory / "new.json").write_text(encode(doc), encoding="utf-8")
    print(
        encode(
            {
                "generated": doc["generated"],
                "steps": doc["steps"],
                "size": doc["size"],
                "audit": checks,
                "coverage": doc["coverage"],
            }
        )
    )


def build(directory, refresh=False):
    prior = json.loads((directory / "previous.json").read_bytes())
    raw = (directory / "restore.gz").read_bytes()
    verify_bytes(prior["checkpoint"], raw)
    root = directory / "workspace"
    thaw(root, raw)
    with exclusive(root), closing(connect(root)) as db:
        report = sync(db, root, force=refresh)
        print(encode(report["steps"]), flush=True)
        package(directory, root, os.environ["GITHUB_RUN_ID"])


if __name__ == "__main__":
    build(Path(sys.argv[1]), "--refresh" in sys.argv[2:])
