"""Scope verified issuer restrictions to an asset on Ethereum mainnet."""

import re
from collections import Counter
from datetime import datetime, timedelta
from hashlib import sha256

CHAIN = "eip155:1"
LEAF = b"\x00FidesOrigin:issuer:v1:eip155:1:"
MAX_AGE = timedelta(hours=3)
STATE_AGE = timedelta(hours=27)
ZERO = "0x" + "0" * 40


def _require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _leaf(label):
    return sha256(
        LEAF
        + label["asset"].encode("ascii")
        + bytes.fromhex(label["address"][2:])
        + bytes.fromhex(label["tx"][2:])
        + label["idx"].to_bytes(4, "big")
    ).digest()


def _root(labels):
    level = [_leaf(label) for label in labels]
    while len(level) > 1:
        pairs = zip(level[::2], level[1::2])
        parents = [sha256(b"\x01" + min(a, b) + max(a, b)).digest() for a, b in pairs]
        if len(level) % 2:
            parents.append(level[-1])
        level = parents
    return "0x" + (level[0] if level else bytes(32)).hex()


def _timestamp(value):
    _require(isinstance(value, str) and value.endswith("Z"), "expected UTC timestamp")
    return datetime.fromisoformat(value)


def _hash(value):
    return (
        isinstance(value, str)
        and re.fullmatch("0x[0-9a-f]{64}", value)
        and int(value, 16) != 0
    )


def _key(row):
    asset, address = row["asset"], row["address"]
    _require(
        row.get("chain", CHAIN) == CHAIN and asset in ("USDT", "USDC"),
        "wrong asset or chain",
    )
    _require(
        re.fullmatch("0x[0-9a-f]{40}", address)
        and (address != ZERO or row.get("kind") == "destroyed"),
        "invalid issuer address",
    )
    return asset, address


def _coverage(coverage):
    segments = coverage["segments"]
    end = coverage["end"]
    _require(
        segments
        and type(end) is int
        and coverage["head"] == end
        and segments[0][0] == coverage["start"]
        and segments[-1][1] == end,
        "inconsistent coverage",
    )
    prior = 0
    for lo, hi in segments:
        _require(
            type(lo) is int and type(hi) is int and prior < lo <= hi,
            "invalid block span",
        )
        prior = hi
    return segments[-1][0], end


def _anchor(row, field, anchors, end):
    block, digest, at = row["block"], row[field], row["at"]
    _require(type(block) is int and 0 < block <= end and _hash(digest), "invalid block")
    _require(_timestamp(at) <= _timestamp(anchors[end][1]), "timestamp after finality")
    _require(
        anchors.setdefault(block, (digest, at)) == (digest, at), "conflicting block"
    )


def _matched_claims(facts):
    labels = {"reported_restricted": "restricted", "reported_released": "released"}
    claims = set()
    for fact in facts:
        if (
            fact["source"] == "trust"
            and fact["chain"] == CHAIN
            and fact["until"] is None
            and fact["label"] in labels
            and fact["details"].get("check") == "matched"
        ):
            details = fact["details"]
            claims.add(
                (
                    _key(fact),
                    fact["ref"],
                    details["block"],
                    details["at"],
                    labels[fact["label"]],
                )
            )
    return claims


def _latest(events, anchors, end):
    latest, decisions = {}, {}
    positions = set()
    receipts = set()
    for e in sorted(events, key=lambda row: (row["block"], row["idx"])):
        key = _key(e)
        _anchor(e, "block_hash", anchors, end)
        _require(
            e["kind"] in ("released", "restricted")
            or (e["asset"] == "USDT" and e["kind"] == "destroyed"),
            "unknown issuer event",
        )
        idx = e["idx"]
        _require(
            type(idx) is int and 0 <= idx < 2**32 and _hash(e["tx"]),
            "invalid receipt reference",
        )
        position, receipt = (e["block"], idx), (e["tx"], idx)
        _require(
            position not in positions and receipt not in receipts,
            "duplicate issuer event",
        )
        positions.add(position)
        receipts.add(receipt)
        latest[key] = e
        if e["kind"] != "destroyed":
            decisions[key] = e
    return latest, decisions


def _sources(data):
    _require(
        all(
            isinstance(data[k], list)
            for k in ("events", "statuses", "sources", "facts")
        ),
        "incomplete issuer evidence",
    )
    sources = {s["name"]: s for s in data["sources"]}
    _require(len(sources) == len(data["sources"]), "duplicate source")
    chain = sources["ethereum"]
    _require(
        chain["ok"] is True and _hash(chain["version"]), "issuer source unavailable"
    )
    meta = chain.get("meta", {})
    _require(
        ("count" not in chain or chain["count"] == len(data["events"]))
        and ("statuses" not in meta or meta["statuses"] == len(data["statuses"])),
        "issuer counts disagree",
    )
    checks = meta.get("checks", {})
    _require(
        all(checks.get(k, True) is True for k in ("follow", "states")),
        "issuer checks failed",
    )
    return sources


def _project(data):
    sources = _sources(data)
    coverage = data["coverage"]
    lower, end = _coverage(coverage)
    generated = _timestamp(data["generated"])
    head = _timestamp(coverage["latest"])
    _require(head <= generated, "future chain head")
    expires = min(generated + MAX_AGE, head + MAX_AGE)
    anchors = {end: (sources["ethereum"]["version"], coverage["latest"])}
    latest, decisions = _latest(data["events"], anchors, end)
    states = {}
    for state in data["statuses"]:
        key = _key(state)
        _require(key in latest and key not in states, "orphan or duplicate status")
        _anchor(state, "hash", anchors, end)
        _require(
            type(state["restricted"]) is bool
            and state["block"] >= max(lower, latest[key]["block"])
            and _timestamp(state["at"]) >= _timestamp(latest[key]["at"]),
            "unconfirmed state",
        )
        states[key] = state
        expires = min(expires, _timestamp(state["at"]) + STATE_AGE)
    _require(expires > generated, "issuer evidence expired")
    _require(set(states) == {k for k in latest if k[1] != ZERO}, "missing state")
    claims = _matched_claims(data["facts"])
    labels = []
    for key, e in sorted(decisions.items()):
        if e["block"] < lower:
            claim = (key, e["tx"], e["block"], e["at"], e["kind"])
            _require(
                sources.get("trust", {}).get("ok") is True and claim in claims,
                "unverified historical event",
            )
        state = states[key]
        _require(
            state["restricted"] == (e["kind"] == "restricted"),
            "contradictory issuer evidence",
        )
        if state["restricted"]:
            label = {k: e[k] for k in ("asset", "address", "tx", "idx", "block")}
            label["state_block"] = state["block"]
            labels.append(label)
    totals = Counter(r["asset"] for r in labels)
    return {
        "schema": 1,
        "chain": CHAIN,
        "active": len(labels),
        "addresses": len({r["address"] for r in labels}),
        "usdt": totals["USDT"],
        "usdc": totals["USDC"],
        "root": _root(labels),
        "as_of_block": coverage["end"],
        "expires_at": expires.isoformat(timespec="seconds").replace("+00:00", "Z"),
    }, labels


def project(data):
    """Derive an entire verified release or raise. Invalid data cannot revoke a label."""
    try:
        return _project(data)
    except (KeyError, IndexError, TypeError, AttributeError, OverflowError) as exc:
        raise ValueError("invalid issuer evidence") from exc
