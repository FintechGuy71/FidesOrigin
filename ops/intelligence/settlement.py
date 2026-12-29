"""Observe public finality without a signing key or a repository write token."""

import json
import os
import sys
import time
from http.client import HTTPException
from pathlib import Path

from anchor import confirmed
from distribution import check, settled_anchor


def observe(proposal, *, wait_seconds=1500):
    deadline = time.monotonic() + wait_seconds
    while True:
        now = time.time()
        check(now < proposal["expires"], "evidence expired before finality")
        try:
            height, state = confirmed()
        except (OSError, HTTPException, ValueError, TypeError, KeyError, AttributeError, OverflowError):
            pass  # In particular latest may legitimately lead finalized.
        else:
            if settled_anchor(proposal, height, state, time.time()):
                return {"height": height, "state": state}
            if state and state[1] >= proposal["block"]:
                raise ValueError("unexpected commitment at or beyond proposed source")
        remaining = deadline - time.monotonic()
        check(remaining > 0, "dual finality timed out")
        # Avoid high-frequency public calls during the first two epochs.
        time.sleep(min(remaining, 90 if now - proposal["generated"] < 480 else 30))


if __name__ == "__main__":
    result = observe(json.loads(os.environ["ISSUER_PROPOSAL"]))
    result["confirmedAt"] = int(time.time())
    directory = Path(sys.argv[1])
    (directory / "settled.json").write_text(json.dumps(result), encoding="utf-8")
    print("Two independent readers confirmed the commitment", result["height"])
