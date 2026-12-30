"""Report observed publication latency without authorizing or accepting a renewal."""

import json
import os
import re
import time
from datetime import datetime, timezone


def utc(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace("+00:00", "Z")


def expiry(sample):
    value = datetime.fromisoformat(sample["until"].replace("Z", "+00:00"))
    if value.tzinfo is None or value.microsecond:
        raise ValueError("ambiguous expiry")
    return int(value.timestamp())


def summarize(sample, timing, run, now):
    result = {"kind": "observation"}
    if timing:
        activation, settled = timing
        root, source, until, count = settled["state"]
        tx = settled["mined"]["tx"]
        previous = activation["previousRoot"]
        if (settled["proposal"]["run"] != run or not re.fullmatch(r"0x[a-f0-9]{64}", tx)
                or settled["height"] != activation["height"] or settled["mined"]["block"] > settled["height"]):
            raise ValueError("different publication")
        kind = "rotation" if previous != root else "same-root publication"
        mined = settled.get("minedAt")
        confirmed, switched = activation["confirmedAt"], activation["activatedAt"]
        if not confirmed <= switched <= now < until:
            raise ValueError("inconsistent publication times")
        if type(mined) is not int or not settled["proposal"]["generated"] <= mined <= confirmed:
            mined = None
        seconds = dict(minedToActivation=switched - mined if mined else None,
                       confirmedToActivation=switched - confirmed, minedToReadback=None)
        result.update(basis="published manifests", kind=kind if previous else "publication", tx=tx, labels=count,
                      minedAt=mined, confirmedAt=confirmed, activatedAt=switched, seconds=seconds)
    else:
        until = expiry(sample)
    result.update(validUntil=utc(until), eligibleFrom=utc(until - 12 * 3600))
    if sample:
        observed = sample.get("observedAt", now)
        if timing and (sample["release"] != activation["release"] or sample["root"] != root
                       or sample["source"] != source or expiry(sample) != until
                       or type(observed) is not int or not switched <= observed <= now):
            # An old application response cannot erase the verified switch interval.
            result["readbackIssue"] = "Observation does not match this activation"
            return result
        if (not re.fullmatch(r"[a-f0-9]{64}", sample["release"])
                or sample["readers"] != 2 or sample["transactionAuthorized"] is not False
                or sample["action"] != "REVIEW" or sample["riskScore"] != 75
                or not 75 <= sample["observedScore"] <= 100 or type(sample["total"]) is not int
                or sample["total"] <= 0 or now >= until):
            raise ValueError("invalid application sample")
        result.update(uniqueAddresses=sample["total"], observedScore=sample["observedScore"],
                      readbackAt=observed, release=sample["release"])
        if timing and mined:
            seconds["minedToReadback"] = observed - mined
    return result


def render(row):
    lines = [
        f"### Issuer manifest {row['kind']}",
        f"Same-root eligibility starts at {row['eligibleFrom']} if this root remains active.",
        "Only the separate renewal audit can confirm a natural extension.",
    ]
    if "tx" in row:
        tx = row["tx"]
        lines.extend([
            f"[Sepolia transaction](https://sepolia.etherscan.io/tx/{tx})",
            "",
            "| Observed interval | Seconds |",
            "| --- | ---: |",
        ])
        for field, value in row["seconds"].items():
            lines.append(f"| {field} | {value if value is not None else 'unavailable'} |")
    if "readbackAt" in row:
        lines.extend(["", f"Unique addresses {row['uniqueAddresses']} · Sample score {row['observedScore']}"])
    else:
        lines.append("Application readback unavailable.")
    return "\n".join(lines)


if __name__ == "__main__":
    sample = json.loads(os.environ.get("SAMPLE") or "null")
    timing = json.loads(os.environ.get("TIMING") or "null")
    if os.environ.get("SETTLED") == "success" and not timing:
        raise ValueError("missing activation timing")
    row = summarize(sample, timing, os.environ["GITHUB_RUN_ID"], int(time.time()))
    if row.get("readbackIssue"):
        print("::warning::" + row["readbackIssue"])
    print("Issuer publication telemetry", json.dumps(row, sort_keys=True))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        print(render(row), file=summary)
