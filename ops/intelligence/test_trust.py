"""Publisher-shaped fixtures for historical issuer event reports."""

import json
import unittest
from collections import Counter

from trust import trust

BASE = "https://trustsniffer.github.io/trustsniffer-security-research/data/"
TRACKER = "https://trustsniffer.com/usdt-freeze-tracker"
RELEASE: dict = {
    "time_utc": "2017-11-28T16:59:39Z",
    "action": "released",
    "token": "USDT",
    "network": "ethereum",
    "address": "0x" + "Ab" * 20,
    "tx_hash": "0x" + "aa" * 32,
    "block": 4638882,
}


def transport(events, edit=None):
    manifest = {
        "publisher": "TrustSniffer",
        "license": "CC BY 4.0",
        "homepage": TRACKER,
        "generated_at": "2026-12-23T06:10:12.782Z",
        "first_action": events[0]["time_utc"],
        "latest_action": events[-1]["time_utc"],
        "files": {
            "stablecoin-freeze-events": {
                "rows": len(events),
                **{
                    "by_" + k: Counter(r[k] for r in events)
                    for k in ("network", "token", "action")
                },
            }
        },
    }
    if edit:
        edit(manifest)
    files = {
        BASE + "dataset-manifest.json": json.dumps(manifest).encode(),
        BASE + "stablecoin-freeze-events.jsonl": b"".join(
            json.dumps(r).encode() + b"\n" for r in events
        ),
    }
    return lambda url, **kwargs: (files[url], {})


class TestReports(unittest.TestCase):
    def test_release_is_a_report_with_source_and_block(self):
        snapshot = trust(transport([RELEASE]))
        self.assertEqual(snapshot["published"], "2026-12-23")
        self.assertEqual(
            snapshot["meta"]["attribution"], "TrustSniffer (" + TRACKER + ")"
        )
        self.assertEqual(
            snapshot["facts"],
            [
                {
                    "chain": "eip155:1",
                    "address": "0x" + "ab" * 20,
                    "label": "reported_released",
                    "entity": "Tether",
                    "asset": "USDT",
                    "ref": "0x" + "aa" * 32,
                    "details": {"block": 4638882, "at": "2017-11-28T16:59:39Z"},
                }
            ],
        )

    def test_manifest_cannot_be_mixed_with_different_release(self):
        for edit in (
            lambda m: m.update(license="proprietary"),
            lambda m: m.update(publisher="other"),
            lambda m: m.update(homepage="https://example.org"),
            lambda m: m.update(generated_at="2111-12-10T00:00:00Z"),
            lambda m: m.update(first_action="2021-12-09T00:00:00Z"),
            lambda m: m["files"]["stablecoin-freeze-events"].update(rows=2),
            lambda m: m["files"]["stablecoin-freeze-events"].update(
                by_token={"USDC": 1}
            ),
        ):
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                trust(transport([RELEASE], edit))

    def test_quarantines_implausible_blocks_and_bad_tron_checksums(self):
        token = dict(
            RELEASE,
            network="tron",
            tx_hash="b" * 64,
            action="frozen",
            address="TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
            block=82001234,
            time_utc="2026-07-01T15:16:13Z",
        )
        bad_token = dict(token, address=token["address"][:-1] + "m", tx_hash="d" * 64)
        bad_block = dict(
            RELEASE,
            token="USDC",
            action="frozen",
            tx_hash="0x" + "c" * 64,
            block=89475985,
            time_utc=token["time_utc"],
        )
        snapshot = trust(transport([RELEASE, token, bad_token, bad_block]))
        self.assertEqual(
            snapshot["meta"]["quarantined"], {"eth_slot": 1, "tron_address": 1}
        )
        self.assertEqual(len(snapshot["facts"]), 2)
        tron = snapshot["facts"][1]
        self.assertEqual(
            (tron["chain"], tron["address"], tron["ref"], tron["label"]),
            ("tron", token["address"], token["tx_hash"], "reported_restricted"),
        )

    def test_event_dedup_and_multi_address_transactions(self):
        another = dict(RELEASE, address="0x" + "c7" * 20)
        snapshot = trust(
            transport(
                [RELEASE, dict(RELEASE, address=RELEASE["address"].lower()), another]
            )
        )
        self.assertEqual(snapshot["meta"]["duplicates"], 1)
        self.assertEqual(len(snapshot["facts"]), 2)
        with self.assertRaises(ValueError):
            trust(transport([RELEASE, dict(RELEASE, block=4638883)]))

    def test_rejects_unknown_network_or_malformed_evidence(self):
        for change in (
            {"network": "newnetwork"},
            {"token": "USDX"},
            {"token": "USDT", "network": "base"},
            {"action": "other"},
            {"tx_hash": "bad"},
            {"block": False},
            {"address": "bad"},
            {"time_utc": "2017-11-28T16:59:39"},
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                trust(transport([dict(RELEASE, **change)]))
