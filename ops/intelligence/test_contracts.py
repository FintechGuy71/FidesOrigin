"""Exercise identity collectors against in-memory HTTP responses."""

import hashlib
import json
import unittest

from contracts import aave, erc7730

POOL = "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2"
ZERO = "0x" + "0" * 40
COMMIT = "a" * 40
MANIFEST = "https://aave-dao.github.io/aave-address-book/api/v1/"
HEADERS = {"last-modified": "Wed, 23 Dec 2026 00:22:45 GMT"}
LICENSE_URL = (
    f"https://raw.githubusercontent.com/aave-dao/aave-address-book/{COMMIT}/LICENSE"
)
# Aave address-book license at 6959f9df029db21c0ba7c087279a22c35125e6ca.
MIT = b"""Copyright 2026 BGD Labs

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
"""


def encode(data):
    return json.dumps(data, separators=(",", ":")).encode()


def fingerprint(raw):
    return {"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}


def aave_files():
    module = {
        "CHAIN_ID": 1,
        "POOL": POOL,
        "UNSET": ZERO,
        "ASSETS": {"X": {"STRATEGIES": [POOL]}},
    }
    body = encode({"AaveV3Ethereum": module})
    manifest = {
        "aggregate": {"path": "address-book.json", **fingerprint(body)},
        "commit": COMMIT,
        "packageVersion": "5.4.1",
        "schemaVersion": 1,
        "modules": [
            {"chainId": 1, "name": "AaveV3Ethereum", **fingerprint(encode(module))}
        ],
    }
    return {
        MANIFEST + "manifest.json": encode(manifest),
        MANIFEST + "address-book.json": body,
        LICENSE_URL: MIT,
    }


class ContractsTest(unittest.TestCase):
    def test_aave_reference_not_ownership(self):
        files = aave_files()
        snapshot = aave(lambda url, **kw: (files[url], HEADERS))
        self.assertEqual(snapshot["published"], "2026-12-23")
        self.assertEqual(snapshot["meta"]["notice"], MIT.decode())
        self.assertEqual(len(snapshot["facts"]), 2)
        self.assertEqual(
            {row["ref"] for row in snapshot["facts"]},
            {"AaveV3Ethereum/POOL", "AaveV3Ethereum/ASSETS/X/STRATEGIES/0"},
        )
        for row in snapshot["facts"]:
            self.assertEqual(row["label"], "address_book_reference")
            self.assertEqual(row["chain"], "eip155:1")
            self.assertEqual(row["address"], POOL.lower())

    def test_aave_rejects_changed_and_inconsistent_payloads(self):
        for failure in ("bytes", "chain", "module", "duplicate", "checksum"):
            files = aave_files()
            manifest = json.loads(files[MANIFEST + "manifest.json"])
            module = manifest["modules"][0]
            if failure == "bytes":
                files[MANIFEST + "address-book.json"] += b" "
            elif failure == "chain":
                module["chainId"] = 10
            elif failure == "module":
                module["sha256"] = "a" * 64
            elif failure == "duplicate":
                manifest["modules"].append(module)
            else:
                book = json.loads(files[MANIFEST + "address-book.json"])
                book["AaveV3Ethereum"]["POOL"] = POOL.swapcase().replace("0X", "0x")
                files[MANIFEST + "address-book.json"] = encode(book)
                manifest["aggregate"].update(fingerprint(encode(book)))
                module.update(fingerprint(encode(book["AaveV3Ethereum"])))
            files[MANIFEST + "manifest.json"] = encode(manifest)
            with self.subTest(failure=failure), self.assertRaises(ValueError):
                aave(lambda url, files=files, **kw: (files[url], HEADERS))

    def test_aave_rejects_changed_license(self):
        files = aave_files()
        files[LICENSE_URL] = MIT.replace(b"permission notice", b"proprietary notice")
        with self.assertRaises(ValueError):
            aave(lambda url, **kw: (files[url], HEADERS))

    def test_aave_rechecks_only_manifest_for_unchanged_release(self):
        files = aave_files()

        def get(url, **kw):
            return files[url], HEADERS

        version = aave(get)["version"]
        del files[MANIFEST + "address-book.json"]
        del files[LICENSE_URL]
        self.assertIsNone(aave(get, previous_version=version))


REPO = "ethereum/clear-signing-erc7730-registry"
API = "https://api.github.com/repos/" + REPO
HEAD = API + "/branches/master"
TREE = API + "/git/trees/" + "b" * 40
RAW = f"https://raw.githubusercontent.com/{REPO}/{COMMIT}/"
TYPE_HASH = "0x" + "5" * 64
MAINNET = "eip155:1:" + POOL.lower()
CALLDATA = "registry/aave/calldata-lpv3.json"
EIP712 = "registry/sample/eip712-Authorization.json"


def erc_files(path=CALLDATA):
    branch = {
        "commit": {
            "sha": COMMIT,
            "commit": {
                "tree": {"sha": "b" * 40},
                "committer": {"date": "2026-12-16T17:57:20Z"},
            },
        }
    }
    files = {
        RAW + "index.calldata.json": encode(
            {MAINNET: path, "eip155:1:" + ZERO: CALLDATA}
        ),
        RAW + "index.eip712.json": encode(
            {
                MAINNET: {
                    "Permit": [{"path": EIP712, "encodeTypeHashes": [TYPE_HASH]}],
                    "Vote": [{"path": EIP712, "encodeTypeHashes": [TYPE_HASH]}],
                }
            }
        ),
    }
    entries: list[dict[str, object]] = [
        {
            "type": "blob",
            "path": "LICENSE.md",
            "sha": "0e259d42c996742e9e3cba14c677129b2c1b6311",
        }
    ]
    for url, body in files.items():
        blob = f"blob {len(body)}\0".encode() + body
        entries.append(
            {
                "type": "blob",
                "path": url.split("/")[-1],
                "size": len(body),
                "sha": hashlib.sha1(blob, usedforsecurity=False).hexdigest(),
            }
        )
    files[TREE] = encode({"tree": entries, "truncated": False, "sha": "b" * 40})
    files[HEAD] = encode(branch)
    return files


class RegistryTest(unittest.TestCase):
    def test_erc_indices_share_one_revision_and_keep_separate_evidence(self):
        files = erc_files()
        result = erc7730(lambda url, **kw: (files[url], {}))
        self.assertEqual(result["version"], COMMIT)
        self.assertEqual(result["published"], "2026-12-16")
        self.assertEqual(len(result["facts"]), 2)
        call, signing = result["facts"]
        self.assertEqual(
            (call["entity"], call["address"], call["ref"]),
            ("aave", POOL.lower(), CALLDATA),
        )
        self.assertEqual(signing["label"], "eip712_descriptor")
        self.assertEqual(
            signing["details"]["signatures"],
            {"Permit": [TYPE_HASH], "Vote": [TYPE_HASH]},
        )
        self.assertIsNone(
            erc7730(lambda url, **kw: ({HEAD: files[HEAD]}[url], {}), COMMIT)
        )

    def test_release_rejects_changed_or_incomplete_indices(self):
        for failure in ("license", "tree", "blob", "path"):
            files = erc_files(
                "registry/../escape.json" if failure == "path" else CALLDATA
            )
            tree = json.loads(files[TREE])
            if failure == "license":
                tree["tree"][0]["sha"] = "0" * 40
            elif failure == "tree":
                tree["truncated"] = True
            elif failure == "blob":
                name = RAW + "index.eip712.json"
                files[name] = files[name].replace(b"Permit", b"permit")
            files[TREE] = encode(tree)
            with self.subTest(failure=failure), self.assertRaises(ValueError):
                erc7730(lambda url, files=files, **kw: (files[url], {}))
