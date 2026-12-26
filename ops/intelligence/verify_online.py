"""Read back the last production build before promotion, without client identifiers."""

import hashlib
import json
import sys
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


def verify(expected, full):
    version = expected["sha256"]
    for endpoint in (API, WEB):
        manifest = json.loads(read(endpoint))
        if manifest["sha256"] != version or manifest["totals"] != expected["totals"]:
            raise ValueError("production differs from the published reference")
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
    new = json.loads((directory / "new.json").read_bytes())
    daily = any(s["name"] == "ofac" and not s.get("skipped") for s in new["steps"])
    verify(json.loads((directory / "previous.json").read_bytes()), daily)
