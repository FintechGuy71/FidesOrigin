import unittest

from issuer import project

ADDRESS = "0x" + "11" * 20
TX = "0x" + "01" * 32
HEAD = "0x" + "aa" * 32
TIME = "2026-12-26T10:49:00Z"
EVENT = {
    "asset": "USDC",
    "address": ADDRESS,
    "tx": TX,
    "idx": 7,
    "block": 102,
    "block_hash": "0x" + "bb" * 32,
    "kind": "restricted",
    "at": "2026-12-26T10:47:11Z",
}
STATE = {
    "asset": "USDC",
    "address": ADDRESS,
    "restricted": True,
    "block": 110,
    "hash": HEAD,
    "at": TIME,
}


def sample():
    return {
        "generated": "2026-12-26T10:50:00Z",
        "coverage": {
            "start": 100,
            "end": 110,
            "head": 110,
            "latest": TIME,
            "segments": [[100, 110]],
        },
        "events": [dict(EVENT)],
        "statuses": [dict(STATE)],
        "facts": [],
        "sources": [{"name": "ethereum", "ok": True, "version": HEAD}],
    }


class IssuerLabels(unittest.TestCase):
    def test_corrupted_arrays_and_conflicting_head_are_not_empty_releases(self):
        for count, status_count in [(0, 1), (1, 0)]:
            d = sample()
            d["sources"][0].update(count=count, meta={"statuses": status_count})
            with self.assertRaises(ValueError):
                project(d)
        d = sample()
        d["events"] = {}
        d["statuses"] = []
        with self.assertRaises(ValueError):
            project(d)

    def test_fresh_state_refresh_alone_keeps_the_same_commitment(self):
        before = sample()
        after = sample()
        after["coverage"].update(
            end=111, head=111, latest="2026-12-26T10:49:12Z", segments=[[100, 111]]
        )
        after["sources"][0]["version"] = TX
        after["statuses"][0].update(hash=TX, block=111, at=after["coverage"]["latest"])
        first, old = project(before)
        second, new = project(after)
        self.assertEqual(first["root"], second["root"])
        self.assertNotEqual(first["expires_at"], second["expires_at"])
        self.assertNotEqual(old[0]["state_block"], new[0]["state_block"])

    def test_incomplete_or_conflicting_data_cannot_look_like_revocation(self):
        for field, value in (
            ("events", []),
            ("statuses", []),
            ("events", [EVENT, EVENT]),
            ("statuses", [STATE, STATE]),
            ("sources", []),
            ("sources", [{"name": "ethereum", "version": HEAD, "ok": False}]),
            ("generated", "2026-12-26T13:49:00Z"),
            ("generated", "2026-12-26T10:48:59Z"),
        ):
            d = sample()
            d[field] = value
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                project(d)
        for changes in [
            {"restricted": False},
            {"restricted": 1},
            {"chain": "tron"},
            {"block": 101},
            {"block": 111},
            {"hash": TX},
            {"at": "2026-12-26T10:47:10Z"},
            {"at": "2026-12-26T10:50:00Z"},
        ]:
            d = sample()
            d["statuses"][0].update(changes)
            with self.subTest(state=changes), self.assertRaises(ValueError):
                project(d)

    def test_age_bound_uses_the_earliest_state_and_latest_contiguous_segment(self):
        d = sample()
        d["events"][0]["at"] = "2026-12-25T07:00:00Z"
        s = d["statuses"][0]
        s.update(block=105, hash=TX, at="2026-12-25T07:50:01Z")
        self.assertEqual(project(d)[0]["expires_at"], "2026-12-26T10:50:01Z")
        s["at"] = "2026-12-25T07:50:00Z"
        with self.assertRaises(ValueError):
            project(d)
        s["at"] = "2026-12-25T07:50:01Z"
        d["coverage"]["segments"] = [[100, 105], [109, 110]]
        with self.assertRaises(ValueError):
            project(d)

    def test_invalid_issuer_identity_or_event_is_rejected(self):
        for changes in [
            {"chain": "eip155:137"},
            {"kind": "unknown"},
            {"asset": "other"},
            {"asset": "USDC", "kind": "destroyed"},
            {"address": "0x" + "0" * 40},
            {"tx": "0xabc"},
            {"block_hash": "0xabc"},
            {"idx": -1},
            {"idx": 2**32},
            {"idx": True},
            {"block": 111},
            {"at": "bad"},
        ]:
            d = sample()
            d["events"][0].update(changes)
            with self.subTest(event=changes), self.assertRaises(ValueError):
                project(d)

    def test_sparse_history_needs_an_active_exact_ethereum_receipt_match(self):
        d = sample()
        d["sources"].append({"name": "trust", "ok": True})
        e = d["events"][0]
        e["block"] = 99
        exact = {
            "asset": e["asset"],
            "address": e["address"],
            "ref": e["tx"],
            "chain": "eip155:1",
            "source": "trust",
            "until": None,
            "label": "reported_restricted",
            "details": {"at": e["at"], "block": 99, "check": "matched"},
        }
        for field, change in [
            ("source", "uksl"),
            ("chain", "tron"),
            ("chain", "evm"),
            ("asset", "USDT"),
            ("address", "0x" + "22" * 20),
            ("ref", "0x" + "02" * 32),
            ("until", TIME),
            ("label", "reported_released"),
            ("details", dict(exact["details"], check="pending")),
            ("details", dict(exact["details"], at=TIME)),
            ("details", dict(exact["details"], block=98)),
        ]:
            d["facts"] = [dict(exact, **{field: change})]
            with (
                self.subTest(field=field, change=change),
                self.assertRaises(ValueError),
            ):
                project(d)
        d["facts"] = [exact]
        self.assertEqual(project(d)[0]["active"], 1)
        d["sources"][1]["ok"] = False
        with self.assertRaises(ValueError):
            project(d)

    def test_canonical_tree_handles_cross_asset_addresses_and_odd_leaf(self):
        d = sample()
        other = "0x" + "22" * 20
        d["events"][:0] = [
            dict(EVENT, asset="USDT", address=other, tx="0x" + "03" * 32, idx=9),
            dict(EVENT, asset="USDT", tx="0x" + "02" * 32, idx=8),
        ]
        d["statuses"].extend(
            [dict(STATE, asset="USDT"), dict(STATE, asset="USDT", address=other)]
        )
        summary, labels = project(d)
        self.assertEqual(
            summary["root"],
            "0x" + "8603496fa1a92c0a9b2e2f60261ce534cd0da92763ebadd66ddfad837c12c05c",
        )
        self.assertEqual(
            (summary["active"], summary["addresses"], summary["usdt"]), (3, 2, 2)
        )
        d["events"].reverse()
        d["statuses"].reverse()
        self.assertEqual(project(d), (summary, labels))

    def test_last_non_burn_event_controls_release_and_restriction(self):
        d = sample()
        d["events"][0]["asset"] = "USDT"
        d["statuses"] = [dict(STATE, asset="USDT")]
        event = d["events"][0]
        d["events"].extend(
            [
                dict(event, idx=8, kind="destroyed"),
                dict(event, idx=9, address="0x" + "0" * 40, kind="destroyed"),
            ]
        )
        self.assertEqual(project(d)[1][0]["idx"], 7)
        d["events"].insert(0, dict(event, idx=10, kind="released"))
        d["statuses"][0]["restricted"] = False
        summary, labels = project(d)
        self.assertEqual(labels, [])
        self.assertEqual(summary["root"], "0x" + "00" * 32)
        d["events"].append(dict(event, idx=11))
        d["statuses"][0]["restricted"] = True
        self.assertEqual([r["idx"] for r in project(d)[1]], [11])

    def test_destroyed_only_is_never_a_restriction(self):
        d = sample()
        d["events"] = [dict(EVENT, asset="USDT", kind="destroyed")]
        d["statuses"] = [dict(STATE, asset="USDT")]
        self.assertEqual(project(d)[1], [])

    def test_issuer_receipt_and_confirmed_state_create_one_scoped_label(self):
        summary, labels = project(sample())
        self.assertEqual(
            labels,
            [
                {
                    "asset": "USDC",
                    "address": ADDRESS,
                    "tx": TX,
                    "idx": 7,
                    "block": 102,
                    "state_block": 110,
                }
            ],
        )
        self.assertEqual(
            summary,
            {
                "chain": "eip155:1",
                "schema": 1,
                "active": 1,
                "addresses": 1,
                "usdt": 0,
                "usdc": 1,
                "root": "0x"
                + "7bb2835fd332bf1a9a4277125b66389e37983ecc4b6e19c7659a919ce0d38f0a",
                "as_of_block": 110,
                "expires_at": "2026-12-26T13:49:00Z",
            },
        )
