"""Historical fallback never authorizes production acceptance."""

import unittest
from unittest.mock import patch

from renewal_chain import verify_renewal
from renewal_rehearsal import rehearse
from test_renewal_chain import BEFORE, HEIGHT, NODES, PROPOSAL, TX, response


class RehearsalTests(unittest.TestCase):
    def test_two_archives(self):
        with patch("renewal_chain.rpc", side_effect=response):
            self.assertEqual(rehearse()["archiveReaders"], 2)

    @patch("time.sleep")
    def test_pruned_history_is_rehearsal_only(self, _sleep):
        def pruned(node, method, params):
            if method == target and node == NODES[0]:
                raise ValueError("missing Sepolia response")
            value = response(node, method, params)
            if method == "eth_getBlockByNumber" and params[0] != "finalized":
                value["transactions"] = [""] * 112 + [TX]
            return value

        for target in ("eth_getLogs", "eth_getCode", "eth_call", "eth_getTransactionReceipt"):
            with self.subTest(target=target), patch("renewal_chain.rpc", side_effect=pruned):
                with self.assertRaises(ValueError):
                    verify_renewal(PROPOSAL, BEFORE, HEIGHT)
                history = rehearse()
                self.assertEqual(history["archiveReaders"], 1)
                self.assertEqual(history["blockReaders"], 2)
                self.assertEqual(history["txHash"], TX)

    @patch("time.sleep")
    def test_missing_or_conflicting_evidence_fails(self, _sleep):
        def bad(node, method, params):
            if method == "eth_getCode" and (node == NODES[0] or case == "both"):
                raise ValueError("missing Sepolia response")
            value = response(node, method, params)
            if node == NODES[0]:
                if method == "eth_getBlockByNumber" and params[0] != "finalized":
                    value["transactions"] = [""] * 112 + ["" if case == "index" else TX]
                    if case == "hash":
                        value["hash"] = "0x" + "00" * 32
                if method == "eth_getTransactionReceipt" and case == "status":
                    value["status"] = "0x0"
                if method == "eth_chainId" and case == "chain":
                    raise ValueError("missing chain")
            return value

        for case in ("both", "index", "hash", "status", "chain"):
            with (self.subTest(case=case), patch("renewal_chain.rpc", side_effect=bad),
                  self.assertRaises(ValueError)):
                rehearse()
