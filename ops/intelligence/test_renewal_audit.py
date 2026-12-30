import unittest
from datetime import UTC, datetime

from distribution import FIRST_RENEWAL, renewal_mode
from renewal_audit import bind, compare, prepare, save
from test_distribution import Memory


def iso(t):
    return datetime.fromtimestamp(t, UTC).isoformat()


class Tests(unittest.TestCase):
    def setUp(self):
        self.start = 1800000000
        self.before = {
            "release": "b" * 64, "run": "123", "source": 10, "anchorBlock": 100,
            "root": "0x" + "ac" * 32, "membership": "d" * 64,
            "active": 12, "addresses": 10, "until": iso(self.start + 42000),
            "asset": "USDC", "action": "REVIEW", "riskScore": 75, "transactionAuthorized": False,
            "readers": 2, "total": 12, "screening": 4, "overlap": 2, "baseVersion": "e" * 64,
            "observedAction": "review", "observedScore": 75, "baseScore": 0, "baseAction": "allow",
            "probe": {"asset": "USDC", "address": "0x" + "ab" * 20, "tx": "0x" + "ef" * 32, "idx": 1},
            "observedAt": self.start + 60,
            "quality": "unavailable", "degraded": True, "policyVersion": "f" * 64,
            "reasonCodes": ["chain_not_covered", "issuer_restricted"],
        }
        self.after = dict(self.before, release="a" * 64, source=20,
                          until=iso(self.start + 126000), anchorBlock=200,
                          observedAt=self.start + 1200)
        self.pre = {"before": self.before, "proposal": {"run": "123", "root": self.before["root"],
                        "block": 20, "count": 12, "generated": self.start, "expires": self.start + 9000}}
        self.event = {"txHash": "0x" + "12" * 32, "minedAt": self.start + 120, "block": 150, "readers": 2}
        self.timing = {"confirmedAt": self.start + 1100, "activatedAt": self.start + 1110,
                           "release": self.after["release"], "height": 200}

    def test_publication_summary_uses_the_same_times_as_the_independent_audit(self):
        from publication_summary import summarize

        activation = dict(self.timing, previousRoot=self.before["root"])
        settled = dict(proposal=self.pre["proposal"], height=200, minedAt=self.event["minedAt"],
                       mined=dict(tx=self.event["txHash"], block=self.event["block"]),
                       state=[self.after["root"], 20, self.start + 126000, 12])
        row = summarize(self.after, [activation, settled], "123", self.start + 1300)
        report = compare(self.pre, self.event, self.timing, self.after)
        self.assertEqual(row["seconds"], report["seconds"])

    def test_only_same_root_finalized_and_read_back_can_pass(self):
        result = compare(self.pre, self.event, self.timing, self.after)
        self.assertEqual(result["seconds"], {"minedToActivation": 990, "confirmedToActivation": 10,
                                                 "minedToReadback": 1080})
        for changes in ({"source": 10}, {"until": self.before["until"]}, {"readers": 1},
                        {"active": 11}, {"root": "0x" + "02" * 32}, {"membership": "5" * 64},
                        {"probe": {}}, {"observedScore": 0}, {"observedAction": "allow"},
                        {"overlap": 3, "total": 11}, {"total": 4}, {"transactionAuthorized": True},
                        {"observedAt": self.start + 1000}, {"anchorBlock": 149}, {"release": "e"*64}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                compare(self.pre, self.event, self.timing, dict(self.after, **changes))

    def test_watch_only_the_first_live_extension_and_resume_after_an_interrupted_readback(self):
        doc = {"issuer_labels": {"anchor": {"source_block": 10}}}
        pointer = dict(doc, staged={"issuer_labels": {"anchor": None}})
        self.assertEqual(renewal_mode({}, doc, True), "before")
        self.assertEqual(renewal_mode({}, pointer, True), "")
        self.assertEqual(renewal_mode({}, {"issuer_labels": {"anchor": None}}, True), "")
        self.assertEqual(renewal_mode({}, doc, False), "")
        assets = {"renewal-10-before.json": {"state": "uploaded"}}
        self.assertEqual(renewal_mode(assets, doc, False), "recover")
        assets["renewal-10-after.json"] = {"state": "uploaded"}
        self.assertEqual(renewal_mode(assets, {"issuer_labels":{"anchor":{"source_block":15}}}, False), "resume")
        del assets["renewal-10-after.json"]
        nearby = {"generated":iso(self.start), "issuer_labels":{"anchor":{
            "source_block":20, "valid_until":iso(self.start+46000)}}}
        self.assertEqual(renewal_mode(assets, nearby, False), "reserve")
        assets[FIRST_RENEWAL] = {"state": "starter"}
        self.assertEqual(renewal_mode(assets, doc, False), "recover")
        assets[FIRST_RENEWAL] = {"state": "uploaded"}
        self.assertEqual(renewal_mode(assets, doc, False), "")
        self.assertEqual(renewal_mode(assets, doc, True), "")

    def test_resumed_run_keeps_original_activation_time_and_distinguishes_base_changes(self):
        later = dict(self.after, run="456", release="f"*64, anchorBlock=210,
                     observedAt=self.start + 1800)
        self.assertEqual(compare(self.pre, self.event, self.timing, later)["seconds"]["minedToActivation"], 990)
        with self.assertRaises(ValueError):
            compare(self.pre, self.event, self.timing, dict(later, baseVersion="9"*64, baseScore=100,
                    baseAction="block", observedAction="block", observedScore=100))
        # A delayed observation cannot be reported as the original activation.
        recovered = compare(self.pre, self.event, None, later)
        self.assertIsNone(recovered["seconds"]["minedToActivation"])
        self.assertEqual(recovered["seconds"]["minedToReadback"], 1680)

    def test_observations_are_bound_to_the_exact_published_manifest_and_public_probe(self):
        b = self.before
        doc = {"run_id": b["run"], "sha256": b["release"], "issuer_probe": b["probe"],
                   "membership": {"sha256":b["membership"]}, "issuer_labels": {
                       "root": b["root"], "addresses": b["addresses"], "active": b["active"],
                       "anchor": {"block": 100, "source_block": 10, "valid_until": b["until"]}}}
        bind(doc, b)
        for key in ("source", "anchorBlock", "probe", "membership", "release", "run"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                bind(doc, dict(b, **{key: None}))
        from unittest.mock import patch
        with patch("renewal_audit.approval", return_value=self.pre["proposal"]):
            record = prepare(doc, b, self.pre["proposal"])
            backup = {**b, "run":"101", "observedAt":self.start - 3600}
            spare = prepare(doc, backup, self.pre["proposal"], reserve=True)
            self.assertTrue(compare(spare, self.event, self.timing, self.after)["usedReserve"])
            with self.assertRaises(ValueError):
                prepare(doc, {**backup, "source":1}, self.pre["proposal"], reserve=True)
            with self.assertRaises(ValueError):
                prepare(doc, {**backup, "observedAt":self.start-12000}, self.pre["proposal"], reserve=True)
        store = Memory()
        save(store, "renewal-20-before.json", record)
        save(store, "renewal-20-before.json", record)
        with self.assertRaises(ValueError):
            save(store, "renewal-20-before.json", self.after)
        with self.assertRaises(ValueError):
            save(store, "current.json", self.after)

    def test_restart_after_failed_chain_read_never_publishes_an_unverified_result(self):
        import json
        import os
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from unittest.mock import patch

        from renewal_audit import main

        store = Memory()

        def current(row):
            store.assets = {name: {"state": "uploaded"} for name in store.files}
            anchor = {"block": row["anchorBlock"], "source_block": row["source"], "valid_until": row["until"]}
            store.files["current.json"] = json.dumps({
                "run_id": row["run"], "sha256": row["release"], "issuer_probe": row["probe"],
                "membership": {"sha256":row["membership"]}, "issuer_labels": {
                    "root": row["root"], "addresses": row["addresses"], "active": row["active"], "anchor": anchor}
            }).encode()
            os.environ["SAMPLE"] = json.dumps(row)

        with (TemporaryDirectory() as temp, patch("renewal_audit.Release", return_value=store),
              patch("renewal_audit.validate"), patch("renewal_audit.approval", return_value=self.pre["proposal"]),
              patch.dict(os.environ, GITHUB_RUN_ID="123", ISSUER_PROPOSAL=json.dumps(self.pre["proposal"]),
                         GITHUB_STEP_SUMMARY=str(Path(temp) / "summary"))):
            directory = Path(temp)
            current(self.before)
            main("before", directory)
            current(self.after)
            (directory / "activation.json").write_text(json.dumps(self.timing))
            main("activation", directory)
            main("fetch", directory)
            with patch("renewal_chain.verify_renewal", side_effect=TimeoutError), self.assertRaises(TimeoutError):
                main("verify", directory)
            self.assertNotIn(FIRST_RENEWAL, store.files)
            # The next heartbeat has a new digest but the same finalized commitment.
            current(dict(self.after, run="124", release="3"*64, anchorBlock=222))
            main("fetch", directory)
            with patch("renewal_chain.verify_renewal", return_value=self.event) as verify:
                main("verify", directory)
                self.assertEqual(verify.call_args.args[-1], 200)
            main("publish", directory)
            result = json.loads(store.get(FIRST_RENEWAL))
            self.assertEqual(result["after"], self.after)
            self.assertEqual(result["seconds"]["minedToReadback"], 1080)
            self.assertEqual(result["transaction"], self.event)
            self.assertEqual(result["seconds"]["minedToActivation"], 990)
