import unittest

from publication_summary import summarize


class PublicationSummaryTests(unittest.TestCase):
    def setUp(self):
        self.root = "0x" + "cd" * 32
        self.activation = dict(previousRoot="0x" + "ab" * 32, release="12" * 32,
                               height=500, confirmedAt=2001, activatedAt=2010)
        self.settled = dict(proposal=dict(run="123", generated=1000), height=500,
                            state=[self.root, 200, 127000, 3509], minedAt=1100,
                            mined=dict(tx="0x" + "de" * 32, block=490))
        self.sample = dict(root=self.root, source=200, release="12" * 32, readers=2,
                           until="1970-01-02T11:16:40Z", total=3534, transactionAuthorized=False,
                           action="REVIEW", riskScore=75, observedScore=75)

    def test_times_only_the_matching_rotation(self):
        result = summarize(self.sample, [self.activation, self.settled], "123", 2100)
        self.assertEqual(result["kind"], "rotation")
        self.assertEqual(result["eligibleFrom"], "1970-01-01T23:16:40Z")
        self.assertEqual(result["seconds"], dict(minedToActivation=910, confirmedToActivation=9,
                                                  minedToReadback=1000))
        self.assertEqual(result["uniqueAddresses"], 3534)

    def test_no_transaction_or_same_root_is_not_acceptance(self):
        observed = summarize(self.sample, None, "123", 2100)
        self.assertEqual(observed["kind"], "observation")
        self.assertNotIn("seconds", observed)
        self.assertNotIn("tx", observed)
        self.activation["previousRoot"] = self.root
        row = summarize(self.sample, [self.activation, self.settled], "123", 2100)
        self.assertEqual(row["kind"], "same-root publication")
        self.activation["previousRoot"] = None
        self.assertEqual(summarize(self.sample, [self.activation, self.settled], "123", 2100)["kind"],
                         "publication")

    def test_missing_times_and_failed_readbacks_stay_unknown(self):
        timing = [self.activation, self.settled]
        self.assertIsNone(summarize(None, timing, "123", 2100)["seconds"]["minedToReadback"])
        for stamp in (None, 0, 3000):
            self.settled["minedAt"] = stamp
            seconds = summarize(self.sample, timing, "123", 2100)["seconds"]
            self.assertEqual(seconds, dict(minedToReadback=None, minedToActivation=None,
                                           confirmedToActivation=9))

    def test_never_mix_different_transactions_or_invalid_observations(self):
        timing = [self.activation, self.settled]
        for change in (dict(source=199), dict(root="0x" + "ab"*32), dict(release="21"*32),
                       dict(until="1970-01-02T12:00:00Z"), dict(observedAt=2000), dict(observedAt=2101)):
            with self.subTest(change=change):
                row = summarize({**self.sample, **change}, timing, "123", 2100)
                self.assertIn("readbackIssue", row)
                self.assertNotIn("uniqueAddresses", row)
                self.assertIsNone(row["seconds"]["minedToReadback"])
                self.assertEqual(row["seconds"]["confirmedToActivation"], 9)
                self.assertEqual(row["eligibleFrom"], "1970-01-01T23:16:40Z")
        for change in (dict(readers=1), dict(transactionAuthorized=True), dict(observedScore=0)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                summarize({**self.sample, **change}, timing, "123", 2100)
        with self.assertRaises(ValueError):
            summarize(self.sample, timing, "124", 2100)
        with self.assertRaises(ValueError):
            summarize(self.sample, timing, "123", 2000)

    def test_reuse_the_original_strict_observation_time(self):
        sample = dict(self.sample, observedAt=2091)
        row = summarize(sample, [self.activation, self.settled], "123", 2100)
        self.assertEqual(row["seconds"]["minedToReadback"], 991)
        self.assertEqual(row["readbackAt"], 2091)

    def test_job_summary_is_not_a_renewal_receipt(self):
        from publication_summary import render

        row = summarize(self.sample, [self.activation, self.settled], "123", 2100)
        summary = render(row)
        self.assertIn("rotation", summary)
        self.assertIn("1970-01-01T23:16:40Z", summary)
        self.assertIn("910", summary)
        self.assertNotIn("issuer-renewal-first.json", summary)
