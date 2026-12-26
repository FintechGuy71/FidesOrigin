"""Publish only validated FidesOrigin reference builds. No cloud SDK required."""

import hashlib
import json
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

REPO = "FintechGuy71/FidesOrigin"
TAG = "intelligence-data-v1"
BASE = f"https://api.github.com/repos/{REPO}/releases"
ASSET = re.compile(r"(?:evidence|checkpoint|membership)-[0-9a-f]{64}\.json\.gz")
SLOTS = ("current.json", "standby.json")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def check(condition, message):
    if not condition:
        raise ValueError(message)


def validate(doc):
    check(doc["schema"] == 1 and doc["generated"].endswith("Z"), "bad metadata")
    blobs = [("evidence", doc), ("checkpoint", doc["checkpoint"])]
    if "membership" in doc:
        check(doc["issuer_labels"]["anchor"] is not None, "unconfirmed membership")
        blobs.append(("membership", doc["membership"]))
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


def switch(store, prior, new):
    # Keep the backup through a retry after interruption between DELETE and POST.
    if prior and store.get("standby.json") != prior:
        store.remove("standby.json")
        store.put("standby.json", prior)
        check(store.get("standby.json") == prior, "backup readback failed")
    store.remove("current.json")
    store.put("current.json", new)
    check(store.get("current.json") == new, "manifest readback failed")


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
        info = request(f"{BASE}/tags/{TAG}")
        check(
            info["tag_name"] == TAG and info["prerelease"] and not info["immutable"],
            "expected mutable data prerelease",
        )
        self.release_id = int(info["id"])
        self.assets = {a["name"]: a for a in info["assets"]}

    def get(self, name):
        asset = self.assets.get(name)
        if not asset or asset["state"] != "uploaded":
            return None
        raw = request(f"{BASE}/assets/{int(asset['id'])}", binary=True)
        check(asset["digest"] == "sha256:" + sha(raw), "GitHub digest mismatch")
        return raw

    def put(self, name, body):
        check(name in SLOTS or ASSET.fullmatch(name), "not a data object")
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
        check(name in SLOTS or ASSET.fullmatch(name), "refusing unrelated asset")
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
    meta = doc["checkpoint"]
    body = store.get(meta["file"])
    verify_bytes(meta, body)
    (directory / "previous.json").write_bytes(raw)
    (directory / "restore.gz").write_bytes(body)


def approval(doc, run_id):
    """Pass only the audited fixed fields of this job's published root to the isolated writer."""
    summary = doc.get("issuer_labels")
    checks = {s["name"]: s["ok"] for s in doc["steps"]}
    if not (
        summary
        and doc.get("anchor_due") is True
        and run_id == doc["run_id"]
        and doc.get("dual_state_reads") is True
        and doc["transaction_authorized"] is False
        and all(checks.get(k) is True for k in ("follow", "receipts", "states"))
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


def publish(store, directory):
    raw = (directory / "new.json").read_bytes()
    doc = json.loads(raw)
    validate(doc)
    prior = prior_version(store)
    if prior:
        check((directory / "previous.json").read_bytes() == prior, "concurrent update")
        old = json.loads(prior)
        check(
            doc["generated"] > old["generated"]
            and doc["coverage"]["end"] >= old["coverage"]["end"],
            "release rollback",
        )
    for item in (doc, doc["checkpoint"], doc.get("membership")):
        if item is None:
            continue
        name = item["file"]
        body = (directory / name).read_bytes()
        verify_bytes(item, body)
        store.put(name, body)
        if prior is None:
            check(store.get(name) == body, "initial readback failed")
    switch(store, prior, raw)
    # Keep both pointers and several older generations for in-flight readers.
    protected = {
        v["file"]
        for d in (doc, json.loads(prior) if prior else doc)
        for v in (d, d["checkpoint"], d.get("membership"))
        if v is not None
    }
    for prefix in ("checkpoint-", "evidence-", "membership-"):
        assets = [
            a
            for n, a in store.assets.items()
            if n.startswith(prefix) and ASSET.fullmatch(n)
        ]
        for item in sorted(assets, key=lambda a: a["id"], reverse=True)[6:]:
            if item["name"] not in protected:
                store.remove(item["name"])
    print("Verified release", doc["generated"], doc["sha256"], doc["totals"])
    if os.getenv("GITHUB_OUTPUT"):
        candidate = approval(doc, os.environ["GITHUB_RUN_ID"])
        if doc.get("membership") and doc.get("issuer_probe"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                print("monitor=true", file=output)
        if candidate:
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                print(
                    "proposal=" + json.dumps(candidate, separators=(",", ":")),
                    file=output,
                )
                print("required=true", file=output)


if __name__ == "__main__":
    {"restore": restore, "publish": publish}[sys.argv[1]](Release(), Path(sys.argv[2]))
