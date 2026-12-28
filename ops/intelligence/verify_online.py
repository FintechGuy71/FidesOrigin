"""Read back the last production build before promotion, without client identifiers."""

import hashlib
import json
import re
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.request import Request, urlopen

SITE = "https://fidesorigin.com"
WEB = SITE + "/api/v1/public/intelligence"
API = "https://api.fidesorigin.com/v1/public/intelligence"
POOL = "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2"


def read(url, limit=131072):
    req = Request(url, headers={"User-Agent": "FidesOrigin-reference-check/1.0"})
    with urlopen(req, timeout=20) as res:
        raw = res.read(limit + 1)
        if res.status != 200 or len(raw) > limit:
            raise ValueError("unexpected response")
        return raw


def proof_root(leaf, proof):
    if not isinstance(proof, list):
        raise ValueError("invalid proof")
    digest = leaf
    for sibling in proof:
        if not re.fullmatch("0x[0-9a-f]{64}", sibling):
            raise ValueError("invalid proof node")
        lo, hi = sorted((digest, bytes.fromhex(sibling[2:])))
        digest = hashlib.sha256(b"\x01" + lo + hi).digest()
    return "0x" + digest.hex()


def verify_issuer(expected):
    summary = expected.get("issuer_labels")
    if not summary or not summary["anchor"] or not summary["active"]:
        return
    now = datetime.now(UTC)
    if now >= min(
        datetime.fromisoformat(summary["expires_at"]),
        datetime.fromisoformat(summary["anchor"]["valid_until"]),
    ):
        return
    # The only input is a previously published issuer event, never a visitor query.
    probe = expected["issuer_probe"]
    if probe is None and expected.get("staged"):
        return  # There is no unchanged address suitable for a public canary.
    address = probe["address"]
    if not re.fullmatch("0x[0-9a-f]{40}", address):
        raise ValueError("invalid public sample")
    result = json.loads(read(API + "?chain=eip155:1&address=" + address))
    if (
        result.get("transaction_authorized") is not False
        or result.get("chain") != "eip155:1"
        or result.get("stale") is not False
        or result.get("sha256") != expected["sha256"]
        or result.get("issuer_labels") != summary
    ):
        raise ValueError("wrong issuer lookup scope")
    for row in result["labels"]:
        if not all(row.get(k) == probe[k] for k in ("asset", "address", "tx", "idx")):
            continue
        if row["code"] != "ISSUER_RESTRICTED" or row["action"] != "REVIEW":
            raise ValueError("wrong issuer action")
        digest = hashlib.sha256(
            b"\x00FidesOrigin:issuer:v1:eip155:1:"
            + row["asset"].encode("ascii")
            + bytes.fromhex(address[2:])
            + bytes.fromhex(row["tx"][2:])
            + row["idx"].to_bytes(4, "big")
        ).digest()
        if proof_root(digest, row["proof"]) == summary["root"]:
            if "staged" in expected:
                candidate = expected["staged"]
                change = result.get("issuer_transition") or {}
                paths = [p for p in change.get("proofs", []) if p["asset"] == probe["asset"]]
                if (
                    change.get("generated") != candidate["generated"]
                    or change.get("root") != candidate["issuer_labels"]["root"]
                    or change.get("active") != candidate["issuer_labels"]["active"]
                    or change.get("expires_at") != candidate["issuer_labels"]["expires_at"]
                    or change.get("source_block") != candidate["coverage"]["end"]
                    or len(paths) != 1
                    or proof_root(digest, paths[0]["proof"]) != change["root"]
                ):
                    raise ValueError("transition proof not visible yet")
            return
    raise ValueError("missing verified issuer label")


def verify(expected, full):
    version = expected["sha256"]
    for endpoint in (API, WEB):
        manifest = json.loads(read(endpoint))
        if (
            manifest["sha256"] != version
            or manifest["totals"] != expected["totals"]
            or manifest.get("issuer_labels") != expected.get("issuer_labels")
        ):
            raise ValueError("production differs from the published reference")
    verify_issuer(expected)
    if full:
        if b"/api/v1/public/intelligence" not in read(SITE + "/intelligence"):
            raise ValueError("site missing the evidence reader")
        raw = read(WEB + "?format=gzip&sha256=" + version, 3950000)
        if hashlib.sha256(raw).hexdigest() != version:
            raise ValueError("production digest mismatch")
        sample = json.loads(read(API + "?chain=eip155:1&address=" + POOL))
        if sample["transaction_authorized"] is not False or sample["sha256"] != version:
            raise ValueError("wrong lookup scope")
        if not any(
            row["address"] == POOL and row["source"] == "aave"
            for row in sample["facts"]
        ):
            raise ValueError("missing known Aave reference")
    print(
        "Production readback passed",
        expected["generated"],
        version,
        "full" if full else "manifest",
    )


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    if "--ready" in sys.argv:
        pointer = json.loads((directory / "pointer.json").read_bytes())
        # Let one-minute caches turn over before the writer changes the registry.
        time.sleep(65)
        for attempt in range(4):
            try:
                verify(pointer, False)
                break
            except (OSError, ValueError, KeyError):
                if attempt == 3:
                    raise
                time.sleep(20)
        sys.exit(0)
    new = json.loads((directory / "new.json").read_bytes())
    daily = any(s["name"] == "ofac" and not s.get("skipped") for s in new["steps"])
    verify(json.loads((directory / "previous.json").read_bytes()), daily)
