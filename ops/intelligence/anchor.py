"""Read only the isolated Sepolia commitment. The signing job has a separate trust boundary."""

import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from http.client import HTTPException
from pathlib import Path
from urllib.request import Request, build_opener

from eth_utils import keccak
from net import NoRedirect

CONTRACT = "0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7"
NODES = (
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://sepolia.gateway.tenderly.co",
)
QUERY = {"to": CONTRACT, "data": "0x" + keccak(text="snapshot()")[:4].hex()}


def rpc(node, method, params):
    if node not in NODES or method not in (
        "eth_chainId",
        "eth_getBlockByNumber",
        "eth_getCode",
        "eth_call",
        "eth_getLogs",
        "eth_getTransactionByHash",
        "eth_getTransactionReceipt",
    ):
        raise ValueError("unexpected public read")
    body = json.dumps(
        {"id": 1, "jsonrpc": "2.0", "method": method, "params": params}
    ).encode()
    req = Request(
        node, body, {"Content-Type": "application/json", "Accept-Encoding": "identity"}
    )
    with build_opener(NoRedirect).open(req, timeout=10) as res:
        data = json.loads(res.read(131072))
    if (
        data.get("id") != 1
        or data.get("jsonrpc") != "2.0"
        or "error" in data
        or data.get("result") is None
    ):
        raise ValueError("missing Sepolia response")
    return data["result"]


def confirmed():
    def finalized(node):
        if rpc(node, "eth_chainId", []) != "0xaa36a7":
            raise ValueError("wrong settlement network")
        return int(
            rpc(node, "eth_getBlockByNumber", ["finalized", False])["number"], 16
        )

    def state(node):
        block = rpc(node, "eth_getBlockByNumber", [hex(height), False])
        if (
            block["number"] != hex(height)
            or not re.fullmatch("0x[a-f0-9]{64}", block["hash"])
            or not 0
            <= datetime.now(UTC).timestamp() - int(block["timestamp"], 16)
            <= 7200
        ):
            raise ValueError("bad finalized header")
        code = rpc(node, "eth_getCode", [CONTRACT, hex(height)])
        if code != rpc(node, "eth_getCode", [CONTRACT, "latest"]):
            raise ValueError("unsettled registry code")
        if code == "0x":
            return block["hash"], None
        artifact = json.loads(
            Path(__file__).with_name("registry.json").read_text(encoding="utf-8")
        )
        if (
            hashlib.sha256(bytes.fromhex(code.removeprefix("0x"))).hexdigest()
            != artifact["runtime_sha256"]
        ):
            raise ValueError("unexpected registry runtime")
        result = rpc(node, "eth_call", [QUERY, hex(height)])
        if not re.fullmatch("0x[a-f0-9]{256}", result) or result != rpc(
            node, "eth_call", [QUERY, "latest"]
        ):
            raise ValueError("unsettled registry")
        return block["hash"], (
            result[:66],
            *(int(result[i : i + 64], 16) for i in (66, 130, 194)),
        )

    with ThreadPoolExecutor(2) as pool:
        height = min(pool.map(finalized, NODES))
        first, second = pool.map(state, NODES)
    if first != second:
        raise ValueError("Sepolia readers disagree")
    return height, first[1]


def inspect_anchor(summary, now, generated=None):
    # Distinguish an empty deployment address from unavailable or conflicting readers.
    try:
        block, state = confirmed()
        if state is None:
            return None, True
        root, source, until, count = state
        head = summary["as_of_block"]
        if not 0 < source <= head:
            return None, False
        if root != summary["root"]:
            return None, source < head
        if count != summary["active"]:
            return None, False
        remaining = until - now.timestamp()
        if remaining <= 0:
            return None, source < head
        return {
            "chain": "eip155:11155111",
            "contract": CONTRACT,
            "block": block,
            "source_block": source,
            "valid_until": datetime.fromtimestamp(until, UTC)
            .isoformat()
            .replace("+00:00", "Z"),
        }, until <= int((generated or now).timestamp()) + 12 * 3600 and source < head
    except (
        OSError,
        HTTPException,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        OverflowError,
    ):
        return None, False
