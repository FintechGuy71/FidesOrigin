import unittest
from unittest.mock import patch

from eth_utils import keccak

from anchor import CONTRACT, NODES
import settlement


class IssuerReceiptTests(unittest.TestCase):
    def setUp(self):
        self.proposal = dict(root="0x" + "ab" * 32, block=200, count=34, generated=1000, expires=2000)
        self.mined = {"tx": "0x" + "12" * 32, "block": 490, "hash": "0x" + "cd" * 32}
        self.header = dict(hash=self.mined["hash"], number=hex(490), transactions=[self.mined["tx"]])
        self.link = dict(transactionHash=self.mined["tx"], blockHash=self.mined["hash"],
                         blockNumber=hex(490), transactionIndex="0x0")
        self.event = {
            **self.link, "address": CONTRACT, "removed": False, "logIndex": "0x7",
            "topics": ["0x" + keccak(text="Published(bytes32,uint64,uint64,uint32)").hex(),
                       self.proposal["root"], "0x" + format(200, "064x")],
            "data": "0x" + format(127000, "064x") + format(34, "064x"),
        }
        self.receipt = {
            **self.link, "status": "0x1", "to": CONTRACT, "contractAddress": None,
            "from": "0x5f6ae278e7a62e64f9f467a91b693f372b84a374", "logs": [self.event],
        }

    def settle(self, *, height=500, header=None, receipt=None, mined=None):
        def answer(node, method, params):
            if method == "eth_getTransactionReceipt":
                self.assertEqual(params, [self.mined["tx"]])
                return self.receipt if node == NODES[0] or receipt is None else receipt
            self.assertEqual((method, params), ("eth_getBlockByNumber", [hex(490), False]))
            return self.header if node == NODES[0] or header is None else header

        snapshot = dict(height=height, state=(self.proposal["root"], 200, 127000, 34))
        with patch("settlement.observe", return_value=snapshot), patch("settlement.rpc", side_effect=answer):
            return settlement.settle(self.proposal, self.mined if mined is None else mined)

    def test_both_finalized_readers_must_confirm_the_mined_event(self):
        result = self.settle()
        self.assertEqual(result["mined"], self.mined)
        self.assertEqual(result["proposal"], self.proposal)
        self.assertEqual((result["transaction_index"], result["event_index"]), (0, 7))
        for bad in (dict(status="0x0"), {"from": CONTRACT}, dict(to=None),
                    dict(blockHash="0x" + "ef" * 32), dict(transactionIndex="0x2"),
                    dict(logs=[]), dict(logs=[self.event] * 2)):
            with self.subTest(receipt=bad), self.assertRaises(ValueError):
                self.settle(receipt={**self.receipt, **bad})

    def test_block_time_is_reported_only_when_both_readers_agree(self):
        self.header["timestamp"] = hex(1100)
        self.assertEqual(self.settle()["minedAt"], 1100)
        for timestamp in (None, hex(1101), "invalid", "0x0"):
            with self.subTest(timestamp=timestamp):
                # Diagnostic gaps cannot change the receipt or stop activation.
                result = self.settle(header=dict(self.header, timestamp=timestamp))
                self.assertIsNone(result["minedAt"])
                self.assertEqual(result["event_index"], 7)

    def test_transient_read_failure_only_retries_the_original_hash(self):
        with patch("settlement.rpc", side_effect=[TimeoutError(), self.receipt, self.header]) as reads, \
                patch("settlement.time.sleep"):
            state = (self.proposal["root"], 200, 127000, 34)
            self.assertEqual(settlement.verify_mined(NODES[0], self.mined, state), (0, 7, None))
            self.assertEqual(reads.call_args_list[0], reads.call_args_list[1])

    def test_snapshot_alone_cannot_replace_a_canonical_receipt(self):
        for bad in (dict(removed=True), dict(transactionHash="wrong"), dict(topics=[]),
                    dict(address="wrong"), dict(data=self.event["data"][:-1] + "9")):
            with self.subTest(event=bad), self.assertRaises(ValueError):
                self.settle(receipt=dict(self.receipt, logs=[dict(self.event, **bad)]))
        with self.assertRaises(ValueError):
            self.settle(height=489)
        with self.assertRaises(ValueError):
            self.settle(header=dict(self.header, transactions=[]))
        with self.assertRaises(ValueError):
            self.settle(header=dict(self.header, hash="0x" + "de" * 32))
        with self.assertRaises(ValueError):
            self.settle(mined={})
