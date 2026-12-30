"""Publish only validated FidesOrigin reference builds. No cloud SDK required."""

import gzip
import hashlib
import io
import json
import os
import re
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

REPO = "FintechGuy71/FidesOrigin"
TAG = "intelligence-data-v1"
BASE = f"https://api.github.com/repos/{REPO}/releases"
ASSET = re.compile(r"(?:evidence|checkpoint|membership)-[0-9a-f]{64}\.json\.gz")
SLOTS = ("current.json", "standby.json")
FIRST_RENEWAL = "issuer-renewal-first.json"
AUDIT = re.compile(r"renewal-[1-9][0-9]{0,15}-(?:reserve|before|activation|after)\.json")


def pending_sample(assets):
    return min((name for name, meta in assets.items()
                if AUDIT.fullmatch(name) and name.endswith("-after.json")
                and meta["state"] == "uploaded"), default=None, key=lambda n: int(n.split("-")[1]))


def renewal_mode(assets, doc, signing):
    if assets.get(FIRST_RENEWAL, {}).get("state") == "uploaded":
        return ""
    if pending_sample(assets):
        return "resume"
    anchor = (doc.get("issuer_labels") or {}).get("anchor")
    if not anchor or "staged" in doc:
        return ""
    if signing:
        return "before"
    prefix = f"renewal-{anchor['source_block']}-"
    if assets.get(prefix + "before.json", {}).get("state") == "uploaded":
        return "recover"
    # Save one ordinary readback close to eligibility, in case a provider is
    # unavailable during the exact pre-signing sample. Never change eligibility.
    if doc.get("generated") and assets.get(prefix + "reserve.json", {}).get("state") != "uploaded":
        remaining = datetime.fromisoformat(anchor["valid_until"]) - datetime.fromisoformat(doc["generated"])
        if 43200 < remaining.total_seconds() <= 50400:
            return "reserve"
    return ""


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def check(condition, message):
    if not condition:
        raise ValueError(message)


def validate(doc, *, candidate=False):
    check(doc["schema"] == 1 and doc["generated"].endswith("Z"), "bad metadata")
    blobs = [("evidence", doc), ("checkpoint", doc["checkpoint"])]
    if "membership" in doc:
        check(
            doc["issuer_labels"]["anchor"] is not None
            or (candidate and doc.get("anchor_due") is True),
            "unconfirmed membership",
        )
        blobs.append(("membership", doc["membership"]))
    if "pending_membership" in doc:
        check(
            not candidate and "staged" not in doc and "membership" not in doc
            and doc["issuer_labels"]["anchor"] is None
            and approval(doc, doc["run_id"]),
            "invalid bootstrap candidate",
        )
        blobs.append(("membership", doc["pending_membership"]))
    for prefix, blob in blobs:
        name = blob["file"]
        check(
            ASSET.fullmatch(name) and name == f"{prefix}-{blob['sha256']}.json.gz",
            "invalid asset name",
        )
        cap = {"evidence": 3950000, "checkpoint": 64000000, "membership": 1000000}[prefix]
        check(0 < blob["size"] <= cap, "snapshot size out of bounds")
    audit = doc["audit"]
    check(
        audit["generated"] == doc["generated"]
        and audit["verified_facts"] == doc["totals"]["facts"] > 0,
        "inconsistent snapshot",
    )
    check(
        not (
            audit["state_differences"]
            or audit["missing_state_reads"]
            or audit["receipts"].get("mismatch")
        ),
        "disputed evidence",
    )
    check(
        audit["state_reads"] == doc["totals"]["states"] > 0
        and audit["events"] == doc["totals"]["issuer_events"] > 0,
        "missing issuer coverage",
    )
    check(
        {s["name"] for s in doc["sources"] if s["count"] > 0}
        == {"ofac", "uksl", "aave", "erc7730", "trust", "ethereum"},
        "missing source",
    )
    if "staged" in doc:
        stage = doc["staged"]
        check(not candidate and "staged" not in stage, "nested transition")
        validate(stage, candidate=True)
        check(
            doc["issuer_labels"]["anchor"] and doc.get("membership")
            and stage["issuer_labels"]["anchor"] is None
            and stage.get("membership") and stage["anchor_due"] is True
            and stage["generated"] > doc["generated"]
            and stage["coverage"]["end"] >= doc["coverage"]["end"],
            "invalid transition",
        )


def switch(store, prior, new):
    # Keep the backup through a retry after interruption between DELETE and POST.
    if prior and store.get("standby.json") != prior:
        store.remove("standby.json")
        store.put("standby.json", prior)
        check(store.get("standby.json") == prior, "backup readback failed")
    store.remove("current.json")
    try:
        store.put("current.json", new)
        check(store.get("current.json") == new, "manifest readback failed")
    except Exception:
        # A timed out upload may actually have succeeded. Never delete an
        # uncertain pointer. Restore only if the current slot is absent.
        if prior and store.get("current.json") is None:
            store.put("current.json", prior)
        raise


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(url, method="GET", data=None, binary=False):
    for attempt in range(3):
        try:
            return _read(url, method, data, binary)
        except (OSError, TimeoutError) as exc:
            if method != "GET" or attempt == 2:
                raise RuntimeError(
                    f"release {method} failed ({getattr(exc, 'code', 'connection')})"
                ) from None
            time.sleep(2**attempt)


def _read(url, method, data, binary):
    parsed = urlsplit(url)
    check(parsed.scheme == "https", "HTTPS only")
    headers = {"User-Agent": "FidesOrigin-data-build"}
    if parsed.netloc in ("api.github.com", "uploads.github.com"):
        headers["Authorization"] = "Bearer " + os.environ["GH_TOKEN"]
        headers["Accept"] = (
            "application/octet-stream" if binary else "application/vnd.github+json"
        )
    else:
        check(
            parsed.netloc == "release-assets.githubusercontent.com" and method == "GET",
            "untrusted download host",
        )
    if data:
        headers["Content-Type"] = (
            "application/gzip" if data.startswith(b"\x1f\x8b") else "application/json"
        )
    req = Request(url, headers=headers, method=method, data=data)
    try:
        with build_opener(NoRedirect).open(req, timeout=60) as result:
            raw = result.read(64000001)
            check(len(raw) <= 64000000, "oversize release response")
            return raw if binary else json.loads(raw or b"null")
    except HTTPError as exc:
        if binary and exc.code == 302 and parsed.netloc == "api.github.com":
            location = exc.headers["location"]
            check(
                urlsplit(location).netloc == "release-assets.githubusercontent.com",
                "bad asset redirect",
            )
            return _read(location, "GET", None, True)
        raise


class Release:
    def __init__(self):
        self.refresh()

    def refresh(self):
        info = request(f"{BASE}/tags/{TAG}")
        check(
            info["tag_name"] == TAG and info["prerelease"] and not info["immutable"],
            "expected mutable data prerelease",
        )
        self.release_id = int(info["id"])
        self.assets = {a["name"]: a for a in info["assets"]}

        return self

    def get(self, name):
        asset = self.assets.get(name)
        if not asset or asset["state"] != "uploaded":
            return None
        raw = request(f"{BASE}/assets/{int(asset['id'])}", binary=True)
        check(asset["digest"] == "sha256:" + sha(raw), "GitHub digest mismatch")
        return raw

    def put(self, name, body):
        check(name in SLOTS or ASSET.fullmatch(name) or name == FIRST_RENEWAL
              or AUDIT.fullmatch(name), "not a data object")
        if name in self.assets:
            if self.assets[name]["state"] == "starter":
                self.remove(name)
            else:
                check(self.get(name) == body, "conflicting asset")
                return
        url = f"https://uploads.github.com/repos/{REPO}/releases/{self.release_id}/assets?name={name}"
        asset = request(url, "POST", body)
        check(
            asset["state"] == "uploaded"
            and asset["digest"] == "sha256:" + sha(body)
            and asset["size"] == len(body),
            "bad release upload",
        )
        self.assets[name] = asset

    def remove(self, name):
        check(name in SLOTS or ASSET.fullmatch(name) or
              ((name == FIRST_RENEWAL or AUDIT.fullmatch(name))
               and self.assets.get(name, {}).get("state") == "starter"), "refusing unrelated asset")
        if name in self.assets:
            request(f"{BASE}/assets/{int(self.assets[name]['id'])}", "DELETE")
            del self.assets[name]


def prior_version(store):
    for name in SLOTS:
        asset = store.assets.get(name)
        if asset and asset["state"] == "uploaded":
            raw = store.get(name)
            validate(json.loads(raw))
            return raw
    check(not store.assets, "no readable manifest")
    return None


def verify_bytes(meta, body):
    check(len(body) == meta["size"] and sha(body) == meta["sha256"], "invalid package")


def restore(store, directory):
    raw = prior_version(store)
    check(raw, "no checkpoint")
    doc = json.loads(raw)
    meta = doc.get("staged", doc)["checkpoint"]
    body = store.get(meta["file"])
    verify_bytes(meta, body)
    (directory / "previous.json").write_bytes(raw)
    (directory / "restore.gz").write_bytes(body)


def complete_steps(doc):
    steps = {s["name"]: s.get("ok") for s in doc["steps"]}
    return (
        len(steps) == len(doc["steps"])
        and {"follow", "receipts", "states"} <= steps.keys()
        and all(ok is True for ok in steps.values())
    )


def approval(doc, run_id):
    """Pass only the audited fixed fields of this job's published root to the isolated writer."""
    summary = doc.get("issuer_labels")
    if not (
        summary
        and doc.get("anchor_due") is True
        and run_id
        and run_id == doc.get("run_id")
        and doc.get("dual_state_reads") is True
        and doc["transaction_authorized"] is False
        and complete_steps(doc)
        and all(
            doc["audit"][k] == 0
            for k in (
                "missing_state_reads",
                "unverified_mainnet_claims",
                "state_differences",
            )
        )
        and summary["chain"] == "eip155:1"
        and summary["as_of_block"] == doc["coverage"]["end"]
        and summary["active"] > 0
        and re.fullmatch("0x[0-9a-f]{64}", summary["root"])
    ):
        return None
    return {
        "run": run_id,
        "block": summary["as_of_block"],
        "root": summary["root"],
        "count": summary["active"],
        "generated": int(datetime.fromisoformat(doc["generated"]).timestamp()),
        "expires": int(datetime.fromisoformat(summary["expires_at"]).timestamp()),
    }


def public_pointer(active, candidate, run_id=None):
    """A pending tree cannot displace an independently verifiable active tree."""
    info = candidate.get("issuer_labels")
    unverified = candidate.get("audit", {}).get("unverified_mainnet_claims")
    if info and info.get("anchor") and not unverified:
        return candidate
    if run_id is None:
        run_id = candidate.get("run_id")
    eligible = candidate.get("membership") and approval(candidate, run_id)
    if active and (unverified or (active.get("issuer_labels") or {}).get("anchor")):
        if eligible:
            return {**active, "staged": candidate}
        # Keep partial backfill progress without changing either public proof.
        resume = {**active.get("staged", active), "checkpoint": candidate["checkpoint"]}
        return {**active, "staged": resume} if "staged" in active else resume
    # Bootstrap or rollback. Keep the candidate asset available to the signer
    # and settlement checks without advertising it as a confirmed index.
    pointer = {k: v for k, v in candidate.items() if k != "membership"}
    if eligible:
        pointer["pending_membership"] = candidate["membership"]
    return pointer


def signing_version(pointer):
    """Resolve the exact proposal without changing the public pointer."""
    doc = pointer.get("staged", pointer)
    if "pending_membership" in doc:
        doc = dict(doc)
        doc["membership"] = doc.pop("pending_membership")
    return doc


def valid_mined(mined):
    return (
        isinstance(mined, dict) and set(mined) == {"tx", "block", "hash"}
        and type(mined["block"]) is int and mined["block"] > 0
        and all(isinstance(mined[k], str) and re.fullmatch("0x[0-9a-f]{64}", mined[k])
                for k in ("tx", "hash"))
    )


def settled_anchor(proposal, height, state, now):
    expected = (
        proposal["root"], proposal["block"],
        proposal["generated"] + 35 * 3600, proposal["count"],
    )
    if (state != expected or type(height) is not int or height <= 0
            or not proposal["generated"] <= now < min(proposal["expires"], expected[2])):
        return None
    return {
        "chain": "eip155:11155111",
        "contract": "0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7",
        "block": height,
        "source_block": expected[1],
        "valid_until": datetime.fromtimestamp(expected[2], UTC).isoformat().replace("+00:00", "Z"),
    }


def canonical(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()


def activate(store, directory):
    """After settlement only rebind the audited bundle to its confirmed anchor."""
    proposal = json.loads(os.environ["ISSUER_PROPOSAL"])
    observed = json.loads((directory / "settled.json").read_bytes())
    mined = json.loads(os.environ["ISSUER_MINED"])
    check(
        observed.get("proposal") == proposal and valid_mined(mined)
        and observed.get("mined") == mined and mined["block"] <= observed["height"]
        and all(type(observed.get(k)) is int and observed[k] >= 0
                for k in ("transaction_index", "event_index")),
        "missing or inconsistent settlement evidence",
    )
    anchor = settled_anchor(proposal, observed["height"], tuple(observed["state"]), time.time())
    check(anchor is not None, "expired or inconsistent settlement")
    prior = prior_version(store)
    current = json.loads(prior)
    doc = signing_version(current)
    check(approval(doc, os.environ["GITHUB_RUN_ID"]) == proposal, "superseded proposal")
    validate(doc, candidate=True)
    body = store.get(doc["file"])
    verify_bytes(doc, body)
    with gzip.GzipFile(fileobj=io.BytesIO(body)) as stream:
        plain = stream.read(32 * 1024 * 1024 + 1)
    check(len(plain) <= 32 * 1024 * 1024, "oversize evidence")
    data = json.loads(plain)
    check(
        all(data[k] == doc[k] for k in ("issuer_labels", "coverage", "sources", "generated"))
        and len(data["labels"]) == proposal["count"] and "membership" in doc,
        "candidate evidence mismatch",
    )
    verify_bytes(doc["membership"], store.get(doc["membership"]["file"]))
    data["issuer_labels"]["anchor"] = anchor
    raw = gzip.compress(canonical(data), compresslevel=6, mtime=0)
    digest = sha(raw)
    final = {
        **doc, "issuer_labels": data["issuer_labels"], "anchor_due": False,
        "file": f"evidence-{digest}.json.gz", "sha256": digest, "size": len(raw),
    }
    validate(final)
    store.put(final["file"], raw)
    verify_bytes(final, store.get(final["file"]))
    # Check against a fresh listing. A later release must always win.
    check(prior_version(store.refresh()) == prior, "release changed during settlement")
    check(time.time() < proposal["expires"], "expired evidence")
    switch(store, prior, canonical(final))
    if "confirmedAt" in observed:
        previous = current.get("issuer_labels") or {}
        (directory / "activation.json").write_bytes(canonical({
            "confirmedAt": observed["confirmedAt"], "activatedAt": int(time.time()),
            "height": anchor["block"], "release": digest,
            "previousRoot": previous.get("root") if previous.get("anchor") else None,
        }))
    print("Activated finalized issuer snapshot", proposal["run"], anchor["block"], digest)


def published_files(doc):
    for version in (doc, doc.get("staged")):
        if version:
            for item in (version, version["checkpoint"], version.get("membership"), version.get("pending_membership")):
                if item:
                    yield item["file"]


def common_probe(previous, candidate):
    """Select a public canary unaffected by any asset change at its address."""
    def group(body):
        with gzip.GzipFile(fileobj=io.BytesIO(body)) as stream:
            raw = stream.read(4000001)
        check(len(raw) <= 4000000, "oversize membership")
        groups = {}
        for asset, address, tx, idx in json.loads(raw):
            groups.setdefault(address, []).append((asset, tx, idx))
        return groups

    next_rows = group(candidate)
    for address, rows in group(previous).items():
        if rows == next_rows.get(address):
            asset, tx, idx = rows[0]
            return {"address": address, "asset": asset, "tx": tx, "idx": idx}
    return None


def publish(store, directory):
    raw = (directory / "new.json").read_bytes()
    doc = json.loads(raw)
    validate(doc, candidate=True)
    old = None
    prior = prior_version(store)
    check(prior or not doc["audit"]["unverified_mainnet_claims"], "cannot bootstrap unverified evidence")
    if prior:
        check((directory / "previous.json").read_bytes() == prior, "concurrent update")
        old = json.loads(prior)
        latest = old.get("staged", old)
        check(
            doc["generated"] > latest["generated"]
            and doc["coverage"]["end"] >= latest["coverage"]["end"],
            "release rollback",
        )
    # An ineligible invocation can advance collection, never stage a new transition.
    run_id = os.environ["GITHUB_RUN_ID"] if os.getenv("ISSUER_STAGE_ALLOWED") == "true" else ""
    pointer = public_pointer(old, doc, run_id)
    referenced = set(published_files(pointer))
    for item in (doc, doc["checkpoint"], doc.get("membership")):
        if item is None or item["file"] not in referenced:
            continue
        name = item["file"]
        body = (directory / name).read_bytes()
        verify_bytes(item, body)
        store.put(name, body)
        if prior is None:
            check(store.get(name) == body, "initial readback failed")
    if pointer.get("staged") is doc:
        previous = store.get(old["membership"]["file"])
        verify_bytes(old["membership"], previous)
        pointer["issuer_probe"] = common_probe(
            previous, (directory / doc["membership"]["file"]).read_bytes()
        )
    validate(pointer)
    if pointer != old:
        switch(store, prior, canonical(pointer))
    # A staged tree and its active base must survive repeated fee deferrals.
    protected = set(published_files(pointer))
    if old:
        protected.update(published_files(old))
    for prefix in ("checkpoint-", "evidence-", "membership-"):
        assets = [
            a
            for n, a in store.assets.items()
            if n.startswith(prefix) and ASSET.fullmatch(n)
        ]
        for item in sorted(assets, key=lambda a: a["id"], reverse=True)[6:]:
            if item["name"] not in protected:
                store.remove(item["name"])
    if old and (old.get("issuer_labels") or {}).get("anchor") and pointer.get("staged", pointer) is not doc:
        print("Retained confirmed release. Checkpoint only. Unverified mainnet claims:",
              doc["audit"]["unverified_mainnet_claims"])
    else:
        print("Verified release", pointer["generated"], pointer["sha256"], pointer["totals"])
    if os.getenv("GITHUB_OUTPUT"):
        candidate = approval(doc, run_id)
        if pointer is doc and doc.get("membership") and doc.get("issuer_probe"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                print("monitor=true", file=output)
                print("renewal=" + renewal_mode(store.assets, pointer, bool(candidate)), file=output)
        if candidate and doc.get("membership") and signing_version(pointer) == doc:
            (directory / "pointer.json").write_bytes(canonical(pointer))
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                print(
                    "proposal=" + json.dumps(candidate, separators=(",", ":")),
                    file=output,
                )
                print("required=true", file=output)


if __name__ == "__main__":
    command = {"restore": restore, "publish": publish, "activate": activate}[sys.argv[1]]
    command(Release(), Path(sys.argv[2]))
