"""Observe public finality without a signing key or a repository write token."""

import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from pathlib import Path

from eth_utils import keccak

from anchor import CONTRACT, NODES, confirmed, rpc
from distribution import check, settled_anchor, valid_mined

PUBLISHER = "0x5f6ae278e7a62e64f9f467a91b693f372b84a374"
PUBLISHED = "0x" + keccak(text="Published(bytes32,uint64,uint64,uint32)").hex()


def read_original(node, method, params):
    # A temporarily unavailable RPC must never send the workflow back to the signer.
    for attempt in range(3):
        try:
            return rpc(node, method, params)
        except (OSError, HTTPException, ValueError):
            if attempt == 2:
                raise
            time.sleep(5)


def verify_mined(node, mined, state):
    """Bind the original transaction to its canonical block and exact event."""
    tx, number, block_hash = mined["tx"], hex(mined["block"]), mined["hash"]
    receipt = read_original(node, "eth_getTransactionReceipt", [tx])
    header = read_original(node, "eth_getBlockByNumber", [number, False])
    index = int(receipt["transactionIndex"], 16)
    check(
        header["number"] == number and header["hash"] == block_hash
        and 0 <= index < len(header["transactions"]) and header["transactions"][index] == tx,
        "commitment not in the original canonical block",
    )
    link = dict(transactionHash=tx, blockHash=block_hash, blockNumber=number, transactionIndex=hex(index))
    check(
        all(receipt.get(k) == v for k, v in link.items())
        and receipt["status"] == "0x1" and receipt["from"].lower() == PUBLISHER
        and (receipt.get("to") or receipt.get("contractAddress") or "").lower() == CONTRACT,
        "incorrect commitment receipt",
    )
    root, source, expiry, count = state
    topics = [PUBLISHED, root, f"0x{source:064x}"]
    logs = receipt["logs"]
    check(len(logs) == 1, "expected one issuer publication")
    event = logs[0]
    check(
        all(event.get(k) == v for k, v in link.items()) and event.get("removed") is False
        and event["address"].lower() == CONTRACT and event["topics"] == topics
        and event["data"] == f"0x{expiry:064x}{count:064x}",
        "unexpected issuer publication",
    )
    stamp = header.get("timestamp")
    mined_at = int(stamp, 16) if isinstance(stamp, str) and re.fullmatch(r"0x[1-9a-f][0-9a-f]{0,15}", stamp) else None
    return index, int(event["logIndex"], 16), mined_at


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


def settle(proposal, mined):
    check(valid_mined(mined), "missing original commitment")
    result = observe(proposal)
    check(mined["block"] <= result["height"], "original block not finalized")
    with ThreadPoolExecutor(2) as pool:
        first, second = pool.map(lambda node: verify_mined(node, mined, result["state"]), NODES)
    check(first[:2] == second[:2], "commitment receipt disagreement")
    # Timing is diagnostic. Never postpone an otherwise verified publication.
    mined_at = first[2] if first[2] == second[2] else None
    return {**result, "proposal": proposal, "mined": mined,
            "transaction_index": first[0], "event_index": first[1], "minedAt": mined_at}


if __name__ == "__main__":
    proposal = json.loads(os.environ["ISSUER_PROPOSAL"])
    mined = json.loads(os.environ["ISSUER_MINED"] or "null")
    print("Original commitment", json.dumps({"proposal": proposal, "mined": mined}), flush=True)
    result = settle(proposal, mined)
    result["confirmedAt"] = int(time.time())
    directory = Path(sys.argv[1])
    (directory / "settled.json").write_text(json.dumps(result), encoding="utf-8")
    print("Canonical Published event", json.dumps(result))
    print("Two independent readers confirmed the commitment", result["height"])
