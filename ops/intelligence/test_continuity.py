import gzip
import io
import json
import os
import unittest
from contextlib import redirect_stdout
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from distribution import activate, approval, canonical, common_probe, public_pointer, publish, settled_anchor, sha
from issuer import project
from reference import membership
from settlement import observe
from test_distribution import Memory
from test_issuer import sample
from verify_online import API, RELEASE, WEB, verify


class ContinuityTests(unittest.TestCase):
    def setUp(self):
        self.mined = {"tx": "0x" + "12" * 32, "block": 490, "hash": "0x" + "cd" * 32}
        self.active = {
            "generated": "2026-12-28T05:58:42Z", "membership": {"file": "membership"},
            "issuer_labels": {"anchor": {"source_block": 100}, "root": "old"},
            "checkpoint": {"file": "a"},
        }
        self.candidate = {
            "generated": "2026-12-28T06:52:10Z", "membership": {"file": "pending"},
            "issuer_labels": {
                "anchor": None, "root": "0x" + "ab" * 32, "active": 1, "chain": "eip155:1",
                "as_of_block": 1100, "expires_at": "2026-12-28T09:30:00Z",
            },
            "run_id": "12", "coverage": {"end": 1100}, "dual_state_reads": True,
            "transaction_authorized": False, "audit": {
                "missing_state_reads": 0, "state_differences": 0, "unverified_mainnet_claims": 0,
            },
            "checkpoint": {"file": "b"}, "anchor_due": True,
            "steps": [dict(name=k, ok=True) for k in ("follow", "receipts", "states")],
        }

    def test_unfinalized_claim_blocks_rotation_until_verified_even_with_no_receipt_backlog(self):
        self.candidate["steps"][1].update(pending=0)
        self.candidate["audit"]["unverified_mainnet_claims"] = 1
        self.assertIsNone(approval(self.candidate, "12"))
        self.assertNotIn("pending_membership", public_pointer(None, self.candidate))
        retained = public_pointer(self.active, self.candidate)
        self.assertEqual(retained, dict(self.active, checkpoint=self.candidate["checkpoint"]))
        self.candidate["audit"]["unverified_mainnet_claims"] = 0
        self.assertTrue(approval(self.candidate, "12"))
        self.assertNotIn("pending_membership", public_pointer(None, self.candidate, "other run"))
        self.assertEqual(public_pointer(retained, self.candidate)["staged"], self.candidate)

    def test_bootstrap_and_rollback_can_sign_without_exposing_an_active_index_before_finality(self):
        class Store(Memory):
            @property
            def assets(self):
                return {n: dict(id=i, name=n, state="uploaded") for i, n in enumerate(self.files)}

            def refresh(self):
                return self

        for rollback in (False, True):
            with self.subTest(rollback=rollback), TemporaryDirectory() as tmp:
                folder = Path(tmp)
                store = Store()
                store.files.clear()

                def save(kind, raw):
                    name = f"{kind}-{sha(raw)}.json.gz"
                    (folder / name).write_bytes(raw)
                    return dict(file=name, size=len(raw), sha256=sha(raw))

                data = sample()
                now = datetime.now(UTC)
                at = (now - timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
                data["generated"] = data["coverage"]["latest"] = at
                data["statuses"][0]["at"] = data["events"][0]["at"] = at
                data["sources"][0]["count"] = 1
                data["sources"].extend(dict(name=k, count=1) for k in ("ofac", "uksl", "trust", "aave", "erc7730"))
                info, labels = project(data)
                info["anchor"] = None
                data.update(issuer_labels=info, labels=labels)
                doc = dict(
                    self.candidate, schema=1, generated=at, sources=data["sources"], coverage=data["coverage"],
                    issuer_labels=info, issuer_probe=labels[0], checkpoint=save("checkpoint", b"resume"),
                    membership=save("membership", membership(labels)), totals=dict(facts=1, states=1, issuer_events=1),
                    audit=dict(self.candidate["audit"], generated=at, verified_facts=1, state_reads=1, events=1, receipts={}),
                )
                doc.update(save("evidence", gzip.compress(canonical(data))))
                (folder / "new.json").write_bytes(canonical(doc))
                if rollback:
                    before = (now - timedelta(minutes=40)).strftime("%Y-%m-%dT%H:%M:%SZ")
                    prior = dict(doc, generated=before, run_id="11", audit=dict(doc["audit"], generated=before))
                    del prior["membership"]
                    store.put("current.json", canonical(prior))
                    (folder / "previous.json").write_bytes(canonical(prior))
                output = folder / "output"
                blocked = Store()
                blocked.files = store.files.copy()
                with patch.dict(os.environ, GITHUB_RUN_ID="12", GITHUB_OUTPUT=str(output), ISSUER_STAGE_ALLOWED="false"):
                    publish(blocked, folder)
                    self.assertNotIn("pending_membership", json.loads(blocked.get("current.json")))
                    self.assertFalse(output.exists())
                with patch.dict(os.environ, GITHUB_RUN_ID="12", GITHUB_OUTPUT=str(output), ISSUER_STAGE_ALLOWED="true"):
                    publish(store, folder)
                    pending = json.loads(store.get("current.json"))
                    self.assertIsNone(pending["issuer_labels"]["anchor"])
                    self.assertNotIn("membership", pending)
                    self.assertNotIn("staged", pending)
                    self.assertTrue(output.is_file())
                    outputs = dict(line.split("=", 1) for line in output.read_text().splitlines())
                    self.assertEqual(outputs.get("required"), "true")
                    self.assertNotIn("monitor", outputs)
                    proposal = json.loads(outputs["proposal"])
                    self.assertEqual(proposal, approval(doc, "12"))

                    def read(url, *limits):
                        if url in (API, WEB):
                            return canonical({k: pending[k] for k in ("sha256", "totals", "issuer_labels")})
                        if url == WEB + "?format=gzip&sha256=" + pending["sha256"]:
                            return store.get(pending["file"])
                        self.assertTrue(url.startswith(RELEASE))
                        return store.get(url.removeprefix(RELEASE))

                    pointer = json.loads((folder / "pointer.json").read_bytes())
                    with patch("verify_online.read", side_effect=read), redirect_stdout(io.StringIO()):
                        self.assertEqual(verify(pointer, False, ready=True), "no_confirmed_sample")
                    observed = {"height": 500, "state": [
                        proposal["root"], proposal["block"], proposal["generated"] + 35 * 3600, 1,
                    ]}
                    observed.update(proposal=proposal, mined=self.mined, transaction_index=2, event_index=7)
                    (folder / "settled.json").write_bytes(canonical(observed))
                    with patch.dict(os.environ, ISSUER_PROPOSAL=outputs["proposal"], ISSUER_MINED=json.dumps(self.mined)):
                        activate(store, folder)
                    current = json.loads(store.get("current.json"))
                    self.assertEqual(current["membership"], doc["membership"])
                    self.assertEqual(current["issuer_labels"]["anchor"]["source_block"], proposal["block"])
                    self.assertFalse(current["anchor_due"])
                    self.assertNotIn("pending_membership", current)
                    self.assertEqual(json.loads(store.get("standby.json")), pending)

    def test_pending_rotation_does_not_replace_verified_evidence_or_membership(self):
        current = public_pointer(self.active, self.candidate)
        for key in ("issuer_labels", "generated", "membership"):
            self.assertEqual(current[key], self.active[key])
        self.assertEqual(current["staged"], self.candidate)
        repeated = public_pointer(current, dict(self.candidate, run_id="next"))
        self.assertNotIn("staged", repeated["staged"])
        self.assertEqual(repeated["staged"]["run_id"], "next")
        self.assertEqual(public_pointer(repeated, self.active), self.active)

    def test_failed_source_cannot_stage_a_tree_when_the_signing_job_will_be_blocked(self):
        self.candidate["steps"].append(dict(name="ofac", ok=False, error="HTTP 503"))
        self.assertIsNone(approval(self.candidate, "12"))
        self.assertNotIn("staged", public_pointer(self.active, self.candidate))

    def test_unknown_chain_state_cannot_retire_a_working_release_or_enable_signing(self):
        failed = dict(self.candidate, anchor_due=False)
        failed.pop("membership")
        self.assertEqual(public_pointer(self.active, failed), dict(self.active, checkpoint=failed["checkpoint"]))

    def test_partial_receipts_only_advance_resume_checkpoint(self):
        empty = dict(self.candidate, issuer_labels=dict(self.candidate["issuer_labels"], active=0))
        self.assertNotIn("staged", public_pointer(self.active, empty))
        running = public_pointer(self.active, self.candidate)
        partial = dict(self.candidate, checkpoint={"file": "c"},
                       steps=[dict(name="receipts", ok=False, pending=12)])
        self.assertEqual(public_pointer(self.active, partial), dict(self.active, checkpoint=partial["checkpoint"]))
        self.assertEqual(public_pointer(running, partial),
                         dict(running, staged=dict(self.candidate, checkpoint=partial["checkpoint"])))

    def test_settlement_requires_exact_root_source_count_expiry_and_fresh_evidence(self):
        p = dict(root="r", block=200, count=34, generated=1000, expires=2000)
        until = 1000 + 35 * 3600
        for state in (None, ("other", 200, until, 34), ("r", 199, until, 34),
                      ("r", 200, until+1, 34), ("r", 200, until, 33)):
            self.assertIsNone(settled_anchor(p, 500, state, 1200))
        exact = ("r", 200, until, 34)
        self.assertIsNone(settled_anchor(p, 500, exact, 2000))
        a = settled_anchor(p, 500, exact, 1200)
        self.assertEqual((a["block"], a["source_block"]), (500, 200))
        self.assertEqual(datetime.fromisoformat(a["valid_until"]).timestamp(), until)
        self.assertEqual(a["chain"], "eip155:11155111")

    def test_common_probe_skips_addresses_with_one_changed_asset(self):
        a = ["USDC", "a", "tx1", 1]
        b = ["USDT", "b", "tx2", 2]
        old = gzip.compress(canonical([a, b]))
        new = gzip.compress(canonical([a, ["USDT", "a", "tx3", 3], b]))
        self.assertEqual(common_probe(old, new)["address"], "b")
        self.assertIsNone(common_probe(old, gzip.compress(b"[]")))

    def test_finality_must_converge_and_cannot_skip_past_another_writer(self):
        p = dict(root="r", block=200, count=34, generated=1000, expires=2000)
        exact = ("r", 200, 127000, 34)
        with (patch("settlement.time.time", return_value=1200),
              patch("settlement.time.sleep"),
              patch("settlement.confirmed", side_effect=[
                  ValueError("unsettled"), (500, ("r", 199, 9900, 34)),
                  (520, exact), (521, ("other", 201, 127010, 34)),
              ])):
            self.assertEqual(observe(p), {"height": 520, "state": exact})
            with self.assertRaisesRegex(ValueError, "unexpected commitment"):
                observe(p)

    def test_rebind_only_the_current_proposal_after_finality(self):
        class Store(Memory):
            assets = {"current.json": {"state": "uploaded"}}

            def refresh(self):
                return self

        store = Store()

        def save(prefix, body):
            name = f"{prefix}-{sha(body)}.json.gz"
            store.put(name, body)
            return dict(file=name, size=len(body), sha256=sha(body))

        generated = self.candidate["generated"]
        doc = dict(self.candidate, schema=1, run_id="12", coverage={"end": 200},
                   transaction_authorized=False, dual_state_reads=True,
                   sources=[dict(name=k, count=1) for k in
                            ("ofac", "uksl", "aave", "erc7730", "trust", "ethereum")],
                   steps=[dict(name=k, ok=True) for k in ("follow", "receipts", "states")],
                   totals=dict(facts=1, states=1, issuer_events=1),
                   audit=dict(generated=generated, verified_facts=1, state_differences=0,
                              missing_state_reads=0, unverified_mainnet_claims=0,
                              receipts={}, state_reads=1, events=1))
        doc["issuer_labels"].update(
            root="0x" + "ab" * 32, chain="eip155:1", active=1, as_of_block=200,
            expires_at="2026-12-28T09:30:00Z", anchor={"source_block": 100},
        )
        data = {k: doc[k] for k in ("coverage", "sources", "generated", "issuer_labels")}
        data["labels"] = [{"asset": "USDC", "address": "a", "tx": "tx", "idx": 1}]
        doc.update(save("evidence", gzip.compress(canonical(data))))
        doc["checkpoint"] = save("checkpoint", b"resume")
        doc["membership"] = save("membership", gzip.compress(canonical([["USDC","a","tx",1]])))
        store.put("current.json", canonical(doc))
        proposal = approval(doc, "12")
        now = proposal["generated"] + 1000
        observed = {"height": 500, "state": [
            proposal["root"], 200, proposal["generated"] + 35 * 3600, 1,
        ]}
        with (TemporaryDirectory() as temp, patch("distribution.time.time", return_value=now),
              patch.dict(os.environ, GITHUB_RUN_ID="12", ISSUER_PROPOSAL=json.dumps(proposal),
                         ISSUER_MINED=json.dumps(self.mined))):
            complete = dict(observed, proposal=proposal, mined=self.mined, transaction_index=2, event_index=7)
            for bad in (observed, dict(complete, mined=dict(self.mined, block=491)),
                        dict(complete, proposal=dict(proposal, run="11")), dict(complete, event_index=-1)):
                (Path(temp)/"settled.json").write_bytes(canonical(bad))
                with self.assertRaisesRegex(ValueError, "settlement evidence"):
                    activate(store, Path(temp))
            observed = dict(complete, confirmedAt=now-8)
            (Path(temp)/"settled.json").write_bytes(canonical(observed))
            activate(store, Path(temp))
            updated = json.loads(store.get("current.json"))
            timing = json.loads((Path(temp)/"activation.json").read_bytes())
            self.assertEqual(timing["previousRoot"], doc["issuer_labels"]["root"])
            self.assertEqual(timing["release"], updated["sha256"])
            self.assertFalse(updated["anchor_due"])
            self.assertEqual(updated["issuer_labels"]["anchor"]["source_block"], 200)
            self.assertEqual(updated["membership"], doc["membership"])
            self.assertEqual(updated["checkpoint"], doc["checkpoint"])
            self.assertEqual(json.loads(store.get("standby.json")), doc)
            with self.assertRaisesRegex(ValueError, "superseded"):
                activate(store, Path(temp))
