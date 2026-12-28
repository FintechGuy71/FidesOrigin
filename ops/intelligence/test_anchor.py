import unittest
from datetime import UTC, datetime
from unittest.mock import patch

from anchor import CONTRACT, inspect_anchor

T = datetime(2026, 12, 26, 11, tzinfo=UTC)
SUMMARY = {
    "chain": "eip155:1",
    "root": "0x" + "ab" * 32,
    "active": 10,
    "as_of_block": 27000000,
    "expires_at": "2026-12-26T14:00:00Z",
}
STATE = (SUMMARY["root"], 26999990, int(T.timestamp()) + 18 * 3600, 10)


class AnchorTests(unittest.TestCase):
    def test_crossing_the_window_during_packaging_must_match_the_writer(self):
        state = (*STATE[:2], int(T.timestamp()) + 12 * 3600, STATE[3])
        with patch("anchor.confirmed", return_value=(500, state)):
            self.assertFalse(inspect_anchor(SUMMARY, T, T.replace(hour=10, minute=59))[1])
            self.assertTrue(inspect_anchor(SUMMARY, T, T)[1])

    def test_disagreement_or_pending_deployment_is_not_an_empty_contract(self):
        def reply(node, method, params):
            if method == "eth_chainId":
                return "0xaa36a7"
            if method == "eth_getCode":
                return "0x55" if pending and params[-1] == "latest" else "0x"
            return {
                "number": "0x80",
                "timestamp": hex(int(datetime.now(UTC).timestamp()) - 5),
                "hash": "0x" + ("11" if split and "tenderly" in node else "22") * 32,
            }

        with patch("anchor.rpc", side_effect=reply):
            for pending, split in [(True, False), (False, True), (False, False)]:
                self.assertEqual(
                    inspect_anchor(SUMMARY, T), (None, not (pending or split))
                )

    def test_only_an_audited_current_build_can_request_a_signature(self):
        from distribution import approval

        doc = {
            "issuer_labels": {**SUMMARY, "anchor": None},
            "generated": "2026-12-26T11:00:00Z",
            "coverage": {"end": SUMMARY["as_of_block"]},
            "dual_state_reads": True,
            "steps": [
                {"name": name, "ok": True} for name in ("follow", "receipts", "states")
            ],
            "audit": {
                "missing_state_reads": 0,
                "unverified_mainnet_claims": 0,
                "state_differences": 0,
            },
            "transaction_authorized": False,
            "anchor_due": True,
            "run_id": "12",
        }
        self.assertEqual(approval(doc, "12")["root"], SUMMARY["root"])
        self.assertIsNone(approval(doc, "13"))
        self.assertIsNone(approval(dict(doc, dual_state_reads=False), "12"))
        self.assertIsNone(approval(dict(doc, anchor_due=False), "12"))
        self.assertIsNone(approval(dict(doc, issuer_labels=None), "12"))
        doc["steps"][-1]["ok"] = False
        self.assertIsNone(approval(doc, "12"))

    def test_only_matching_unexpired_finalized_state_can_activate(self):
        with patch("anchor.confirmed", return_value=(500, STATE)):
            status, due = inspect_anchor(SUMMARY, T)
            self.assertEqual(status["contract"], CONTRACT)
            self.assertEqual(status["block"], 500)
            self.assertFalse(due)
            self.assertEqual(
                inspect_anchor(dict(SUMMARY, root="0x" + "dd" * 32), T), (None, True)
            )
            self.assertEqual(
                inspect_anchor(dict(SUMMARY, as_of_block=2), T), (None, False)
            )

    def test_reader_failure_does_not_request_a_signature(self):
        with patch("anchor.confirmed", side_effect=OSError()):
            self.assertEqual(inspect_anchor(SUMMARY, T), (None, False))
        with patch("anchor.confirmed", return_value=(500, None)):
            self.assertEqual(inspect_anchor(SUMMARY, T), (None, True))

    def test_no_early_replay_or_automatic_emptying_on_bad_source(self):
        with patch("anchor.confirmed", return_value=(500, STATE)):
            self.assertEqual(inspect_anchor(dict(SUMMARY, active=9), T), (None, False))
            self.assertEqual(
                inspect_anchor(
                    dict(SUMMARY, as_of_block=STATE[1], root="0x" + "cd" * 32), T
                ),
                (None, False),
            )
        with patch(
            "anchor.confirmed",
            return_value=(500, (*STATE[:2], int(T.timestamp()) - 120, 10)),
        ):
            self.assertEqual(inspect_anchor(SUMMARY, T), (None, True))
