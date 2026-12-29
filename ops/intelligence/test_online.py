import gzip
import hashlib
import io
import json
import unittest
from contextlib import redirect_stdout
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from issuer import _leaf, project
from test_issuer import sample as issuer_sample
from verify_online import API, POOL, RELEASE, WEB, verify


class ReadbackTests(unittest.TestCase):
    def recovery(self, expired):
        files = {}

        def save(kind, data):
            raw = gzip.compress(json.dumps(data).encode())
            sha = hashlib.sha256(raw).hexdigest()
            name = f"{kind}-{sha}.json.gz"
            files[RELEASE + name] = raw
            return dict(file=name, size=len(raw), sha256=sha)

        now = datetime.now(UTC)

        def version(old):
            data = issuer_sample()
            at = (now - timedelta(minutes=10 if old else 1)).strftime("%Y-%m-%dT%H:%M:%SZ")
            data["generated"] = data["coverage"]["latest"] = at
            for row in (data["events"][0], data["statuses"][0]):
                row.update(at=at)
                if old:
                    row.update(address="0x" + "98" * 20)
            info, labels = project(data)
            info["anchor"] = None
            if old:
                info["anchor"] = dict(valid_until=(
                    now + timedelta(hours=-1 if expired else 1)
                ).isoformat())
            data.update(issuer_labels=info, labels=labels)
            members = [[r[k] for k in ("asset", "address", "tx", "idx")] for r in labels]
            return dict(
                save("evidence", data), membership=save("membership", members), issuer_labels=info,
                issuer_probe=labels[0], sources=data["sources"], generated=at, totals={},
                coverage=data["coverage"], transaction_authorized=False, anchor_due=not old,
            )

        active, stage = version(True), version(False)
        files[API] = files[WEB] = json.dumps(active).encode()
        files[WEB + "?format=gzip&sha256=" + active["sha256"]] = files[RELEASE + active["file"]]
        expected = dict(active, staged=stage, issuer_probe=None)
        files[RELEASE + "current.json"] = json.dumps(expected).encode()
        transition = dict(generated=stage["generated"], source_block=stage["coverage"]["end"],
                          active=1, root=stage["issuer_labels"]["root"], proofs=[],
                          expires_at=stage["issuer_labels"]["expires_at"])
        files[API + "?chain=eip155:1&address=" + POOL] = json.dumps(dict(
            active, chain="eip155:1", address=POOL, stale=False, labels=[], issuer_transition=transition,
        )).encode()
        return expected, files

    def test_recovery_checks_public_assets_and_service_without_claiming_dual_proof(self):
        for expired, reason in ((True, "expired_base"), (False, "no_common_sample")):
            expected, files = self.recovery(expired)
            stage = expected["staged"]
            with (self.subTest(reason=reason),
                  patch("verify_online.read", side_effect=lambda url, *limits: files[url])):
                log = io.StringIO()
                with redirect_stdout(log):
                    self.assertEqual(verify(expected, False, ready=True), reason)
                self.assertIn("recovery", log.getvalue())
                self.assertNotIn("Production readback passed", log.getvalue())
                service = (WEB + "?format=gzip&sha256=" + expected["sha256"] if expired
                           else API + "?chain=eip155:1&address=" + POOL)
                for url in (RELEASE + stage["file"], RELEASE + stage["membership"]["file"], service):
                    with patch.dict(files, {url: b"{}"}), self.assertRaises(ValueError):
                        verify(expected, False, ready=True)

    def test_recovery_rejects_a_valid_digest_for_the_wrong_set_of_members(self):
        expected, files = self.recovery(True)
        expected["staged"]["membership"] = expected["membership"]
        files[RELEASE + "current.json"] = json.dumps(expected).encode()
        with (patch("verify_online.read", side_effect=lambda url, *limits: files[url]),
              self.assertRaisesRegex(ValueError, "membership")):
            verify(expected, False, ready=True)

    def test_expiring_anchor_during_same_root_signing_still_requires_a_fresh_candidate(self):
        expected, files = self.recovery(True)
        expected.pop("staged")
        expected["anchor_due"] = True
        files[RELEASE + "current.json"] = json.dumps(expected).encode()
        with (patch("verify_online.read", side_effect=lambda url, *limits: files[url]),
              redirect_stdout(io.StringIO())):
            self.assertEqual(verify(expected, False, ready=True), "expired_base")
            with self.assertRaisesRegex(ValueError, "invalid package"):
                files[RELEASE + expected["membership"]["file"]] = b"stale"
                verify(expected, False, ready=True)

    def test_recovery_cannot_substitute_for_an_available_common_sample(self):
        expected, files = self.recovery(False)
        expected["membership"] = expected["staged"]["membership"]
        files[RELEASE + "current.json"] = json.dumps(expected).encode()
        with (patch("verify_online.read", side_effect=lambda url, *limits: files[url]),
              self.assertRaisesRegex(ValueError, "common sample")):
            verify(expected, False, ready=True)

    def test_stale_public_pointer_does_not_count_as_a_signing_readback(self):
        until = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
        expired = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
        for deadline in (expired, until):
            old = {
                "sha256": "de" * 32, "generated": expired, "totals": {},
                "issuer_labels": dict(anchor={"valid_until": until}, expires_at=deadline, active=1),
            }
            candidate = {"issuer_labels": dict(expires_at=until, active=2)}
            expected = dict(old, issuer_probe=None, staged=candidate)
            with (self.subTest(deadline=deadline),
                  patch("verify_online.read", return_value=json.dumps(old).encode()),
                  self.assertRaisesRegex(ValueError, "pointer")):
                verify(expected, False, ready=True)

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
