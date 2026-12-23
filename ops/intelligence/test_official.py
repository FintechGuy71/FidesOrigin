"""End-to-end source parser contracts using publisher-shaped transport fixtures."""

import hashlib
import io
import unittest
import zipfile
from datetime import date, datetime
from unittest.mock import patch
from zoneinfo import ZoneInfoNotFoundError

from official import ofac

EVM = "0x" + "ab" * 20
TRON = "TDp4x8kCJ6aHz8wnqZgkaVQAm2ajH1og3L"
BTC = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"


def feed(entries, alter=None, **extra):
    types = {
        asset: str(i) for i, asset in enumerate(sorted({a for _, a, _ in entries}))
    }
    definitions = "".join(
        f'<FeatureType ID="{i}">Digital Currency Address - {a}</FeatureType>'
        for a, i in types.items()
    )
    parties = "".join(
        f'<DistinctParty FixedRef="{p}"><Profile ID="{i}"><Feature ID="{100 + i}" '
        f'FeatureTypeID="{types[a]}"><FeatureVersion ID="{i}"><VersionDetail>{v}'
        "</VersionDetail></FeatureVersion></Feature></Profile></DistinctParty>"
        for i, (p, a, v) in enumerate(entries)
    )
    xml = (
        f'<Sanctions xmlns="https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/ADVANCED_XML">'
        '<DateOfIssue CalendarTypeID="1"><Year>2024</Year><Month>1</Month><Day>12</Day></DateOfIssue>'
        f"<ReferenceValueSets>{definitions}</ReferenceValueSets>"
        f"<DistinctParties>{parties}</DistinctParties></Sanctions>"
    ).encode()
    if alter:
        xml = alter(xml)
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("SDN_ADVANCED.XML", xml)
        for key, value in extra.items():
            archive.writestr(key, value)
    digest = hashlib.sha256(xml).hexdigest()

    def read(url, *, method="GET", redirects=False, **_):
        if method == "HEAD" and url.endswith("SDN_ADVANCED.XML"):
            return b"", {"digest": "sha-256" + digest}
        if redirects and url.endswith("SDN_ADVANCED.ZIP"):
            return stream.getvalue(), {}
        raise AssertionError("unexpected download")

    return read


class OfficialSources(unittest.TestCase):
    def test_ofac_modification_header_checked_even_if_digest_unchanged(self):
        fixture = feed([("42", "ETH", EVM)])

        def dated(stamp):
            def get(url, **kw):
                data, headers = fixture(url, **kw)
                if kw.get("method") == "HEAD":
                    headers["last-modified"] = stamp
                return data, headers

            return get

        release = ofac(dated("Fri, 12 Jan 2024 16:10:58 +0200"))
        self.assertEqual(release["meta"]["modified_at"], "2024-01-12T14:10:58+00:00")
        self.assertIsNone(ofac(fixture)["meta"]["modified_at"])
        for bad in (
            "",
            "not a timestamp",
            "Fri, 12 Jan 2024 10:32:02",
            "Sun, 22 Dec 2999 10:32:02 GMT",
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ofac(dated(bad), previous_version=release["version"])

    def test_ofac_keeps_distinct_party_evidence_and_asset_scope(self):
        result = ofac(
            feed(
                [
                    ("49", "ETH", EVM),
                    ("51", "ETH", EVM),
                    ("52", "USDT", EVM),
                    ("53", "BSC", EVM),
                ]
            )
        )
        self.assertEqual(result["published"], "2024-01-12")
        self.assertEqual(len(result["facts"]), 4)
        self.assertEqual(
            {(f["asset"], f["chain"]) for f in result["facts"]},
            {("ETH", "eip155:1"), ("USDT", "evm"), ("BSC", "eip155:56")},
        )
        self.assertEqual(len({f["ref"] for f in result["facts"]}), 4)
        self.assertEqual(len({f["entity"] for f in result["facts"]}), 4)
        self.assertEqual({f["label"] for f in result["facts"]}, {"official_listing"})

    def test_base58check_verifies_version_and_checksum(self):
        invalid = [BTC[:-1] + "b", TRON[:-1] + "M", "1" + BTC, "1" * 32]
        result = ofac(
            feed(
                [
                    ("1", "TRX", TRON),
                    ("2", "USDT", TRON),
                    ("3", "XBT", BTC),
                    ("4", "XBT", TRON),
                    ("5", "USDT", BTC),
                ]
                + [
                    (str(i + 10), "TRX" if i == 1 else "XBT", x)
                    for i, x in enumerate(invalid)
                ]
            )
        )
        self.assertEqual(
            [(f["asset"], f["chain"]) for f in result["facts"]],
            [("TRX", "tron"), ("USDT", "tron"), ("XBT", "bitcoin")],
        )
        self.assertEqual(sum(result["meta"]["unresolved_by_asset"].values()), 6)

    def test_witness_addresses_support_bech32m_but_exclude_wrong_encoding_and_padding(
        self,
    ):
        examples = [
            "BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4",
            "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0",
            "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd",
            "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh",
            "bc1zw508d6qejxtdg4y5r3zarvaryvg6kdaj",
            "BC1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
        ]
        result = ofac(feed([(str(i), "XBT", x) for i, x in enumerate(examples)]))
        self.assertEqual(
            [f["address"] for f in result["facts"]], [x.lower() for x in examples[:2]]
        )

    def test_ofac_skips_only_a_matching_publisher_digest(self):
        fixture = feed([("42", "ETH", EVM)])
        version = ofac(fixture)["version"]

        def digest_only(url, **kwargs):
            self.assertEqual(kwargs["method"], "HEAD")
            return fixture(url, **kwargs)

        self.assertIsNone(ofac(digest_only, previous_version=version))
        self.assertEqual(ofac(fixture, previous_version="0" * 64)["version"], version)

    def test_ofac_rejects_changed_archives_wrong_digest_or_future_date(self):
        fixture = feed([("42", "ETH", EVM)])
        wrong = lambda url, **kw: (
            (b"", {"digest": "sha-256" + "0" * 64})
            if kw.get("method") == "HEAD"
            else fixture(url, **kw)
        )
        for read in (
            wrong,
            feed([("42", "ETH", EVM)], junk="shadow copy"),
            feed([("42", "ETH", EVM)], alter=lambda xml: xml.replace(b"2024", b"2999")),
            feed(
                [("42", "ETH", EVM)], alter=lambda xml: b"<!DOCTYPE Sanctions []>" + xml
            ),
        ):
            with self.assertRaises(ValueError):
                ofac(read)


UK_HEADERS = "Last Updated,Unique ID,Date Designated,Regime Name,Name 6,Other Information,Address Line 1\r\n"
UK_DOCUMENT = (
    "Report Date: 22-Dec-2024\r\n"
    + UK_HEADERS
    + f'22/12/2024,XXX0001,21/12/2024,Test,{BTC},"ETH: {EVM}\r\nUSDT: {TRON}",\r\n'
    + f'22/12/2024,XXX0001,21/12/2024,Test,ALIAS,"ETH: {EVM}\r\nUSDT: {TRON}",\r\n'
    + f'22/12/2024,XXX0002,21/12/2024,Test,HIDDEN,"crypto addresses: {EVM}, {BTC}",\r\n'
)


def uk_feed(doc=UK_DOCUMENT, **changes):
    raw = doc.encode("utf-8-sig")
    headers = {
        "content-length": str(len(raw)),
        "etag": "1",
        "last-modified": "Sun, 22 Dec 2024 10:32:02 GMT",
    }

    def read(url, *, method="GET", **_):
        return (b"", headers) if method == "HEAD" else (raw, {**headers, **changes})

    return read


class UKList(unittest.TestCase):
    def test_british_summer_time_calendar_with_and_without_tzdata(self):
        from official import uk_today

        times = [
            ("2026-03-28T23:45:00Z", "2026-03-28"),
            ("2026-03-29T23:45:00Z", "2026-03-30"),
            ("2026-10-24T23:45:00Z", "2026-10-25"),
            ("2026-10-25T23:45:00Z", "2026-10-25"),
            ("2026-12-31T23:45:00Z", "2026-12-31"),
        ]
        for stamp, expected in times:
            instant = datetime.fromisoformat(stamp)
            self.assertEqual(uk_today(instant), date.fromisoformat(expected))
            with patch("official.ZoneInfo", side_effect=ZoneInfoNotFoundError):
                self.assertEqual(uk_today(instant), date.fromisoformat(expected))

    def test_report_date_uses_london_calendar(self):
        from official import uksl

        with patch("official.datetime", wraps=datetime) as clock:
            clock.now.return_value = datetime.fromisoformat("2026-04-14T23:10:00Z")
            document = UK_DOCUMENT.replace("22-Dec-2024", "15-Apr-2026")
            self.assertEqual(uksl(uk_feed(document))["published"], "2026-04-15")
            with self.assertRaises(ValueError):
                uksl(uk_feed(document.replace("15-Apr-2026", "16-Apr-2026")))

    def test_uksl_references_are_deduplicated_within_each_entity(self):
        from official import uksl

        result = uksl(uk_feed())
        self.assertEqual(result["published"], "2024-12-22")
        self.assertNotIn("HIDDEN", str(result))
        self.assertEqual(len(result["facts"]), 4)
        self.assertEqual(
            {(r["entity"], r["chain"]) for r in result["facts"]},
            {
                ("uksl:XXX0001", "eip155:1"),
                ("uksl:XXX0001", "tron"),
                ("uksl:XXX0002", "evm"),
                ("uksl:XXX0002", "bitcoin"),
            },
        )
        self.assertTrue(all(f["details"]["review_required"] for f in result["facts"]))
        self.assertEqual({f["label"] for f in result["facts"]}, {"official_reference"})
        self.assertIsNone(uksl(uk_feed(), previous_version=result["version"]))

    def test_uksl_rejects_malformed_and_mid_transfer_changes(self):
        from official import uksl

        for read in [
            uk_feed(**{"content-length": "2"}),
            uk_feed(etag="2"),
            uk_feed(UK_DOCUMENT.replace("22-Dec-2024", "22-Dec-2999")),
            uk_feed(UK_DOCUMENT.replace("Unique ID", "Unknown")),
            uk_feed(UK_DOCUMENT + "incomplete,record"),
            uk_feed(UK_DOCUMENT.replace("XXX0001", "ID with spaces")),
        ]:
            with self.assertRaises(ValueError):
                uksl(read)

    def test_joined_addresses_keep_boundaries_without_truncating_hashes(self):
        from official import uksl

        other = "0x" + "ef" * 20
        text = f"Crypto addresses: {EVM}{other} {TRON}{TRON} 0x" + "31" * 32
        data = f"Report Date: 22-Dec-2024\n{UK_HEADERS}22/12/2024,XXX0003,21/12/2024,Test,HIDE,{text},\n"
        facts = uksl(uk_feed(data))["facts"]
        self.assertEqual([fact["address"] for fact in facts], [EVM, other, TRON])

    def test_first_address_before_a_hash_is_complete(self):
        from official import uksl

        text = f"Crypto addresses: {EVM}0x" + "31" * 32
        data = f"Report Date: 22-Dec-2024\n{UK_HEADERS}22/12/2024,XXX0003,21/12/2024,Test,HIDE,{text},\n"
        self.assertEqual([f["address"] for f in uksl(uk_feed(data))["facts"]], [EVM])

    def test_head_not_supported_requires_complete_get_and_records_reduced_evidence(
        self,
    ):
        from official import uksl

        def limited(read):
            def response(url, **kw):
                if kw.get("method") == "HEAD":
                    raise OSError("HTTP 405 from sanctionslist.fcdo.gov.uk")
                return read(url, **kw)

            return response

        result = uksl(limited(uk_feed()))
        self.assertFalse(result["meta"]["etag_matched"])
        self.assertFalse(result["meta"]["head_verified"])
        with self.assertRaises(ValueError):
            uksl(limited(uk_feed(**{"content-length": "5"})))
        with self.assertRaises(ValueError):
            uksl(limited(uk_feed(**{"last-modified": "Sun, 22 Dec 2999 10:32:02 GMT"})))
