"""Reported historical actions, never authoritative sanctions or current restrictions."""

import hashlib
import json
import re
from collections import Counter
from datetime import UTC, datetime

from official import valid_tron

BASE = "https://trustsniffer.github.io/trustsniffer-security-research/data/"
TRACKER = "https://trustsniffer.com/usdt-freeze-tracker"
DATA = "stablecoin-freeze-events"
CHAINS = {
    "tron": "tron",
    "ethereum": "eip155:1",
    "polygon": "eip155:137",
    "arbitrum": "eip155:42161",
    "optimism": "eip155:10",
    "base": "eip155:8453",
    "avalanche": "eip155:43114",
}
ISSUERS = {"USDT": "Tether", "USDC": "Circle"}
LABELS = {"frozen": "reported_restricted", "released": "reported_released"}


def _report(row):
    network, token = row["network"], row["token"]
    address = row["address"] if network == "tron" else row["address"].lower()
    return {
        "chain": CHAINS[network],
        "address": address,
        "label": LABELS[row["action"]],
        "entity": ISSUERS[token],
        "asset": token,
        "ref": row["tx_hash"].lower(),
        "details": {"at": row["time_utc"], "block": row["block"]},
    }


def _utc(value):
    if not isinstance(value, str) or not value.endswith("Z"):
        raise ValueError("report timestamp must be UTC")
    return datetime.fromisoformat(value)


def _validate(info, events):
    description = info["files"][DATA]
    if not events or len(events) != description["rows"]:
        raise ValueError("incomplete issuer event history")
    for field in ("network", "token", "action"):
        if dict(Counter(row[field] for row in events)) != description["by_" + field]:
            raise ValueError("issuer event manifest mismatch")
    times = [_utc(r["time_utc"]) for r in events]
    if (
        min(times) != _utc(info["first_action"])
        or max(times) != _utc(info["latest_action"])
        or max(times) > _utc(info["generated_at"])
    ):
        raise ValueError("issuer event dates do not match manifest")


def _anomaly(row):
    network, block, address = row["network"], row["block"], row["address"]
    if (
        network not in CHAINS
        or row["token"] not in ISSUERS
        or row["action"] not in LABELS
    ):
        raise ValueError("unrecognized issuer event type")
    if (row["token"] == "USDT" and network not in ("tron", "ethereum")) or (
        row["token"] == "USDC" and network == "tron"
    ):
        raise ValueError("unexpected network for issuer")
    prefix = "" if network == "tron" else "0x"
    if not re.fullmatch(prefix + r"[0-9a-fA-F]{64}", row["tx_hash"]) or not int(
        row["tx_hash"], 16
    ):
        return "tx_hash"
    if type(block) is not int or not 0 < block < 2**53:
        return "block"
    if network == "tron":
        if not valid_tron(address):
            return "tron_address"
    elif not re.fullmatch(r"0x[\da-fA-F]{40}", address, re.ASCII) or not int(
        address, 16
    ):
        return "evm_address"
    if network == "ethereum":
        # A post-Merge height can advance at most one block per 12s slot.
        elapsed = _utc(row["time_utc"]).timestamp() - 1663224179
        height = block - 15537394
        if (height >= 0 or elapsed >= 0) and (
            height < 0 or elapsed % 12 or height * 12 > elapsed
        ):
            return "eth_slot"
    return None


def trust(get):
    manifest, _ = get(BASE + "dataset-manifest.json", max_bytes=65536)
    info = json.loads(manifest)
    if (
        info["publisher"] != "TrustSniffer"
        or info["homepage"] != TRACKER
        or info["license"] != "CC BY 4.0"
        or _utc(info["generated_at"]) > datetime.now(UTC)
    ):
        raise ValueError("invalid or unlicensed issuer history manifest")
    url = BASE + DATA + ".jsonl"
    body, _ = get(url)
    events = [json.loads(line) for line in body.splitlines()]
    _validate(info, events)
    rejected: Counter[str] = Counter()
    reports: dict[tuple, dict] = {}
    duplicates = 0
    for row in events:
        reason = _anomaly(row)
        if reason:
            rejected[reason] += 1
            continue
        report = _report(row)
        # No logIndex in the feed. Preserve distinct targets of one transaction.
        key = tuple(report[k] for k in ("chain", "ref", "asset", "address", "label"))
        if key in reports:
            if reports[key] != report:
                raise ValueError("inconsistent event time or block")
            duplicates += 1
        reports[key] = report
    if not reports:
        raise ValueError("no usable issuer event reports")
    meta = {
        "attribution": f"TrustSniffer ({TRACKER})",
        "license": info["license"],
        "quarantined": dict(rejected),
        "duplicates": duplicates,
        "generated_at": info["generated_at"],
        "rows": len(events),
        "manifest_sha256": hashlib.sha256(manifest).hexdigest(),
    }
    return {
        "version": hashlib.sha256(body).hexdigest(),
        "published": info["generated_at"][:10],
        "url": url,
        "facts": list(reports.values()),
        "meta": meta,
    }
