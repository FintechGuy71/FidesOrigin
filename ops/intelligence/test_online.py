import hashlib
import json
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from issuer import _leaf
from verify_online import verify


class ReadbackTests(unittest.TestCase):
    def test_checks_actual_membership_and_fails_on_mismatch(self):
        sample = {
            "asset": "USDC",
            "address": "0x" + "ab" * 20,
            "tx": "0x" + "cd" * 32,
            "idx": 5,
        }
        sibling = b"a" * 32
        a, b = sorted((_leaf(sample), sibling))
        root = "0x" + hashlib.sha256(b"\1" + a + b).hexdigest()
        until = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
        summary = {
            "anchor": {"valid_until": until},
            "expires_at": until,
            "active": 2,
            "root": root,
        }
        doc = {
            "generated": until,
            "sha256": "de" * 32,
            "totals": {},
            "issuer_labels": summary,
        }
        label = dict(
            sample,
            code="ISSUER_RESTRICTED",
            action="REVIEW",
            proof=["0x" + sibling.hex()],
        )
        result = dict(
            doc,
            transaction_authorized=False,
            chain="eip155:1",
            stale=False,
            labels=[label],
        )
        expected = dict(doc, issuer_probe=sample)

        def fetch(url):
            return json.dumps(result if "address=" in url else doc).encode()

        with patch("verify_online.read", side_effect=fetch) as calls:
            verify(expected, False)
            self.assertEqual(calls.call_count, 3)
            expected["staged"] = {
                "generated": until,
                "issuer_labels": {"root": "0x" + _leaf(sample).hex(), "active": 1, "expires_at": until},
                "coverage": {"end": 123},
            }
            result["issuer_transition"] = {
                "root": "0x" + _leaf(sample).hex(), "active": 1, "expires_at": until,
                "generated": until, "source_block": 123,
                "proofs": [{"asset": sample["asset"], "proof": []}],
            }
            verify(expected, False)
            result["issuer_transition"]["proofs"][0]["proof"] = label["proof"]
            with self.assertRaisesRegex(ValueError, "transition proof"):
                verify(expected, False)
            del expected["staged"], result["issuer_transition"]
            label["idx"] += 1
            with self.assertRaises(ValueError):
                verify(expected, False)
            label["idx"] -= 1
            label["proof"] = []
            with self.assertRaises(ValueError):
                verify(expected, False)

    def test_existing_archive_can_still_be_read_back(self):
        doc = {"generated": "before", "sha256": "cd" * 32, "totals": {}}
        with patch(
            "verify_online.read", return_value=json.dumps(doc).encode()
        ) as calls:
            verify(doc, False)
            self.assertEqual(calls.call_count, 2)
