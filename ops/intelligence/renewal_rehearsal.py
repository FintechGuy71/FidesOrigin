"""Read-only smoke test. Never create an acceptance record from a historical transaction."""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from distribution import check
from renewal_audit import check_sample
from renewal_chain import MissingRead, NODES, read, renewal_reader
from test_renewal_chain import BEFORE, HASH, HEIGHT, MINED, PROPOSAL, TX


def rehearse():
    """Only this fixed historical canary can tolerate a pruned archive."""
    inspect = renewal_reader(PROPOSAL, BEFORE, HEIGHT)
    expected = {"txHash": TX, "block": MINED, "blockHash": HASH, "minedAt": 1798440780}

    def historical(node):
        try:
            result = inspect(node)
        except MissingRead as exc:
            # Both network and finality checks precede these archive calls.
            if node != NODES[0] or exc.method not in (
                "eth_getLogs", "eth_getTransactionByHash", "eth_getTransactionReceipt",
                "eth_getCode", "eth_call",
            ):
                raise
            block = read(node, "eth_getBlockByNumber", [hex(MINED), False])
            check(
                block["hash"] == HASH and block["number"] == hex(MINED)
                and int(block["timestamp"], 16) == expected["minedAt"]
                and block["transactions"][112:113] == [TX],
                "historical transaction inclusion mismatch",
            )
            return False
        check(result == expected, "wrong historical receipt")
        return True

    with ThreadPoolExecutor(2) as pool:
        archives = sum(pool.map(historical, NODES))
    check(archives >= 1, "missing archive")
    return {**expected, "archiveReaders": archives, "blockReaders": 2}


if __name__ == "__main__":
    current = json.loads(os.environ["SAMPLE"])
    check_sample(current)
    historical = rehearse()
    print(json.dumps({"historical": historical, "current": current, "rehearsal": True}))
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as output:
        print("### Read-only rehearsal", file=output)
        print(f"Historical Sepolia transaction `{TX}` checked on two nodes. "
              f"Full archive checks on {historical['archiveReaders']} of 2 nodes.", file=output)
        print(f"Current application sample from run {current['run']} verified separately.", file=output)
        print("No signature, publication or acceptance record.", file=output)
