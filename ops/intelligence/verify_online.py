"""Read back the last production build before promotion, without client identifiers."""

import gzip
import hashlib
import io
import json
import re
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.request import Request, urlopen

# The production command uses -I -S. Only load the publisher's sibling
# standard-library modules, independent of cwd, PYTHONPATH and site packages.
if __name__ == "__main__" and sys.flags.isolated:
    sys.path.append(str(Path(__file__).resolve().parent))

from distribution import common_probe, signing_version, verify_bytes
from issuer import project

SITE = "https://fidesorigin.com"
WEB = SITE + "/api/v1/public/intelligence"
API = "https://api.fidesorigin.com/v1/public/intelligence"
POOL = "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2"
RELEASE = "https://github.com/FintechGuy71/FidesOrigin/releases/download/intelligence-data-v1/"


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
        return "no_confirmed_sample"
    now = datetime.now(UTC)
    if now >= min(
        datetime.fromisoformat(summary["expires_at"]),
        datetime.fromisoformat(summary["anchor"]["valid_until"]),
    ):
        return "expired_base"
    # The only input is a previously published issuer event, never a visitor query.
    probe = expected["issuer_probe"]
    if probe is None and expected.get("staged"):
        return "no_common_sample"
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


def verify_recovery(expected, reason):
    if json.loads(read(RELEASE + "current.json")) != expected:
        raise ValueError("wrong public recovery pointer")
    candidate = signing_version(expected)
    if candidate.get("anchor_due") is not True or candidate.get("transaction_authorized") is not False:
        raise ValueError("not a read-only signing candidate")

    def asset(kind, meta, limit):
        if not re.fullmatch(kind + r"-[0-9a-f]{64}\.json\.gz", meta["file"]):
            raise ValueError("wrong recovery asset")
        body = read(RELEASE + meta["file"], limit)
        verify_bytes(meta, body)
        return body

    def decode(body, limit):
        with gzip.GzipFile(fileobj=io.BytesIO(body)) as stream:
            plain = stream.read(limit + 1)
        if len(plain) > limit:
            raise ValueError("oversize recovery asset")
        return json.loads(plain)

    data = decode(asset("evidence", candidate, 3950000), 32 * 1024 * 1024)
    summary, labels = project(data)
    info = candidate["issuer_labels"]
    members = asset("membership", candidate["membership"], 1000000)
    if (
        not labels
        or any(data[k] != candidate[k] for k in ("generated", "sources", "coverage", "issuer_labels"))
        or dict(summary, anchor=info["anchor"]) != info
        or labels != data["labels"]
        or decode(members, 4000000) != [[r[k] for k in ("asset", "address", "tx", "idx")] for r in labels]
    ):
        raise ValueError("inconsistent recovery evidence or membership")
    if reason == "no_common_sample":
        previous = asset("membership", expected["membership"], 1000000)
        if common_probe(previous, members) is not None:
            raise ValueError("missing available common sample")
        # A public nonmember still exercises the application's transition tree.
        result = json.loads(read(API + "?chain=eip155:1&address=" + POOL))
        transition = {
            "generated": candidate["generated"], "source_block": candidate["coverage"]["end"],
            "active": info["active"], "root": info["root"], "expires_at": info["expires_at"], "proofs": [],
        }
        if (
            result.get("transaction_authorized") is not False
            or result.get("chain") != "eip155:1" or result.get("address") != POOL
            or result.get("stale") is not False or result.get("labels") != []
            or result.get("sha256") != expected["sha256"]
            or result.get("issuer_labels") != expected["issuer_labels"]
            or result.get("issuer_transition") != transition
        ):
            raise ValueError("recovery transition not visible")
    else:
        # Expired transitions deliberately reject every issuer query. Require
        # the serving application to return the exact active evidence instead.
        verify_bytes(expected, read(WEB + "?format=gzip&sha256=" + expected["sha256"], 3950000))


def verify(expected, full, *, ready=False):
    version = expected["sha256"]
    for endpoint in (API, WEB):
        manifest = json.loads(read(endpoint))
        if (
            manifest["sha256"] != version
            or manifest["totals"] != expected["totals"]
            or manifest.get("issuer_labels") != expected.get("issuer_labels")
        ):
            raise ValueError("production differs from the published reference")
    reason = verify_issuer(expected)
    if ready and reason:
        verify_recovery(expected, reason)
    if ready:
        candidate = expected.get("staged", expected)
        if not (datetime.fromisoformat(candidate["generated"]) <= datetime.now(UTC)
                < datetime.fromisoformat(candidate["issuer_labels"]["expires_at"])):
            raise ValueError("signing candidate is not fresh")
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
    if reason:
        if ready:
            print("::warning::Issuer recovery verified without common proof:", reason, version)
        else:
            print("Issuer proof not checked", reason, version)
        return reason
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
                verify(pointer, False, ready=True)
                break
            except (OSError, ValueError, KeyError):
                if attempt == 3:
                    raise
                time.sleep(20)
        sys.exit(0)
    new = json.loads((directory / "new.json").read_bytes())
    daily = any(s["name"] == "ofac" and not s.get("skipped") for s in new["steps"])
    verify(json.loads((directory / "previous.json").read_bytes()), daily)
