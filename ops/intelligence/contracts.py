"""Pinned, non-scoring contract descriptions and address-book references."""

import hashlib
import json
import re
from datetime import datetime
from email.utils import parsedate_to_datetime

from eth_utils import is_checksum_address

_AAVE = "https://aave-dao.github.io/aave-address-book/api/v1/"
_AAVE_MIT = "bccaa8b6c09f94e81f06696e179dbe058464bbdfbc823b6d49cada1d71e84ac3"
_ZERO = "0x" + "0" * 40


def _unique(items):
    obj = dict(items)
    if len(items) != len(obj):
        raise ValueError("Duplicate registry JSON key")
    return obj


def _parse(raw):
    return json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)


def _sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def _verify(raw, expected):
    if len(raw) != expected["bytes"] or _sha256(raw) != expected["sha256"]:
        raise ValueError("Aave manifest mismatch")


def _notice(get, commit):
    url = (
        f"https://raw.githubusercontent.com/aave-dao/aave-address-book/{commit}/LICENSE"
    )
    raw, _ = get(url, max_bytes=8192)
    # A new copyright year can keep the same terms. Retain the exact notice.
    copyright_line, _, terms = raw.replace(b"\r\n", b"\n").partition(b"\n")
    if (
        not re.fullmatch(rb"Copyright 20\d\d BGD Labs", copyright_line)
        or _sha256(terms.strip()) != _AAVE_MIT
    ):
        raise ValueError("Aave license changed")
    return {
        "license": "MIT",
        "license_url": url,
        "copyright": copyright_line.decode(),
        "notice": raw.decode("utf-8"),
    }


def _entries(value, path):
    if isinstance(value, dict):
        for name, item in value.items():
            if not re.fullmatch(r"[\w$.₮-]{1,128}", name):
                raise ValueError("Invalid address-book field")
            yield from _entries(item, (*path, name))
    elif isinstance(value, list):
        for i, item in enumerate(value):
            yield from _entries(item, (*path, str(i)))
    elif isinstance(value, str) and value.startswith("0x") and value != _ZERO:
        if not is_checksum_address(value):
            raise ValueError("Bad address-book checksum")
        yield path, value.lower()


def aave(get, previous_version=None):
    """A module references an address. This includes external tokens and EOAs."""
    manifest, headers = get(_AAVE + "manifest.json")
    source = _parse(manifest)
    aggregate = source["aggregate"]
    if (
        source["schemaVersion"] != 1
        or aggregate["path"] != "address-book.json"
        or not re.fullmatch(r"[a-f0-9]{40}", source["commit"])
    ):
        raise ValueError("Invalid Aave release")
    version = _sha256(manifest)
    if previous_version == version:
        return None
    body, _ = get(_AAVE + "address-book.json")
    _verify(body, aggregate)
    book = _parse(body)
    modules = {item["name"]: item for item in source["modules"]}
    if modules.keys() != book.keys() or len(modules) != len(source["modules"]):
        raise ValueError("Mismatched Aave modules")
    facts = []
    for module, content in book.items():
        descriptor = modules[module]
        raw = json.dumps(content, ensure_ascii=False, separators=(",", ":")).encode()
        _verify(raw, descriptor)
        if (
            not re.fullmatch(r"[A-Za-z0-9_]+", module)
            or type(content["CHAIN_ID"]) is not int
            or content["CHAIN_ID"] <= 0
            or descriptor["chainId"] != content["CHAIN_ID"]
        ):
            raise ValueError("Aave module or chain mismatch")
        for path, address in _entries(content, (module,)):
            facts.append(
                {
                    "chain": f"eip155:{content['CHAIN_ID']}",
                    "address": address,
                    "entity": "aave",
                    "label": "address_book_reference",
                    "asset": "",
                    "ref": "/".join(path),
                    "details": {"module": module, "role": "/".join(path[1:])},
                }
            )
    if not facts:
        raise ValueError("Empty Aave release")
    modified = headers.get("last-modified")
    published = parsedate_to_datetime(modified).date().isoformat() if modified else ""
    return {
        "version": version,
        "published": published,
        "url": _AAVE + "manifest.json",
        "facts": facts,
        "meta": {
            **_notice(get, source["commit"]),
            "commit": source["commit"],
            "package": source["packageVersion"],
            "sha256": aggregate["sha256"],
            "modules": len(book),
        },
    }


_REPO = "ethereum/clear-signing-erc7730-registry"
_API = "https://api.github.com/repos/" + _REPO
_CC0_BLOB = "0e259d42c996742e9e3cba14c677129b2c1b6311"


def _registry_files(get, tree_id):
    tree = _parse(get(f"{_API}/git/trees/{tree_id}")[0])
    if tree["sha"] != tree_id or tree["truncated"] is not False:
        raise ValueError("Invalid ERC-7730 tree")
    files = _unique([(f["path"], f) for f in tree["tree"] if f["type"] == "blob"])
    if files["LICENSE.md"]["sha"] != _CC0_BLOB:
        raise ValueError("ERC-7730 license changed")
    return files


def _descriptors(kind, entry):
    if kind == "calldata":
        return {entry: {}}
    by_file: dict[str, dict[str, list[str]]] = {}
    for signature, records in entry.items():
        if (
            not re.fullmatch(r"[\w:$-]{1,128}", signature)
            or not isinstance(records, list)
            or not records
        ):
            raise ValueError("Invalid EIP-712 signature description")
        for record in records:
            signatures = by_file.setdefault(record["path"], {})
            hashes = record["encodeTypeHashes"]
            if (
                not isinstance(hashes, list)
                or not hashes
                or not all(re.fullmatch(r"0x[a-f0-9]{64}", item) for item in hashes)
            ):
                raise ValueError("Invalid EIP-712 type hashes")
            signatures[signature] = sorted(
                set(signatures.get(signature, [])) | set(hashes)
            )
    if not by_file:
        raise ValueError("Empty EIP-712 entry")
    return by_file


def _erc_facts(kind, index):
    for identity, entry in index.items():
        if not re.fullmatch(r"eip155:[1-9][0-9]*:0x[0-9a-f]{40}", identity):
            raise ValueError("Invalid ERC-7730 chain or address")
        chain, address = identity.rsplit(":", 1)
        if address == _ZERO:
            continue
        for path, signatures in _descriptors(kind, entry).items():
            if not re.fullmatch(r"registry/[\w-][\w.-]*/[\w-][\w.-]*\.json", path):
                raise ValueError("Invalid descriptor path")
            _, project, descriptor = path.split("/")
            role = descriptor.removesuffix(".json").removeprefix(kind + "-")
            details = {"role": role}
            if signatures:
                details["signatures"] = signatures
            yield {
                "chain": chain,
                "address": address,
                "entity": project,
                "label": kind + "_descriptor",
                "asset": "",
                "ref": path,
                "details": details,
            }


def erc7730(get, previous_version=None):
    """Index community descriptions as leads, without claiming audited signing."""
    ref = _parse(get(_API + "/branches/master")[0])["commit"]
    commit = ref["sha"]
    tree_id = ref["commit"]["tree"]["sha"]
    if not all(re.fullmatch(r"[a-f0-9]{40}", key) for key in (commit, tree_id)):
        raise ValueError("Invalid ERC-7730 revision")
    timestamp = datetime.fromisoformat(ref["commit"]["committer"]["date"])
    if commit == previous_version:
        return None
    files = _registry_files(get, tree_id)
    raw = f"https://raw.githubusercontent.com/{_REPO}/{commit}/"
    stats = {}
    facts = []
    for kind in ("calldata", "eip712"):
        name = f"index.{kind}.json"
        data, _ = get(raw + name)
        # Git blob identity per the pinned tree. Store separate SHA-256 evidence.
        blob = f"blob {len(data)}\0".encode() + data
        blob_id = hashlib.sha1(blob, usedforsecurity=False).hexdigest()
        if len(data) != files[name]["size"] or blob_id != files[name]["sha"]:
            raise ValueError("ERC-7730 blob mismatch")
        stats[name] = _sha256(data)
        records = list(_erc_facts(kind, _parse(data)))
        if not records:
            raise ValueError("Empty ERC-7730 index")
        facts.extend(records)
    url = f"https://github.com/{_REPO}/tree/{commit}"
    return {
        "version": commit,
        "url": url,
        "facts": facts,
        "published": timestamp.date().isoformat(),
        "meta": {
            "license": "CC0-1.0",
            "sha256": stats,
            "tree": tree_id,
            "license_url": f"https://github.com/{_REPO}/blob/{commit}/LICENSE.md",
        },
    }
