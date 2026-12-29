"""FidesOrigin local off-chain intelligence CLI. Never loads .env or production clients."""

import argparse
import json
import os
import sys
from collections import Counter
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path

from audit import audit
from backfill import ReceiptCache, claims, reconcile
from chain import PUBLIC, evidence, fill_history, follow, verify_states
from contracts import aave, erc7730
from net import get, rpc
from official import ofac, uksl
from store import connect, digest, encode, mark_failed, publish, snapshot
from trust import trust

SOURCES = {"ofac": ofac, "uksl": uksl, "erc7730": erc7730, "aave": aave, "trust": trust}


@contextmanager
def exclusive(root):
    root.mkdir(parents=True, exist_ok=True)
    with (root / "sync.lock").open("a+b") as lock:
        try:
            if sys.platform == "win32":
                import msvcrt

                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise BlockingIOError("sync already running") from exc
        yield


def refresh(db, name, fetch, force=False):
    state = db.execute("SELECT * FROM sources WHERE name=?", (name,)).fetchone()
    if not force and state and not state["ok"]:
        wait = (
            datetime.now(UTC) - datetime.fromisoformat(state["attempted"])
        ).total_seconds()
        if 0 <= wait < 3600:
            return {"name": name, "ok": False, "skipped": True, "retry": "within 1h"}
    if not force and state and state["ok"]:
        age = (
            datetime.now(UTC) - datetime.fromisoformat(state["checked"])
        ).total_seconds()
        if 0 <= age < 86400:
            return {"name": name, "ok": True, "skipped": True}
    try:
        previous = state["version"] if state and not force else None
        release = (
            fetch(get, previous_version=previous) if name != "trust" else fetch(get)
        )
        added, ended = publish(db, name, release)
        return {"name": name, "ok": True, "added": added, "withdrawn": ended}
    except Exception as exc:  # noqa: BLE001 - isolate each external feed, record class only
        error = _error(exc)
        mark_failed(db, name, error)
        return {"name": name, "ok": False, "error": error}


def _assemble(db):
    data = snapshot(db)
    data.update(evidence(db))
    checks = dict(db.execute("SELECT fingerprint,status FROM matches"))
    counts: Counter[str] = Counter()
    for fact in data["facts"]:
        if fact["source"] == "trust" and fact["chain"] == "eip155:1":
            status = checks.get(fact["fingerprint"], "unverified")
            fact["details"]["check"] = status
            if not fact["until"]:
                counts[status] += 1
        del fact["fingerprint"]
    for state in data["sources"]:
        if state["name"] == "trust":
            state["meta"]["ethereum_receipts"] = dict(counts)
        if state["name"] == "ethereum":
            state.update(
                url=PUBLIC,
                published=data["coverage"]["latest"],
                count=len(data["events"]),
                meta={
                    "statuses": len(data["statuses"]),
                    "scope": "Ethereum USDT / USDC",
                },
            )
    return data


def _save(path, text):
    tmp = path.with_suffix(path.suffix + ".part")
    with tmp.open("w", encoding="utf-8", newline="\n") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def export(db, root, steps):
    data = _assemble(db)
    for state in data["sources"]:
        if state["name"] == "ethereum":
            state["meta"]["checks"] = {
                s["name"]: s["ok"] for s in steps if s["name"] not in SOURCES
            }
    template = Path(__file__).with_name("viewer.html").read_text(encoding="utf-8")
    marker = "/*__PAYLOAD__*/null"
    if template.count(marker) != 1:
        raise ValueError("invalid viewer template")
    payload = encode(data).replace("<", "\\u003c")
    html = template.replace(marker, payload)
    active = [f for f in data["facts"] if not f["until"]]
    report = {k: data[k] for k in ("generated", "sources", "coverage")}
    report.update(
        steps=steps,
        html_sha256=digest(html),
        totals={
            "facts": len(active),
            "retired": len(data["facts"]) - len(active),
            "chain_addresses": len(
                {(f["chain"], f["address"]) for f in active}
                | {("eip155:1", e["address"]) for e in data["events"]}
            ),
            "issuer_events": len(data["events"]),
            "states": len(data["statuses"]),
            "events_by_type": dict(
                Counter(e["asset"] + "_" + e["kind"] for e in data["events"])
            ),
        },
    )
    _save(root / "index.html", html)
    _save(root / "latest.json", json.dumps(report, ensure_ascii=False, indent=2))
    return report


def lookup(db, chain, address):
    if (
        chain.startswith("eip155:")
        or chain == "evm"
        or (chain == "bitcoin" and address.startswith("BC1"))
    ):
        address = address.lower()
    result = _assemble(db)
    result["facts"] = [
        f for f in result["facts"] if (f["chain"], f["address"]) == (chain, address)
    ]
    for name in ("events", "statuses"):
        result[name] = [
            r for r in result[name] if chain == "eip155:1" and r["address"] == address
        ]
    result["transaction_authorized"] = False
    return result


def _error(exc):
    # Never persist raw request URLs, response bodies, signed redirects or identifiers.
    code = str(exc).split(" ", 2)
    return (
        "HTTP " + code[1]
        if len(code) == 3 and code[0] == "HTTP" and code[1].isdigit()
        else type(exc).__name__
    )


def _stage(name, operation):
    try:
        return {"name": name, "ok": True, "updated": operation()}
    except Exception as exc:  # noqa: BLE001 - a failed upstream must not suppress independent checks
        return {"name": name, "ok": False, "error": _error(exc)}


def sync(db, root, force=False, *, recheck_all_states=False):
    steps = [refresh(db, name, loader, force) for name, loader in SOURCES.items()]
    follow_step = _stage("follow", lambda: follow(db, rpc))
    steps.append(follow_step)
    if not follow_step["ok"]:
        mark_failed(db, "ethereum", follow_step["error"])
    else:
        head = evidence(db)["coverage"]["end"]

        def load_history():
            with closing(ReceiptCache(root)) as cache:
                return reconcile(db, cache.fetch, head, limit=5000 if force else 150)

        receipts_step = _stage("receipts", load_history)
        checks = Counter(claims(db).values())
        receipts_step["results"] = dict(checks)
        # Count the same active claims as the audit, including hints above the
        # finalized head. Only reconcile() is restricted to finalized receipts.
        pending, waiting = db.execute(
            """SELECT count(*), count(*) FILTER (WHERE json_extract(evidence,'$.details.block')>?)
               FROM facts WHERE source='trust' AND until IS NULL
               AND json_extract(evidence,'$.chain')='eip155:1'
               AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.fingerprint=facts.fingerprint)""",
            (head,),
        ).fetchone()
        receipts_step.update(pending=pending, awaiting_finality=waiting)
        if receipts_step["pending"] or checks["mismatch"]:
            receipts_step["ok"] = False
        steps.append(receipts_step)

        def extend_archive():
            with closing(ReceiptCache(root)) as cache:
                return fill_history(db, rpc, 12, cache.lookup)

        steps.append(_stage("historical_blocks", extend_archive))
        states_step = _stage(
            "states", lambda: verify_states(db, rpc, force=recheck_all_states)
        )
        steps.append(states_step)
        if not states_step["ok"]:
            mark_failed(db, "ethereum", states_step["error"])
    report = export(db, root, steps)
    validation = audit(root)
    _save(root / "audit.json", json.dumps(validation, indent=2))
    with (root / "runs.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(
            encode(
                {k: report[k] for k in ("generated", "steps", "totals", "html_sha256")}
            )
            + "\n"
        )
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("sync", "query", "export"))
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="check all feeds and process the initial receipt backlog",
    )
    parser.add_argument("--chain")
    parser.add_argument("--address")
    args = parser.parse_args()
    if args.command == "query" and (not args.chain or not args.address):
        parser.error("query needs --chain and --address")
    root = args.data.resolve()
    if root.is_relative_to(Path(__file__).resolve().parents[2]):
        parser.error("store snapshots outside the source checkout")
    with exclusive(root), closing(connect(root)) as db:
        if args.command == "query":
            result = lookup(db, args.chain, args.address)
        elif args.command == "export":
            result = export(db, root, [])
            _save(root / "audit.json", json.dumps(audit(root), indent=2))
        else:
            result = sync(db, root, args.refresh)
        if sys.stdout is not None:
            summary = (
                result
                if args.command == "query"
                else {k: result[k] for k in ("steps", "totals", "coverage")}
            )
            print(json.dumps(summary))
        if any(not step["ok"] for step in result.get("steps", [])):
            return 2
        return 0


if __name__ == "__main__":
    sys.exit(main())
