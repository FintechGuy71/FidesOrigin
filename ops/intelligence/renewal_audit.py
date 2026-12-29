"""Compare public observations around the first natural Sepolia renewal."""

import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from distribution import (
    AUDIT,
    FIRST_RENEWAL,
    Release,
    approval,
    canonical,
    check,
    pending_sample,
    validate,
)


def epoch(value):
    return int(datetime.fromisoformat(value).timestamp())


def check_sample(row):
    check(
        row["readers"] == 2 and row["transactionAuthorized"] is False
        and row["action"] == "REVIEW" and row["riskScore"] == 75
        and row["observedAction"] == ("block" if row["baseAction"] == "block" else "review")
        and row["observedScore"] == max(75, row["baseScore"])
        and isinstance(row["probe"], dict) and row["asset"] == row["probe"].get("asset")
        and 0 < row["addresses"] <= row["active"] <= row["addresses"] * 2
        and 0 <= row["overlap"] <= min(row["screening"], row["addresses"])
        and row["total"] == row["screening"] + row["addresses"] - row["overlap"]
        and isinstance(row["membership"], str) and isinstance(row["release"], str)
        and re.fullmatch("[a-f0-9]{64}", row["membership"])
        and re.fullmatch("[a-f0-9]{64}", row["release"]),
        "invalid issuer assessment or union",
    )


def check_continuity(pre, after):
    before, proposal = pre["before"], pre["proposal"]
    for sample in (before, after):
        check_sample(sample)
    check(all(before[k] == after[k] for k in (
        "root", "membership", "probe", "active", "addresses", "screening", "total", "overlap",
        "baseAction", "baseScore", "observedAction", "observedScore", "quality", "degraded",
        "policyVersion", "reasonCodes",
    )), "issuer membership, screening or union changed")
    check(after["source"] == proposal["block"] and epoch(after["until"]) == proposal["generated"] + 126000,
          "unexpected renewed commitment")


def compare(pre, event, timing, after):
    check_continuity(pre, after)
    before, proposal = pre["before"], pre["proposal"]
    fallback = pre.get("reserve", False)
    mined = event["minedAt"]
    readback = after["observedAt"]
    check(
        (fallback or before["run"] == proposal["run"]) and before["release"] != after["release"]
        and before["source"] < proposal["block"] == after["source"]
        and before["root"] == proposal["root"] and before["active"] == proposal["count"]
        and before["anchorBlock"] < event["block"] <= after["anchorBlock"]
        and event["readers"] == 2 and re.fullmatch("0x[a-f0-9]{64}", event["txHash"])
        and proposal["generated"] - (10800 if fallback else 0) <= before["observedAt"] <= mined < proposal["expires"]
        and mined < epoch(before["until"]) <= proposal["generated"] + 43200
        and epoch(after["until"]) == proposal["generated"] + 126000
        and mined <= readback < epoch(after["until"]),
        "not the expected live renewal",
    )
    elapsed = {"minedToActivation": None, "confirmedToActivation": None, "minedToReadback": readback - mined}
    if timing is not None:
        switched = timing["activatedAt"]
        confirmed = timing["confirmedAt"]
        check(mined <= confirmed <= switched <= readback
              and event["block"] <= timing["height"] <= after["anchorBlock"]
              and (after["run"] != proposal["run"] or after["release"] == timing["release"]),
              "inconsistent activation")
        elapsed.update(minedToActivation=switched - mined, confirmedToActivation=switched - confirmed)
    return {"schema": 1, "proposal": proposal, "before": before, "after": after, "transaction": event,
                "activation": timing, "seconds": elapsed, "recovered": after["run"] != proposal["run"],
                "usedReserve": fallback,
                "baseVersionChanged": before["baseVersion"] != after["baseVersion"]}


def bind(doc, row):
    check_sample(row)
    info = doc["issuer_labels"]
    anchor = info["anchor"]
    check(
        row["run"] == doc["run_id"] and row["release"] == doc["sha256"]
        and row["membership"] == doc["membership"]["sha256"]
        and row["probe"] == {k: doc["issuer_probe"][k] for k in ("address", "asset", "tx", "idx")}
        and row["active"] == info["active"] and row["root"] == info["root"]
        and row["addresses"] == info["addresses"] and row["source"] == anchor["source_block"]
        and row["until"] == anchor["valid_until"] and row["anchorBlock"] == anchor["block"],
        "observation is not the active release",
    )


def prepare(doc, before, proposal, reserve=False):
    anchor = doc["issuer_labels"]["anchor"]
    if reserve:
        check_sample(before)
        check(before["source"] == anchor["source_block"] and before["until"] == anchor["valid_until"]
              and before["membership"] == doc["membership"]["sha256"]
              and before["root"] == proposal["root"]
              and proposal["generated"] - 10800 <= before["observedAt"] <= proposal["generated"],
              "ineligible reserve observation")
        anchor = {**anchor, "block": before["anchorBlock"]}
    else:
        bind(doc, before)
    check(approval(doc, proposal["run"]) == proposal
          and before["source"] < proposal["block"]
          and 0 < epoch(before["until"]) - proposal["generated"] <= 43200,
          "not a natural extension")
    return {"before": before, "proposal": proposal, "anchor": anchor, "reserve": reserve}


def save(store, name, data):
    check(name == FIRST_RENEWAL or AUDIT.fullmatch(name), "invalid report path")
    raw = canonical(data)
    check(len(raw) <= 32768, "oversized audit")
    old = store.get(name)
    if old is None:
        store.put(name, raw)
    check(store.get(name) == raw, "conflicting audit record")


def load_inputs(store, after):
    # Keep the very first successful observation even if receipt verification
    # is retried after a different release or a different root has gone live.
    pending = pending_sample(store.assets)
    if pending:
        after = json.loads(store.get(pending))
    else:
        doc = json.loads(store.get("current.json"))
        validate(doc)
        bind(doc, after)
    prefix = f"renewal-{after['source']}-"
    pre = json.loads(store.get(prefix + "before.json"))
    check(pre["proposal"]["block"] == after["source"], "stale audit")
    timing = json.loads(store.get(prefix + "activation.json") or b"null")
    check_continuity(pre, after)
    if not pending:
        save(store, prefix + "after.json", after)
    return {"pre": pre, "timing": timing, "after": after}


def audit(inputs):
    from renewal_chain import verify_renewal

    pre, timing, after = (inputs[k] for k in ("pre", "timing", "after"))
    height = timing["height"] if timing else after["anchorBlock"]
    event = verify_renewal(pre["proposal"], pre["anchor"], height)
    return compare(pre, event, timing, after)


def main(command, directory):
    # Never run dependency-based chain readers with the release token.
    if command == "verify":
        result = audit(json.loads((directory / "inputs.json").read_bytes()))
        (directory / "report.json").write_bytes(canonical(result))
        return
    store = Release()
    if command == "reserve":
        doc = json.loads(store.get("current.json"))
        validate(doc)
        sample = json.loads(os.environ["SAMPLE"])
        bind(doc, sample)
        save(store, f"renewal-{sample['source']}-reserve.json", sample)
        return
    if command in ("before", "activation"):
        proposal = json.loads(os.environ["ISSUER_PROPOSAL"])
        check(proposal["run"] == os.environ["GITHUB_RUN_ID"], "different run")
        doc = json.loads(store.get("current.json"))
        validate(doc)
        if command == "before":
            raw = os.environ.get("SAMPLE")
            source = doc["issuer_labels"]["anchor"]["source_block"]
            sample = json.loads(raw or store.get(f"renewal-{source}-reserve.json") or b"null")
            check(sample, "missing pre-signing observations")
            record = prepare(doc, sample, proposal, reserve=not raw)
        else:
            record = json.loads((directory / "activation.json").read_bytes())
            check(record["release"] == doc["sha256"]
                  and doc["issuer_labels"]["anchor"]["source_block"] == proposal["block"],
                  "activation not current")
        save(store, f"renewal-{proposal['block']}-{command}.json", record)
        return
    inputs = load_inputs(store, json.loads(os.environ["SAMPLE"]))
    if command == "fetch":
        (directory / "inputs.json").write_bytes(canonical(inputs))
        return
    check(command == "publish", "unknown audit command")
    report = json.loads((directory / "report.json").read_bytes())
    check(compare(inputs["pre"], report["transaction"], inputs["timing"], inputs["after"]) == report,
          "report changed")
    save(store, FIRST_RENEWAL, report)
    link = "https://github.com/FintechGuy71/FidesOrigin/releases/download/intelligence-data-v1/"
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
        print(f"### [First verified renewal]({link}{FIRST_RENEWAL})", file=output)
        print("Transaction", report["transaction"]["txHash"], file=output)
        print("Seconds", json.dumps(report["seconds"]), file=output)


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]))
