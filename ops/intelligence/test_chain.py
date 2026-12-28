import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from chain import decode_log, receipt_events
from store import connect

TX = "0x" + "f55a6ef2938f6b00cf95e692e228f9e71b118aeb8608c95aff395e7f617b58b7"
HASH = "0x" + "ba542a5f3f1393d3523f15ed70fa8f11490c1742c07801ac3b582266f189d932"
WHO = "0xcb1de8312df58e2982e89d35ab6c104e4b47dfff"
LOG: dict = {
    "address": "0xdac17f958d2ee523a2206206994597c13d831ec7",
    "blockNumber": "0x19738d3",
    "blockHash": HASH,
    "transactionHash": TX,
    "logIndex": "0xa",
    "topics": [
        "0x" + "42e160154868087d6bfdc0ca23d96a1c1cfa32f1b72ba9ba27b69b98a0d819dc"
    ],
    "data": "0x" + "0" * 24 + WHO[2:],
    "blockTimestamp": "0x6b2abf97",
    "removed": False,
}
RCPT = {
    "transactionHash": TX,
    "blockNumber": LOG["blockNumber"],
    "blockHash": HASH,
    "status": "0x1",
    "logs": [LOG],
}


class Ethereum(unittest.TestCase):
    def test_archive_null_logs_and_header_use_secondary_with_verified_receipt(self):
        from contextlib import closing

        from chain import HISTORICAL, SECOND, evidence, fill_history, init_chain
        from net import MissingRPCResult

        def read(node, method, args):
            if method == "eth_chainId":
                return "0x1"
            if node == HISTORICAL:
                raise MissingRPCResult()
            self.assertEqual(node, SECOND)
            if method == "eth_getLogs":
                return [LOG]
            self.assertEqual(method, "eth_getBlockByNumber")
            return {"hash": HASH, "number": args[0], "timestamp": LOG["blockTimestamp"]}

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            init_chain(db)
            with db:
                db.execute(
                    "INSERT INTO windows VALUES(?,?,?,?)",
                    (26687700, 26688000, HASH, "a"),
                )
            bad = dict(RCPT, logs=[dict(LOG, data="0x" + "0" * 24 + "a" * 40)])
            with self.assertRaisesRegex(ValueError, "receipt contradicts"):
                fill_history(db, read, 1, lambda tx: bad)
            self.assertEqual(evidence(db)["coverage"]["start"], 26687700)
            self.assertEqual(fill_history(db, read, 1, lambda tx: RCPT), 100)
            self.assertEqual(evidence(db)["coverage"]["start"], 26687600)

    def test_pruned_logs_need_an_independent_receipt_even_with_missing_rpc(self):
        from contextlib import closing

        from chain import HISTORICAL, PUBLIC, SECOND, evidence, fill_history, init_chain
        from net import MissingRPCResult, PrunedHistory

        def read(node, method, args):
            if method == "eth_chainId":
                return "0x1"
            if method == "eth_getLogs":
                if node == HISTORICAL:
                    raise PrunedHistory()
                self.assertEqual(node, SECOND)
                return [LOG]
            if method == "eth_getTransactionReceipt":
                self.assertNotEqual(node, SECOND)
                if node == PUBLIC or not available:
                    raise MissingRPCResult()
                return RCPT
            return {"hash": HASH, "number": args[0], "timestamp": LOG["blockTimestamp"]}

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            init_chain(db)
            with db:
                db.execute(
                    "INSERT INTO windows VALUES(?,?,?,?)",
                    (26687700, 26688000, HASH, "a"),
                )
            available = False
            with self.assertRaises(MissingRPCResult):
                fill_history(db, read, 1)
            self.assertEqual(evidence(db)["coverage"]["start"], 26687700)
            available = True
            self.assertEqual(fill_history(db, read, 1), 100)

    def test_archive_backup_is_independent_and_never_discards_observed_logs(self):
        from contextlib import closing

        from chain import HISTORICAL, PUBLIC, SECOND, evidence, fill_history, init_chain
        from net import MissingRPCResult, PrunedHistory

        backup = "https://ethereum.public.blockpi.network/v1/rpc/public"
        receipts = []
        logs = []

        def read(node, method, args):
            if method == "eth_chainId":
                return "0x1" if node != backup else network
            if method == "eth_getLogs":
                logs.append(node)
                if node == HISTORICAL:
                    raise PrunedHistory()
                if node == SECOND and backup_logs:
                    raise MissingRPCResult()
                return [LOG]
            if method == "eth_getTransactionReceipt":
                receipts.append(node)
                if node == PUBLIC and malformed:
                    raise ValueError("malformed receipt")
                if node == receipt_source:
                    return RCPT
                raise MissingRPCResult()
            return {"hash": HASH, "number": args[0], "timestamp": LOG["blockTimestamp"]}

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            init_chain(db)
            with db:
                db.execute("INSERT INTO windows VALUES(?,?,?,?)", (26687700, 26688000, HASH, "a"))
            backup_logs, malformed, network, receipt_source = False, False, "0x1", None
            with self.assertRaises(MissingRPCResult):
                fill_history(db, read, 1)
            self.assertEqual(logs, [HISTORICAL, SECOND])
            self.assertEqual(receipts, [PUBLIC, HISTORICAL, backup])
            self.assertEqual(evidence(db)["coverage"]["start"], 26687700)
            malformed, receipt_source = True, backup
            with self.assertRaisesRegex(ValueError, "malformed receipt"):
                fill_history(db, read, 1)
            self.assertEqual(receipts[-1], PUBLIC)
            malformed, network = False, "0x2"
            with self.assertRaisesRegex(ValueError, "wrong archive network"):
                fill_history(db, read, 1)
            self.assertEqual(evidence(db)["coverage"]["start"], 26687700)
            network, backup_logs = "0x1", True
            receipts.clear()
            with self.assertRaises(MissingRPCResult):
                fill_history(db, read, 1)
            self.assertNotIn(backup, receipts)
            self.assertEqual(logs[-1], backup)
            backup_logs = False
            self.assertEqual(fill_history(db, read, 1), 100)
            self.assertEqual(receipts[-1], backup)
            self.assertEqual(evidence(db)["coverage"]["start"], 26687600)

    def test_archive_backup_logs_need_an_independent_receipt_and_correct_header(self):
        from contextlib import closing

        from chain import ARCHIVE_BACKUP, PUBLIC, evidence, fill_history, init_chain
        from net import MissingRPCResult

        checks = []

        def read(node, method, args):
            if method == "eth_chainId":
                checks.append(node)
                return "0x1"
            if method == "eth_getTransactionReceipt":
                self.assertEqual(node, PUBLIC)
                return RCPT
            if node != ARCHIVE_BACKUP:
                raise MissingRPCResult()
            if method == "eth_getLogs":
                return [LOG]
            self.assertEqual(method, "eth_getBlockByNumber")
            return {"hash": HASH, "number": height, "timestamp": LOG["blockTimestamp"]}

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            init_chain(db)
            with db:
                db.execute(
                    "INSERT INTO windows VALUES(?,?,?,?)", (26687700, 26688000, HASH, "a")
                )
            height = hex(26687700)
            with self.assertRaisesRegex(ValueError, "invalid archive anchor"):
                fill_history(db, read, 1)
            self.assertEqual(evidence(db)["coverage"]["start"], 26687700)
            checks.clear()
            height = hex(26687699)
            self.assertEqual(fill_history(db, read, 1), 100)
            self.assertEqual(checks.count(ARCHIVE_BACKUP), 1)
            self.assertEqual(evidence(db)["coverage"]["start"], 26687600)

    def test_pruned_history_keeps_verified_usdt_destruction_at_zero_address(self):
        from contextlib import closing

        from chain import (
            HISTORICAL,
            PUBLIC,
            SECOND,
            evidence,
            fill_history,
            init_chain,
            verify_states,
        )
        from net import PrunedHistory

        # Mainnet block 25,594,383. Tether destroyed a balance held at address(0).
        log = dict(
            LOG,
            topics=[
                "0x"
                + "61e6e66b0d6339b2980aecc6ccc0039736791f0ccde9ed512e789a7fbdd698c6"
            ],
            data="0x" + "0" * 118 + "f0b2b7bc12",
            blockNumber="0x1868a0f",
            blockHash="0x"
            + "fc2acb2b41d5a57a68bf42ff58bbeb292774a3760ba0742b977312433c3e996f",
            blockTimestamp="0x6a61d767",
            transactionHash="0x"
            + "34440fc209f3e8ccc2d0e561700916dce8167d2c85ff6f76cad3648330b1b6a6",
            logIndex="0x1f4",
        )
        receipt = dict(
            RCPT,
            transactionHash=log["transactionHash"],
            blockNumber=log["blockNumber"],
            blockHash=log["blockHash"],
            logs=[log],
        )

        def read(node, method, args):
            if method == "eth_chainId":
                return "0x1"
            if method == "eth_getLogs":
                if node == HISTORICAL:
                    raise PrunedHistory()
                self.assertEqual(node, SECOND)
                return [log]
            if method == "eth_getTransactionReceipt":
                self.assertEqual(node, PUBLIC)
                return receipt
            self.assertEqual(method, "eth_getBlockByNumber")
            return {"hash": HASH, "number": args[0], "timestamp": LOG["blockTimestamp"]}

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            init_chain(db)
            with db:
                db.execute(
                    "INSERT INTO windows VALUES(?,?,?,?)",
                    (25594391, 25594491, HASH, "a"),
                )
            receipt["logs"] = [dict(log, data=LOG["data"] + log["data"][66:])]
            with self.assertRaisesRegex(ValueError, "receipt contradicts"):
                fill_history(db, read, 1)
            self.assertEqual(evidence(db)["coverage"]["start"], 25594391)
            receipt["logs"] = [log]
            self.assertEqual(fill_history(db, read, 1), 100)
            info = evidence(db)
            self.assertEqual(info["coverage"]["segments"], [[25594291, 25594491]])
            (event,) = info["events"]
            self.assertEqual(event["address"], "0x" + "0" * 40)
            self.assertEqual(event["kind"], "destroyed")
            self.assertEqual(verify_states(db, read), 0)
            self.assertEqual(evidence(db)["statuses"], [])

    def test_receipt_contract_signature_and_transaction(self):
        (event,) = receipt_events(RCPT, TX)
        self.assertEqual(
            (
                event["asset"],
                event["address"],
                event["kind"],
                event["block"],
                event["at"],
            ),
            ("USDT", WHO, "restricted", 26687699, "2026-12-22T18:21:11Z"),
        )
        for bad in [
            dict(RCPT, status="0x0"),
            dict(RCPT, transactionHash=HASH),
            dict(RCPT, logs=[dict(LOG, removed=True)]),
            dict(RCPT, logs=[dict(LOG, data="0x" + "0" * 64)]),
            dict(RCPT, blockHash=TX),
        ]:
            with self.assertRaises(ValueError):
                receipt_events(bad, TX)
        self.assertEqual(
            receipt_events(dict(RCPT, logs=[dict(LOG, address=WHO)]), TX), []
        )

    def test_anchored_window_replay_and_partial_failure(self):
        from contextlib import closing

        from chain import evidence, follow

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            head = [26687699]

            def read(url, method, params):
                if method == "eth_chainId":
                    return "0x1"
                if method == "eth_getBlockByNumber":
                    n = head[0] if params[0] == "finalized" else int(params[0], 16)
                    return {
                        "number": hex(n),
                        "hash": HASH,
                        "timestamp": LOG["blockTimestamp"],
                    }
                if method == "eth_getTransactionReceipt":
                    return RCPT
                if method == "eth_getLogs":
                    if head[0] > 26687699:
                        raise OSError("offline")
                    return [LOG]
                raise AssertionError(method)

            follow(db, read, clock=1797963671)
            self.assertEqual(len(evidence(db)["events"]), 1)
            follow(db, read, clock=1797963671)
            self.assertEqual(len(evidence(db)["events"]), 1)
            head[0] += 10
            with self.assertRaises(OSError):
                follow(db, read, clock=1797963671)
            self.assertEqual(evidence(db)["coverage"]["end"], 26687699)

    def test_backfill_validates_each_claim_and_never_extends_coverage(self):
        from contextlib import closing

        from backfill import claims, reconcile
        from chain import evidence
        from store import publish

        f = {
            "chain": "eip155:1",
            "asset": "USDT",
            "address": WHO,
            "entity": "Tether",
            "ref": TX,
            "label": "reported_restricted",
            "details": {"block": 26687699, "at": "2026-12-22T18:21:11Z"},
        }
        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            publish(
                db,
                "trust",
                {
                    "version": "a",
                    "published": "",
                    "url": "",
                    "facts": [f, dict(f, asset="USDC")],
                    "meta": {},
                },
            )

            def fetch(group):
                return {TX: RCPT}

            reconcile(db, fetch, 26687700)
            self.assertEqual(len(evidence(db)["events"]), 1)
            self.assertEqual(evidence(db)["coverage"]["segments"], [])
            self.assertEqual(sorted(claims(db).values()), ["matched", "mismatch"])
            self.assertEqual(reconcile(db, fetch, 26687700), 0)

    def test_state_read_is_atomic_when_secondary_disagrees(self):
        from contextlib import closing

        from chain import (
            MULTICALL,
            PUBLIC,
            SECOND,
            evidence,
            init_chain,
            insert_event,
            verify_states,
        )
        from eth_abi import decode, encode

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            init_chain(db)
            with db:
                insert_event(db, decode_log(LOG))
                insert_event(db, dict(decode_log(LOG), address="0x" + "f" * 40, idx=11))
                db.execute(
                    "INSERT INTO windows VALUES(?,?,?,?)",
                    (26687698, 26687699, HASH, "2026-12-22T18:21:11Z"),
                )
            secondary = [True, False]
            visited = []

            def read(node, method, params):
                if method == "eth_getBlockByNumber":
                    return {"hash": HASH}
                self.assertEqual(params[0]["to"], MULTICALL)
                self.assertEqual(params[1], hex(26687699))
                (calls,) = decode(
                    ["(address,bool,bytes)[]"], bytes.fromhex(params[0]["data"][10:])
                )
                self.assertEqual(len(calls), 2)
                self.assertEqual(calls[0][2].hex(), "e47d6060" + LOG["data"][2:])
                visited.append(node)
                values = [True, True] if node == PUBLIC else secondary
                return (
                    "0x"
                    + encode(
                        ["(bool,bytes)[]"],
                        [[(True, encode(["bool"], [v])) for v in values]],
                    ).hex()
                )

            with self.assertRaisesRegex(ValueError, "independent state"):
                verify_states(db, read)
            self.assertEqual(evidence(db)["statuses"], [])
            secondary[1] = True
            self.assertEqual(verify_states(db, read), 2)
            self.assertTrue(evidence(db)["statuses"][0]["restricted"])
            self.assertEqual(verify_states(db, read), 0)
            self.assertEqual(verify_states(db, read, force=True), 2)
            self.assertEqual(visited, [PUBLIC, SECOND] * 3)

    def test_verified_backscan_prioritizes_downtime_and_rejects_a_missing_known_event(
        self,
    ):
        from contextlib import closing

        from chain import evidence, fill_history, init_chain, insert_event

        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            init_chain(db)
            with db:
                insert_event(db, decode_log(LOG))
                db.executemany(
                    "INSERT INTO windows VALUES(?,?,?,?)",
                    [(26686000, 26687698, HASH, "a"), (26687700, 26688000, HASH, "b")],
                )
            reply: list[dict] = []

            def read(url, method, args):
                if method == "eth_chainId":
                    return "0x1"
                if method == "eth_getTransactionReceipt":
                    return RCPT
                if method == "eth_getBlockByNumber":
                    return {
                        "hash": HASH,
                        "number": args[0],
                        "timestamp": LOG["blockTimestamp"],
                    }
                self.assertEqual(int(args[0]["fromBlock"], 16), 26687699)
                return reply

            with self.assertRaises(ValueError):
                fill_history(db, read, 1)
            self.assertEqual(len(evidence(db)["coverage"]["segments"]), 2)
            reply.append(LOG)
            fill_history(db, read, 1)
            self.assertEqual(
                evidence(db)["coverage"]["segments"], [[26686000, 26688000]]
            )
            self.assertEqual(len(evidence(db)["events"]), 1)

    def test_missing_receipt_does_not_starve_other_finalized_work(self):
        from contextlib import closing

        from backfill import claims, reconcile
        from store import publish

        f = {
            "chain": "eip155:1",
            "asset": "USDT",
            "address": WHO,
            "entity": "Tether",
            "ref": TX,
            "label": "reported_restricted",
            "details": {"block": 26687699, "at": "2026-12-22T18:21:11Z"},
        }
        with TemporaryDirectory() as tmp, closing(connect(Path(tmp))) as db:
            publish(
                db,
                "trust",
                {
                    "version": "a",
                    "published": "",
                    "url": "",
                    "facts": [
                        f,
                        dict(f, ref=HASH, details={"block": 26687700}),
                        dict(f, ref="future", details={"block": 26687800}),
                    ],
                    "meta": {},
                },
            )
            for _ in range(2):
                reconcile(
                    db, lambda txs: {TX: RCPT} if TX in txs else {}, 26687750, limit=1
                )
            self.assertEqual(list(claims(db).values()), ["matched"])
