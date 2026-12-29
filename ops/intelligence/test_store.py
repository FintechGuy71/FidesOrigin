import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from store import connect, mark_failed, publish, snapshot

SAMPLE = {
    "chain": "tron",
    "address": "T123",
    "label": "official_listing",
    "entity": "ofac:1",
    "asset": "TRX",
    "ref": "f1",
    "details": {"profile_id": "1"},
}


def release(version, *facts, day="2026-01-02"):
    return {
        "version": version,
        "published": day,
        "url": "https://ofac.treasury.gov",
        "facts": list(facts),
        "meta": {},
    }


class Releases(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = connect(Path(tmp.name))
        self.addCleanup(self.db.close)

    def test_trust_generation_is_monotonic_even_when_the_body_is_republished(self):
        from test_trust import RELEASE, transport
        from trust import trust

        def report(at, event=RELEASE):
            return trust(transport([event], lambda m: m.update(
                generated_at="2026-12-23T" + at + "Z"
            )))

        change = dict(RELEASE, address="0x" + "cd" * 20)
        self.assertEqual(publish(self.db, "trust", report("16:00:00")), (1, 0))
        self.assertEqual(publish(self.db, "trust", report("19:00:00.123")), (0, 0))
        self.assertEqual(publish(self.db, "trust", report("19:00:00.123")), (0, 0))
        replaced_manifest = report("19:00:00.123")
        replaced_manifest["meta"]["manifest_sha256"] = "ff" * 32
        with self.assertRaises(ValueError):
            publish(self.db, "trust", replaced_manifest)
        for at in ("19:00:00.122", "19:00:00.123", "15:00:00"):
            with self.subTest(at=at), self.assertRaises(ValueError):
                publish(self.db, "trust", report(at, change))
        source = snapshot(self.db)["sources"][0]
        self.assertEqual(source["meta"]["generated_at"], "2026-12-23T19:00:00.123Z")
        self.assertTrue(source["checked"])
        self.assertEqual(publish(self.db, "trust", report("19:00:00.124", change)), (1, 1))

    def test_matching_sources_one_record_each_and_replay_is_idempotent(self):
        version = release("v1", SAMPLE)
        self.assertEqual(publish(self.db, "ofac", version), (1, 0))
        self.assertEqual(publish(self.db, "ofac", version), (0, 0))
        publish(self.db, "uksl", version)
        self.assertEqual(
            [f["source"] for f in snapshot(self.db)["facts"]], ["ofac", "uksl"]
        )

    def test_reject_regression_but_record_withdrawals_and_relists(self):
        publish(self.db, "ofac", release("v1", SAMPLE))
        for bad in [
            release("v2", SAMPLE, day="2026-01-01"),
            release("v1", dict(SAMPLE, asset="BTC")),
            release("v2"),
            release("v2", SAMPLE, SAMPLE),
        ]:
            with self.assertRaises(ValueError):
                publish(self.db, "ofac", bad)
        mark_failed(self.db, "ofac", "broken")
        self.assertFalse(snapshot(self.db)["sources"][0]["ok"])
        other = dict(SAMPLE, ref="f2")
        self.assertEqual(publish(self.db, "ofac", release("v2", other)), (1, 1))
        self.assertEqual(publish(self.db, "ofac", release("v3", other, SAMPLE)), (1, 0))
        self.assertEqual(publish(self.db, "ofac", None), (0, 0))
        self.assertEqual(len(snapshot(self.db)["facts"]), 3)
        self.assertEqual(snapshot(self.db)["facts"][0]["end_version"], "v2")
        with self.assertRaises(ValueError):
            publish(self.db, "ofac", release("v1", SAMPLE))

    def test_modification_time_cannot_move_back_on_the_same_publication_day(self):
        current = release("v1", SAMPLE)
        current["meta"]["modified_at"] = "2026-01-02T19:00:00+00:00"
        publish(self.db, "ofac", current)
        older = release("v2", SAMPLE)
        older["meta"]["modified_at"] = "2026-01-02T16:00:00+00:00"
        with self.assertRaises(ValueError):
            publish(self.db, "ofac", older)
