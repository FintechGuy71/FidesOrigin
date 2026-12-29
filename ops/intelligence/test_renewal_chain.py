"""Recorded Sepolia publication at block 12,428,335, reduced to the audited fields."""

import json
import unittest
from pathlib import Path
from unittest.mock import patch

from anchor import CONTRACT, NODES
from renewal_chain import verify_renewal

ROOT = "0x" + "c4773fa05a2696185902c0a843e2cef8a70c22f0ba083d34036cae74d4f974b4"
TX = "0x" + "1e33ada851e685afcffcd454ae69f84efd036038eeb23d9fc58aa55023670173"
HASH = "0x" + "23b8d37be91b0d1251d6beeb17e9a0991adb8a83be1af6144028b8fa58d78d6a"
OWNER = "0x5f6ae278e7a62e64f9f467a91b693f372b84a374"
MINED = 12428335
HEIGHT = 12428357
PROPOSAL = {
    "block": 26727062, "root": ROOT, "count": 3472, "generated": 1798440730, "expires": 1798450439,
}
BEFORE = {
    "block": 12428268, "source_block": 26720225, "valid_until": "2026-12-28T18:51:46Z",
    "chain": "eip155:11155111", "contract": CONTRACT,
}
OLD = ROOT + f"{26720225:064x}{1798483906:064x}{3472:064x}"
NEW = ROOT + f"{26727062:064x}{1798566730:064x}{3472:064x}"
LOG = {
    "address": CONTRACT, "blockNumber": hex(MINED), "blockHash": HASH, "transactionHash": TX,
    "transactionIndex": "0x70", "logIndex": "0x1ee", "removed": False, "data": "0x" + NEW[130:],
    "topics": [
        "0x" + "18df0967a5a9650f23622a34a82d2e4bd1ae5303a970833e7120156c61191436",
        ROOT, "0x" + NEW[66:130],
    ],
}


def response(node, method, params):
    common = {"blockNumber": hex(MINED), "blockHash": HASH, "from": OWNER,
              "to": CONTRACT, "transactionIndex": "0x70"}
    if method == "eth_getBlockByNumber":
        if params[0] == "finalized":
            return {"number": hex(HEIGHT)}
        return {"number": hex(MINED), "timestamp": hex(1798440780), "hash": HASH}
    if method == "eth_call":
        return OLD if int(params[1], 16) < MINED else NEW
    if method == "eth_getCode":
        # The pinned solc 0.8.26 artifact embeds the runtime at byte offset 1051.
        creation = json.loads(Path(__file__).with_name("registry.json").read_bytes())["creation"]
        return "0x" + creation[2 * 1051:]
    return {
        "eth_chainId": "0xaa36a7",
        "eth_getLogs": [LOG.copy()],
        "eth_getTransactionByHash": dict(common, hash=TX, chainId="0xaa36a7", value="0x0",
                                         input="0x832d4c1a" + NEW[2:]),
        "eth_getTransactionReceipt": dict(common, transactionHash=TX, logs=[LOG.copy()], status="0x1"),
    }[method]


class RenewalChainTests(unittest.TestCase):
    def test_finalized_same_root_extension(self):
        with patch("renewal_chain.rpc", side_effect=response) as rpc:
            result = verify_renewal(PROPOSAL, BEFORE, HEIGHT)
        self.assertEqual({call.args[0] for call in rpc.call_args_list}, set(NODES))
        self.assertEqual(result["txHash"], TX)
        self.assertEqual(result["block"], MINED)
        self.assertEqual(result["minedAt"], 1798440780)
        self.assertEqual(result["readers"], 2)

    def test_not_a_live_renewal(self):
        with patch("renewal_chain.rpc", side_effect=response):
            for previous in (
                dict(BEFORE, valid_until="2026-12-28T06:53:00Z"),
                dict(BEFORE, valid_until="2026-12-28T19:52:10Z"),
                dict(BEFORE, source_block=PROPOSAL["block"]),
                dict(BEFORE, contract="0x" + "00" * 20),
                dict(BEFORE, block=MINED),
            ):
                with self.subTest(previous=previous), self.assertRaises(ValueError):
                    verify_renewal(PROPOSAL, previous, HEIGHT)
            with self.assertRaises(ValueError):
                verify_renewal(PROPOSAL, BEFORE, HEIGHT + 1)

    def test_one_reader_cannot_attest_a_rotation_or_disputed_transaction(self):
        def changed(node, method, params):
            value = response(node, method, params)
            return tamper(value) if node == NODES[1] and target == method else value

        for target, tamper in (
            ("eth_getLogs", lambda logs: [dict(logs[0], removed=True)]),
            ("eth_getLogs", lambda logs: [dict(logs[0], data="0x")]),
            ("eth_getBlockByNumber", lambda b: dict(b, timestamp=hex(1798483906))),
            ("eth_getTransactionReceipt", lambda r: dict(r, logs=[])),
            ("eth_getTransactionReceipt", lambda r: dict(r, status="0x0")),
            ("eth_getTransactionByHash", lambda tx: dict(tx, input="0x")),
            ("eth_getTransactionByHash", lambda tx: dict(tx, value="0x1")),
            ("eth_call", lambda x: x.replace(ROOT, "0x" + "11" * 32) if x == OLD else x),
        ):
            with (self.subTest(target=target), patch("renewal_chain.rpc", side_effect=changed),
                  self.assertRaises(ValueError)):
                verify_renewal(PROPOSAL, BEFORE, HEIGHT)

    def test_a_transient_archive_read_retries_only_the_missed_call(self):
        calls = []
        def intermittent(node, method, params):
            if node == NODES[0]:
                calls.append(method)
                if method == "eth_getCode" and calls.count(method) == 1:
                    raise ValueError("missing Sepolia response")
            return response(node, method, params)

        with patch("renewal_chain.rpc", side_effect=intermittent), patch("time.sleep"):
            self.assertEqual(verify_renewal(PROPOSAL, BEFORE, HEIGHT)["txHash"], TX)
        self.assertEqual(calls.count("eth_getCode"), 2)
        self.assertEqual(calls.count("eth_getLogs"), 1)
