"""Read-only smoke test. Never create an acceptance record from a historical transaction."""

import json
import os
from pathlib import Path

from distribution import check
from renewal_audit import check_sample
from renewal_chain import verify_renewal
from test_renewal_chain import BEFORE, HEIGHT, MINED, PROPOSAL, TX

if __name__ == "__main__":
    current = json.loads(os.environ["SAMPLE"])
    check_sample(current)
    historical = verify_renewal(PROPOSAL, BEFORE, HEIGHT)
    check(historical["txHash"] == TX and historical["block"] == MINED, "wrong historical receipt")
    print(json.dumps({"historical": historical, "current": current, "rehearsal": True}))
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as output:
        print("### Read-only rehearsal", file=output)
        print(f"Historical Sepolia transaction `{TX}` verified independently on two nodes.", file=output)
        print(f"Current application sample from run {current['run']} verified separately.", file=output)
        print("No signature, publication or acceptance record.", file=output)
