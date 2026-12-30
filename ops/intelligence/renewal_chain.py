"""Bind a same-root extension to an actual finalized Sepolia publication."""

import hashlib
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

from anchor import CONTRACT, NODES, QUERY, rpc
from distribution import check
from eth_utils import keccak

PUBLISHER = "0x5f6ae278e7a62e64f9f467a91b693f372b84a374"
EVENT = "0x" + keccak(text="Published(bytes32,uint64,uint64,uint32)").hex()
PUBLISH = "0x" + keccak(text="publish(bytes32,uint64,uint64,uint32)")[:4].hex()


class MissingRead(ValueError):
    def __init__(self, node, method):
        self.method = method
        super().__init__(f"reader {NODES.index(node)} missing {method}")


def read(node, method, params):
    # Cloud runners may be throttled on individual archive calls. Keep both
    # independent readers and never retry an actual disagreement as a miss.
    for delay in (0, 2, 8):
        if delay:
            time.sleep(delay)
        try:
            return rpc(node, method, params)
        except (OSError, ValueError):
            if delay == 8:
                raise MissingRead(node, method) from None


def renewal_reader(proposal, before, height):
    """Read fixed heights so retries still attest the original transaction."""
    start = before["block"]
    source, root, count = proposal["block"], proposal["root"], proposal["count"]
    generated = proposal["generated"]
    expiry = generated + 35 * 3600
    check(
        before.get("chain") == "eip155:11155111" and before.get("contract") == CONTRACT
        and 0 < start < height and 0 < before["source_block"] < source < 2**64
        and 0 < count < 2**32 and re.fullmatch("0x[a-f0-9]{64}", root),
        "invalid renewal scope",
    )
    prior = int(datetime.fromisoformat(before["valid_until"]).timestamp())
    check(0 < prior - generated <= 12 * 3600, "outside the natural renewal window")
    old = root + f"{before['source_block']:064x}{prior:064x}{count:064x}"
    new = root + f"{source:064x}{expiry:064x}{count:064x}"
    topics = [EVENT, root, "0x" + new[66:130]]
    runtime = json.loads(Path(__file__).with_name("registry.json").read_bytes())["runtime_sha256"]

    def inspect(node):
        check(read(node, "eth_chainId", []) == "0xaa36a7", "wrong settlement network")
        tip = read(node, "eth_getBlockByNumber", ["finalized", False])
        check(int(tip["number"], 16) >= height, "renewal not yet finalized")
        logs = read(node, "eth_getLogs", [{
            "address": CONTRACT, "fromBlock": hex(start + 1), "toBlock": hex(height),
            "topics": topics,
        }])
        check(len(logs) == 1, "missing or ambiguous publication")
        event = logs[0]
        txid = event["transactionHash"]
        mined = int(event["blockNumber"], 16)
        check(
            start < mined <= height and re.fullmatch("0x[a-f0-9]{64}", txid)
            and event["address"].lower() == CONTRACT and event["topics"] == topics
            and event["data"] == "0x" + new[130:] and event.get("removed", False) is False,
            "unexpected publication",
        )
        block = read(node, "eth_getBlockByNumber", [hex(mined), False])
        at = int(block["timestamp"], 16)
        check(
            generated <= at < min(prior, proposal["expires"])
            and block["number"] == hex(mined) and re.fullmatch("0x[a-f0-9]{64}", block["hash"]),
            "invalid renewal block or expired prior commitment",
        )
        tx = read(node, "eth_getTransactionByHash", [txid])
        receipt = read(node, "eth_getTransactionReceipt", [txid])
        check(
            receipt["status"] == "0x1" and receipt["transactionHash"] == txid == tx["hash"]
            and tx["chainId"] == "0xaa36a7" and tx["value"] == "0x0"
            and tx["input"] == PUBLISH + new[2:]
            and tx["from"].lower() == receipt["from"].lower() == PUBLISHER
            and tx["to"].lower() == receipt["to"].lower() == CONTRACT
            and tx["blockHash"] == receipt["blockHash"] == block["hash"] == event["blockHash"]
            and tx["blockNumber"] == receipt["blockNumber"] == hex(mined)
            and tx["transactionIndex"] == receipt["transactionIndex"] == event["transactionIndex"]
            and len(receipt["logs"]) == 1,
            "invalid renewal receipt or transaction",
        )
        log = receipt["logs"][0]
        fields = ("address", "topics", "data", "blockNumber", "blockHash",
                  "transactionHash", "transactionIndex", "logIndex")
        check(
            log.get("removed", False) is False and all(log[k] == event[k] for k in fields),
            "renewal receipt disagrees with log",
        )
        code = read(node, "eth_getCode", [CONTRACT, hex(mined)])
        check(hashlib.sha256(bytes.fromhex(code[2:])).hexdigest() == runtime, "wrong registry")
        for h, expected in ((start, old), (mined - 1, old), (mined, new), (height, new)):
            check(read(node, "eth_call", [QUERY, hex(h)]) == expected, "renewal state mismatch")
        return {"txHash": txid, "block": mined, "minedAt": at, "blockHash": block["hash"]}

    return inspect


def verify_renewal(proposal, before, height):
    inspect = renewal_reader(proposal, before, height)
    with ThreadPoolExecutor(2) as pool:
        first, second = pool.map(inspect, NODES)
    check(first == second, "renewal readers disagree")
    return {**first, "readers": 2}
