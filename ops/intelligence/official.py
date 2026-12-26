"""Read-only, source-scoped evidence. No account names, publisher scores or writes."""

import csv
import hashlib
import io
import re
import zipfile
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from email.utils import parsedate_to_datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from defusedxml import ElementTree
from eth_utils import is_checksum_address

OFAC_XML = "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN_ADVANCED.XML"
OFAC_NS = "{https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/ADVANCED_XML}"
UKSL_CSV = "https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv"
EVM_CHAINS = {
    "ETH": "eip155:1",
    "BSC": "eip155:56",
    "ARB": "eip155:42161",
    "ETC": "eip155:61",
}


def _base58check(value, prefixes):
    alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    if not 26 <= len(value) <= 35:
        return False
    number = 0
    for c in value:
        digit = alphabet.find(c)
        if digit == -1:
            return False
        number = 58 * number + digit
    raw = bytes(len(value) - len(value.lstrip("1"))) + number.to_bytes(
        (number.bit_length() + 7) // 8, "big"
    )
    if len(raw) != 25 or raw[0] not in prefixes:
        return False
    digest = hashlib.sha256(hashlib.sha256(raw[:-4]).digest()).digest()
    return digest[:4] == raw[-4:]


def valid_tron(address):
    return (
        isinstance(address, str)
        and len(address) == 34
        and _base58check(address, {0x41})
    )


def _valid_witness(value):
    """BIP 173 and BIP 350 checksum, witness program width and zero padding."""
    if (
        not 14 <= len(value) <= 90
        or not value.lower().startswith("bc1")
        or not (value.islower() or value.isupper())
    ):
        return False
    alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
    words = [alphabet.find(c) for c in value[3:].lower()]
    if -1 in words or words[0] > 16:
        return False
    checksum = 1
    # Expand the fixed mainnet HRP "bc".
    for part in (3, 3, 0, 2, 3, *words):
        top = checksum >> 25
        checksum = ((checksum & 0x1FFFFFF) << 5) ^ part
        for i, mask in enumerate(
            (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
        ):
            if top & (1 << i):
                checksum ^= mask
    length, padding = divmod(5 * (len(words) - 7), 8)
    if padding >= 5 or words[-7] & ((1 << padding) - 1):
        return False
    if words[0] == 0:
        return length in (20, 32) and checksum == 1
    return 2 <= length <= 40 and checksum == 0x2BC830A3


def _address(value, asset):
    if asset in ("TRX", "USDT", "") and valid_tron(value):
        return "tron", value, "base58check"
    if asset in ("XBT", "BTC", ""):
        if _base58check(value, {0, 5}):
            return "bitcoin", value, "base58check"
        if _valid_witness(value):
            return "bitcoin", value.lower(), "witness_checksum"
    if (
        (asset in EVM_CHAINS or asset in ("USDT", "USDC", "BNB", ""))
        and re.fullmatch(r"0x[0-9A-Fa-f]{40}", value)
        and int(value, 16)
    ):
        # Preserve the exact listing even when the casing isn't EIP-55.
        checksum = "eip55" if is_checksum_address(value) else "hex_only"
        return EVM_CHAINS.get(asset, "evm"), value.lower(), checksum
    return None


def _identifier(value):
    if not re.fullmatch("[A-Za-z0-9_.:-]{1,80}", value or ""):
        raise ValueError("Invalid publisher identifier")
    return value


def _issue_date(element):
    if element.get("CalendarTypeID") != "1":
        raise ValueError("Invalid OFAC issue calendar")
    return date(*(int(element.findtext(OFAC_NS + k)) for k in ("Year", "Month", "Day")))


def _ofac_features(party, types, skipped):
    for profile in party.findall(OFAC_NS + "Profile"):
        for feature in profile.findall(OFAC_NS + "Feature"):
            key = feature.get("FeatureTypeID")
            if key not in types:
                raise ValueError("Unknown OFAC feature type")
            asset = types[key]
            if not asset:
                continue
            entity = _identifier(party.get("FixedRef"))
            fid = _identifier(feature.get("ID"))
            for version in feature.findall(OFAC_NS + "FeatureVersion"):
                vid = _identifier(version.get("ID"))
                for i, detail in enumerate(version.findall(OFAC_NS + "VersionDetail")):
                    parsed = _address((detail.text or "").strip(), asset)
                    if not parsed:
                        skipped[asset] += 1
                        continue
                    chain, address, checksum = parsed
                    yield {
                        "chain": chain,
                        "address": address,
                        "asset": asset,
                        "label": "official_listing",
                        "entity": "ofac:" + entity,
                        "ref": f"ofac:{entity}:{fid}:{vid}:{i}",
                        "details": {
                            "feature_type": key,
                            "profile_id": _identifier(profile.get("ID")),
                            "validation": checksum,
                        },
                    }


def _ofac_records(stream):
    types, facts = {}, []
    skipped: Counter[str] = Counter()
    issue = None
    for _, item in ElementTree.iterparse(stream, forbid_dtd=True):
        tag = item.tag.removeprefix(OFAC_NS)
        if tag == "DateOfIssue":
            if issue or item.tag != OFAC_NS + tag:
                raise ValueError("Invalid OFAC issue date")
            issue = _issue_date(item)
        elif tag == "FeatureType":
            key = _identifier(item.get("ID"))
            if key in types:
                raise ValueError("Repeated OFAC feature type")
            match = re.fullmatch(
                r"Digital Currency Address\s*-\s*([A-Z0-9]{2,16})",
                (item.text or "").strip(),
            )
            types[key] = match[1] if match else None
        elif tag == "DistinctParty":
            facts.extend(_ofac_features(item, types, skipped))
            item.clear()
        elif tag in (
            "SanctionsEntry",
            "SanctionsMeasure",
            "ProfileRelationship",
            "Location",
            "IDRegDocument",
        ):
            item.clear()
    if (
        item.tag != OFAC_NS + "Sanctions"
        or not issue
        or issue > datetime.now(UTC).date()
        or not facts
    ):
        raise ValueError("Invalid OFAC source or no digital currency evidence")
    return issue, facts, dict(skipped)


def _modified(headers):
    modified = parsedate_to_datetime(headers.get("last-modified", ""))
    if modified.tzinfo is None or modified > datetime.now(UTC):
        raise ValueError("Invalid publisher modification timestamp")
    return modified.astimezone(UTC).isoformat()


def ofac(get, previous_version=None):
    _, headers = get(OFAC_XML, method="HEAD")
    modified = _modified(headers) if "last-modified" in headers else None
    digest = re.fullmatch(
        r"sha-256[= ]?([0-9a-f]{64})", headers.get("digest", ""), flags=re.IGNORECASE
    )
    if not digest:
        raise ValueError("OFAC requires an XML digest")
    if digest[1].lower() == previous_version:
        return None
    body, _ = get(OFAC_XML.replace(".XML", ".ZIP"), redirects=True)
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        if archive.namelist() != ["SDN_ADVANCED.XML"]:
            raise ValueError("Unexpected OFAC archive contents")
        info = archive.infolist()[0]
        if not (0 < info.file_size <= min(256 * 1024**2, info.compress_size * 64)):
            raise ValueError("Invalid OFAC archive size")
        digestor = hashlib.sha256()
        with archive.open(info) as data:
            while chunk := data.read(256 * 1024):
                digestor.update(chunk)
        version = digestor.hexdigest()
        if version != digest[1].lower():
            raise ValueError("OFAC XML digest mismatch")
        with archive.open(info) as data:
            issue, facts, skipped = _ofac_records(data)
    return {
        "version": version,
        "published": issue.isoformat(),
        "url": OFAC_XML,
        "facts": facts,
        "meta": {
            "xml_bytes": info.file_size,
            "modified_at": modified,
            "sha256_verified": True,
            "unresolved_by_asset": skipped,
        },
    }


# The UK file names entities. Wallets within free text are evidence to review,
# not an assertion that every associated address is a government designation.
_FIXED = re.compile(r"0x[0-9a-fA-F]{40}|T[1-9A-HJ-NP-Za-km-z]{33}")
_UK_WALLET = re.compile(
    r"(?<![0-9A-Za-z])(?:(?P<fixed>(?:" + _FIXED.pattern + r")+)|"
    r"(?:[13][1-9A-HJ-NP-Za-km-z]{25,34}|(?:bc1|BC1)[a-zA-Z0-9]{11,71})(?![0-9A-Za-z]))"
)
_UK_ASSET = re.compile(
    r"\b(XBT|BTC|TRX|ETH|ETC|ARB|BSC|BNB|USDT|USDC)\b[\s:]*$", re.IGNORECASE
)
_UK_FIELDS = ("Other Information", *(f"Address Line {i}" for i in range(1, 7)))


def uk_today(at: datetime | None = None) -> date:
    """UK publishing date for an instant, independent of the host timezone."""
    instant = datetime.now(UTC) if at is None else at
    if instant.tzinfo is None:
        raise ValueError("UK calendar requires a timezone-aware timestamp")
    try:
        return instant.astimezone(ZoneInfo("Europe/London")).date()
    except ZoneInfoNotFoundError:
        # Windows without tzdata. BST changes at 01:00 UTC on the last
        # Sunday of March and October (gov.uk/when-do-the-clocks-change).
        utc = instant.astimezone(UTC)

        def transition(month: int) -> datetime:
            end = datetime(utc.year, month, 31, 1, tzinfo=UTC)
            return end - timedelta(days=end.isoweekday() % 7)

        if transition(3) <= utc < transition(10):
            utc += timedelta(hours=1)
        return utc.date()


def _report_date(first):
    match = re.fullmatch(
        r"Report Date:\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})", first.strip()
    )
    if not match:
        raise ValueError("Missing UKSL report date")
    months = [
        "jan",
        "feb",
        "mar",
        "apr",
        "may",
        "jun",
        "jul",
        "aug",
        "sep",
        "oct",
        "nov",
        "dec",
    ]
    report = date(int(match[3]), 1 + months.index(match[2].lower()), int(match[1]))
    if report > uk_today():
        raise ValueError("Future UKSL report date")
    return report


def _uk_tokens(text):
    # GHR0174 and RUS3602 include runs of wallets with no separators.
    # As in extractHmtAddresses, a complete adjacent token delimits the
    # preceding wallet. Reject the final token if it continues into a hash.
    for match in _UK_WALLET.finditer(text):
        if match["fixed"]:
            end = match.end()
            tail = re.match("[0-9A-Za-z]", text[end : end + 1])
            for token in _FIXED.finditer(text, match.start(), end):
                if token.end() < end or not tail:
                    yield token
        else:
            yield match


def _uk_references(row, field, text):
    for match in _uk_tokens(text):
        prefix = _UK_ASSET.search(text[max(0, match.start() - 20) : match.start()])
        asset = prefix[1].upper() if prefix else ""
        parsed = _address(match[0], asset)
        if not parsed:
            continue
        chain, address, checksum = parsed
        entity = "uksl:" + _identifier(row["Unique ID"])
        named = row["Date Designated"].strip()
        designated = (
            datetime.strptime(named, "%d/%m/%Y").date().isoformat() if named else None
        )
        evidence = {
            "validation": checksum,
            "designated_on": designated,
            "review_required": True,
            "field": field,
            "field_sha256": hashlib.sha256(text.encode()).hexdigest(),
        }
        yield {
            "chain": chain,
            "address": address,
            "label": "official_reference",
            "entity": entity,
            "asset": asset or "unspecified",
            "ref": f"{entity}:{asset}:{address}",
            "details": evidence,
        }


def uksl(get, previous_version=None):
    try:
        _, head = get(UKSL_CSV, method="HEAD")
    except OSError as exc:
        # Some publisher edges explicitly disallow HEAD. Never suppress a GET
        # error or substitute an old file if this server also disallows GET.
        if (
            str(exc) != "HTTP 405 from sanctionslist.fcdo.gov.uk"
            and getattr(exc, "code", None) != 405
        ):
            raise
        head = None
    raw, headers = get(UKSL_CSV, max_bytes=128 * 1024**2)
    for key in ("content-length", "etag", "last-modified"):
        if head is not None and head.get(key) != headers.get(key):
            raise ValueError("UKSL changed during download")
    if len(raw) != int(headers.get("content-length", "-1")):
        raise ValueError("Incomplete UKSL download")
    modified = _modified(headers)
    version = hashlib.sha256(raw).hexdigest()
    if previous_version == version:
        return None
    references: dict[str, dict] = {}
    with io.TextIOWrapper(io.BytesIO(raw), encoding="utf-8-sig", newline="") as stream:
        report = _report_date(stream.readline())
        rows = csv.DictReader(stream, strict=True)
        names = rows.fieldnames or []
        required = {
            "Last Updated",
            "Unique ID",
            "Other Information",
            "Address Line 1",
            "Date Designated",
        }
        if (
            not required.issubset(names)
            or not all(names)
            or len(set(names)) != len(names)
        ):
            raise ValueError("Unexpected UKSL columns")
        for n, row in enumerate(rows, start=1):
            if None in row or None in row.values():
                raise ValueError("Incomplete UKSL record")
            for field in _UK_FIELDS:
                text = row.get(field, "")
                if len(text) < 14:
                    continue
                for fact in _uk_references(row, field, text):
                    references.setdefault(fact["ref"], fact)
    if not references:
        raise ValueError("No wallet references in UKSL")
    return {
        "version": version,
        "published": report.isoformat(),
        "url": UKSL_CSV,
        "facts": list(references.values()),
        "meta": {
            "bytes": len(raw),
            "length_checked": True,
            "head_verified": head is not None,
            "etag_matched": head is not None and bool(headers.get("etag")),
            "modified_at": modified,
            "records": n,
        },
    }
