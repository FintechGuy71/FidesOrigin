"""Ethereum-only issuer facts. Only exact contract, event ABI and receipt matches."""

import json
import re
import time
from datetime import UTC, datetime

from eth_abi import decode as abi_decode
from eth_abi import encode as abi_encode
from eth_utils import keccak
from net import MissingRPCResult, PrunedHistory
from store import encode, mark_ok, now

PUBLIC = "https://ethereum-rpc.publicnode.com"
SECOND = "https://eth.drpc.org"
ZERO_ADDRESS = "0x" + "0" * 40
CONTRACTS = {
    "USDT": "0xdac17f958d2ee523a2206206994597c13d831ec7",
    "USDC": "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
}
TOPICS = {
    "0x" + keccak(text=signature).hex(): (token, kind)
    for signature, token, kind in [
        ("AddedBlackList(address)", "USDT", "restricted"),
        ("RemovedBlackList(address)", "USDT", "released"),
        ("DestroyedBlackFunds(address,uint256)", "USDT", "destroyed"),
        ("Blacklisted(address)", "USDC", "restricted"),
        ("UnBlacklisted(address)", "USDC", "released"),
    ]
}


def require(test, message):
    if not test:
        raise ValueError(message)


def number(value):
    require(
        isinstance(value, str) and re.fullmatch("0x[0-9a-f]{1,14}", value),
        "invalid quantity",
    )
    return int(value, 16)


def full_hash(value):
    return (
        isinstance(value, str)
        and re.fullmatch("0x[0-9a-f]{64}", value)
        and int(value, 16) != 0
    )


def iso(t):
    return (
        datetime.fromtimestamp(t, UTC)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


def decode_log(log):
    topics = log["topics"]
    token, kind = TOPICS[topics[0]]
    require(
        log["address"].lower() == CONTRACTS[token] and log.get("removed") is False,
        "wrong issuer or removed event",
    )
    data = log["data"]
    if token == "USDC":
        require(len(topics) == 2 and data == "0x", "unexpected indexed USDC log")
        word = topics[1]
    else:
        size = 128 if kind == "destroyed" else 64
        require(
            len(topics) == 1 and re.fullmatch(r"0x[0-9a-f]{" + str(size) + "}", data),
            "unexpected USDT log data",
        )
        word = data[:66]
    # USDT has emitted DestroyedBlackFunds for address(0), e.g. block 25,594,383.
    address = "0x" + word[-40:]
    require(
        re.fullmatch(r"0x0{24}[0-9a-f]{40}", word)
        and (kind == "destroyed" or address != ZERO_ADDRESS),
        "invalid issuer subject",
    )
    require(
        full_hash(log["transactionHash"]) and full_hash(log["blockHash"]),
        "bad event hash",
    )
    return {
        "asset": token,
        "kind": kind,
        "address": address,
        "block": number(log["blockNumber"]),
        "idx": number(log["logIndex"]),
        "tx": log["transactionHash"],
        "block_hash": log["blockHash"],
        "at": iso(number(log["blockTimestamp"])) if log.get("blockTimestamp") else "",
    }


def receipt_events(receipt, tx):
    require(
        receipt["transactionHash"] == tx and receipt["status"] == "0x1",
        "unconfirmed transaction",
    )
    events = []
    for log in receipt["logs"]:
        if (
            log["address"].lower() not in CONTRACTS.values()
            or not log["topics"]
            or log["topics"][0] not in TOPICS
        ):
            continue
        require(
            log["transactionHash"] == tx
            and log["blockHash"] == receipt["blockHash"]
            and log["blockNumber"] == receipt["blockNumber"],
            "inconsistent receipt",
        )
        events.append(decode_log(log))
    return events


HISTORY_START = 4_600_000
RECENT = 8500


def init_chain(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS windows (
            lo INTEGER NOT NULL, hi INTEGER PRIMARY KEY, hash TEXT NOT NULL, at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS events (
            tx TEXT NOT NULL, idx INTEGER NOT NULL, block INTEGER NOT NULL,
            body TEXT NOT NULL, PRIMARY KEY(tx,idx), UNIQUE(block,idx)
        );
        CREATE TABLE IF NOT EXISTS states (
            asset TEXT NOT NULL, address TEXT NOT NULL, block INTEGER NOT NULL, restricted INTEGER NOT NULL,
            at TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(asset,address)
        );
        CREATE TABLE IF NOT EXISTS matches (
            tx TEXT NOT NULL, fingerprint TEXT NOT NULL PRIMARY KEY, status TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS retry_queue (
            tx TEXT PRIMARY KEY, attempt INTEGER NOT NULL
        );
    """)


def evidence(db):
    init_chain(db)
    parts: list[list[int]] = []
    at = ""
    for row in db.execute("SELECT * FROM windows ORDER BY lo"):
        if parts and row["lo"] <= parts[-1][1] + 1:
            parts[-1][1] = max(parts[-1][1], row["hi"])
        else:
            parts.append([row["lo"], row["hi"]])
        at = row["at"]
    end = parts[-1][1] if parts else 0
    coverage = {
        "start": parts[0][0] if parts else 0,
        "end": end,
        "head": end,
        "latest": at,
        "complete": len(parts) == 1 and parts[0][0] <= HISTORY_START,
        "segments": parts,
    }
    events = [
        json.loads(r[0])
        for r in db.execute("SELECT body FROM events ORDER BY block DESC, idx DESC")
    ]
    states = [
        dict(r, restricted=bool(r["restricted"]))
        for r in db.execute("SELECT * FROM states ORDER BY asset,address")
    ]
    return {"coverage": coverage, "events": events, "statuses": states}


def insert_event(db, event):
    body = encode(event)
    prior = db.execute(
        "SELECT body FROM events WHERE tx=? AND idx=?", (event["tx"], event["idx"])
    ).fetchone()
    if prior:
        require(prior[0] == body, "event changed at same log")
    else:
        db.execute(
            "INSERT INTO events VALUES (?,?,?,?)",
            (event["tx"], event["idx"], event["block"], body),
        )


def anchored_head(read, clock):
    for host in (PUBLIC, SECOND):
        require(read(host, "eth_chainId", []) == "0x1", "wrong network")
    first = read(PUBLIC, "eth_getBlockByNumber", ["finalized", False])
    h = number(first["number"])
    t = number(first["timestamp"])
    require(
        h > HISTORY_START and full_hash(first["hash"]) and 0 <= clock - t <= 7200,
        "stale or invalid finality",
    )
    other = read(SECOND, "eth_getBlockByNumber", ["finalized", False])
    require(number(other["number"]) >= h, "secondary node not finalized")
    if other["number"] != first["number"]:
        other = read(SECOND, "eth_getBlockByNumber", [hex(h), False])
    require(
        all(first[k] == other[k] for k in ("hash", "number", "timestamp")),
        "inconsistent finality",
    )
    return h, first["hash"], iso(t)


def _independent_receipt(read, node, tx, cached_receipt):
    # ReceiptCache comes from PUBLIC. Never pair it with that same node's logs.
    if node != PUBLIC and cached_receipt:
        saved = cached_receipt(tx)
        if saved is not None:
            return saved
    if node == PUBLIC:
        return read(SECOND, "eth_getTransactionReceipt", [tx])
    # Keep the original logs even when all independent receipts are missing.
    for peer in (PUBLIC, SECOND, HISTORICAL, ARCHIVE_BACKUP):
        if peer == node:
            continue
        try:
            return read(peer, "eth_getTransactionReceipt", [tx])
        except (PrunedHistory, MissingRPCResult):
            continue
    raise MissingRPCResult("independent archive receipt unavailable")


def read_range(read, node, start, end, cached_receipt=None):
    logs = read(
        node,
        "eth_getLogs",
        [
            {
                "address": list(CONTRACTS.values()),
                "topics": [list(TOPICS)],
                "fromBlock": hex(start),
                "toBlock": hex(end),
            }
        ],
    )
    require(
        isinstance(logs, list) and len(logs) < 1000, "incomplete or oversized range"
    )
    results = {}
    for log in logs:
        event = decode_log(log)
        require(start <= event["block"] <= end, "log outside requested blocks")
        key = event["tx"], event["idx"]
        require(key not in results, "duplicate log in range")
        results[key] = event
    checked = {}
    for tx, idx in results:
        if tx not in checked:
            receipt = _independent_receipt(read, node, tx, cached_receipt)
            checked[tx] = receipt_events(receipt, tx)
        for verified in checked[tx]:
            key = verified["tx"], verified["idx"]
            require(key in results, "receipt has extra issuer events")
            event = results[key]
            if not event["at"]:
                event["at"] = verified["at"]
            if not verified["at"]:
                verified["at"] = event["at"]
            require(event == verified, "receipt contradicts primary logs")
            if not event["at"]:
                header = read(
                    node, "eth_getBlockByNumber", [hex(event["block"]), False]
                )
                require(header["hash"] == event["block_hash"], "wrong event block")
                event["at"] = iso(number(header["timestamp"]))
        require(
            any(item["idx"] == idx for item in checked[tx]), "missing issuer receipt"
        )
    return list(results.values())


def follow(db, read, clock=None):
    init_chain(db)
    end, anchor, stamp = anchored_head(read, time.time() if clock is None else clock)
    prior = db.execute("SELECT * FROM windows ORDER BY hi DESC LIMIT 1").fetchone()
    if prior:
        require(prior["hi"] <= end, "head rollback")
        block = read(PUBLIC, "eth_getBlockByNumber", [hex(prior["hi"]), False])
        require(block["hash"] == prior["hash"], "prior anchor changed")
    start = max(end - RECENT + 1, prior["hi"] + 1 if prior else HISTORY_START)
    events = read_range(read, PUBLIC, start, end) if start <= end else []
    with db:
        for event in events:
            insert_event(db, event)
        if start <= end:
            db.execute(
                "INSERT INTO windows VALUES(?,?,?,?)", (start, end, anchor, stamp)
            )
        mark_ok(db, "ethereum", anchor, now())
    return len(events)


MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11"
SELECTORS = {"USDT": "e47d6060", "USDC": "fe575a87"}


def _read_states(read, pairs, height):
    calls = [
        (
            CONTRACTS[token],
            False,
            bytes.fromhex(SELECTORS[token] + "0" * 24 + address[2:]),
        )
        for token, address in pairs
    ]
    payload = bytes.fromhex("82ad56cb") + abi_encode(
        ["(address,bool,bytes)[]"], [calls]
    )
    params = [{"to": MULTICALL, "data": "0x" + payload.hex()}, hex(height)]
    raw = read(PUBLIC, "eth_call", params)
    (results,) = abi_decode(["(bool,bytes)[]"], bytes.fromhex(raw.removeprefix("0x")))
    require(
        len(results) == len(pairs)
        and all(ok and len(data) == 32 for ok, data in results),
        "incomplete issuer state response",
    )
    # Both nodes execute every call at the same finalized height. A disagreement
    # anywhere in the ABI response invalidates the whole refresh before commit.
    peer = read(SECOND, "eth_call", params)
    require(peer == raw, "independent state read disagrees")
    return [abi_decode(["bool"], data)[0] for _, data in results]


def verify_states(db, read, force=False):
    # Query public issuer subjects only. No watchlists or private query addresses leave this machine.
    info = evidence(db)
    window = db.execute("SELECT * FROM windows ORDER BY hi DESC LIMIT 1").fetchone()
    require(window, "need an anchored head")
    height = window["hi"]
    lower = info["coverage"]["segments"][-1][0]
    prior = {(s["asset"], s["address"]): s["block"] for s in info["statuses"]}
    pairs = sorted(
        {
            (e["asset"], e["address"])
            for e in info["events"]
            if e["address"] != ZERO_ADDRESS
            and (
                force
                or prior.get((e["asset"], e["address"]), 0)
                < max(e["block"], lower, height - 6800)
            )
        }
    )
    if not pairs:
        return 0
    rows: list[tuple] = []
    for start in range(0, len(pairs), 96):
        batch = pairs[start : start + 96]
        values = _read_states(read, batch, height)
        rows.extend(
            (asset, address, height, int(value), window["at"], window["hash"])
            for (asset, address), value in zip(batch, values, strict=True)
        )
    for node in (PUBLIC, SECOND):
        header = read(node, "eth_getBlockByNumber", [hex(height), False])
        require(header["hash"] == window["hash"], "state anchor changed")
    with db:
        db.executemany("INSERT OR REPLACE INTO states VALUES(?,?,?,?,?,?)", rows)
    return len(rows)


HISTORICAL = "https://rpc.flashbots.net"
ARCHIVE_BACKUP = "https://ethereum.public.blockpi.network/v1/rpc/public"


class ArchiveLogsUnavailable(LookupError):
    """Only a missing log response can cause a change of log source."""


def fill_history(db, read, budget, cached_receipt=None):
    """Close downtime gaps before extending contiguous history. Commit one window at a time."""

    checked_backup = False

    def checked_read(node, method, args):
        nonlocal checked_backup
        if node == ARCHIVE_BACKUP and not checked_backup:
            require(read(node, "eth_chainId", []) == "0x1", "wrong archive network")
            checked_backup = True
        return read(node, method, args)

    def archive(node, method, args):
        try:
            return checked_read(node, method, args)
        except (MissingRPCResult, PrunedHistory):
            if method == "eth_getLogs":
                raise ArchiveLogsUnavailable() from None
            if method == "eth_getBlockByNumber":
                for alternate in (HISTORICAL, SECOND, ARCHIVE_BACKUP):
                    if alternate == node:
                        continue
                    try:
                        return checked_read(alternate, method, args)
                    except MissingRPCResult:
                        continue
            raise

    spans = evidence(db)["coverage"]["segments"]
    if not spans:
        return 0
    require(read(HISTORICAL, "eth_chainId", []) == "0x1", "wrong archive network")
    scanned = 0
    for _ in range(budget):
        end = spans[-1][0] - 1
        lower = spans[-2][1] + 1 if len(spans) > 1 else HISTORY_START
        if end < lower:
            break
        start = max(lower, end - 1999)
        try:
            rows = read_range(archive, HISTORICAL, start, end, cached_receipt)
        except ArchiveLogsUnavailable:
            start = max(lower, end - 99)
            try:
                rows = read_range(archive, SECOND, start, end, cached_receipt)
            except ArchiveLogsUnavailable:
                rows = read_range(archive, ARCHIVE_BACKUP, start, end, cached_receipt)
        found = {(r["tx"], r["idx"]) for r in rows}
        known = set(
            map(
                tuple,
                db.execute(
                    "SELECT tx,idx FROM events WHERE block BETWEEN ? AND ?",
                    (start, end),
                ),
            )
        )
        require(known <= found, "range missed a previously verified receipt")
        header = archive(HISTORICAL, "eth_getBlockByNumber", [hex(end), False])
        require(
            number(header["number"]) == end and full_hash(header["hash"]),
            "invalid archive anchor",
        )
        with db:
            for row in rows:
                insert_event(db, row)
            db.execute(
                "INSERT INTO windows VALUES(?,?,?,?)",
                (start, end, header["hash"], iso(number(header["timestamp"]))),
            )
        scanned += end - start + 1
        spans[-1][0] = start
        if start == lower and len(spans) > 1:
            right = spans.pop()
            spans[-1][1] = right[1]
    return scanned
