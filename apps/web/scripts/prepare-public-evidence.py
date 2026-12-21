"""Rebuild the reviewed v3.3.5 website copy from the original GitHub asset.

Pass an original ZIP to rebuild, or --check to verify the public copy offline.
No files are extracted. With --check, an optional path selects the built ZIP.
A new upstream release requires its own review before it can be redistributed.
"""

import hashlib
import io
import json
import re
import sys
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

SOURCE = "cec9e95d659ff87295eaa21f2a14cf93d8af90d8faec718a1107b9266d401be8"
PUBLIC_MANIFEST = "92552435338ff147e2edc88e81cf51b74bafd4612ded83759dad137d7d3555f1"
OUTPUT = (
    Path(__file__).resolve().parents[1]
    / "public/evidence/v3.3.5/fidesorigin-evidence-public.zip"
)
REPORTS = ("local-routes.json", "production-routes.json")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def encode(data: dict) -> bytes:
    return (json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def checked_files(package: ZipFile) -> tuple[dict, dict[str, bytes]]:
    names = package.namelist()
    if len(names) != 11 or len(set(names)) != 11 or "manifest.json" not in names:
        raise ValueError("Unexpected ZIP entries")
    manifest = json.loads(package.read("manifest.json"))
    entries = manifest["files"]
    if len(entries) != 10 or {item["path"] for item in entries} != set(names) - {
        "manifest.json"
    }:
        raise ValueError("Unexpected manifest entries")
    files = {name: package.read(name) for name in names if name != "manifest.json"}
    for item in entries:
        name = item["path"]
        content = files[name]
        if len(content) != item["bytes"] or digest(content) != item["sha256"]:
            raise ValueError("File differs from its manifest entry")
    return manifest, files


def verify_public_copy(data: bytes) -> None:
    with ZipFile(io.BytesIO(data)) as package:
        if any(
            i.compress_type != ZIP_STORED or i.file_size > 300_000
            for i in package.infolist()
        ):
            raise ValueError("Unexpected ZIP encoding or size")
        manifest, files = checked_files(package)
        if manifest["distribution"]["source_archive_sha256"] != SOURCE:
            raise ValueError("Unexpected source digest")
        for name in REPORTS:
            if name not in files:
                raise ValueError("Missing route report")
            checks = json.loads(files[name])["checks"]
            if len(checks) != 194 or len({row["name"] for row in checks}) != 194:
                raise ValueError("Incomplete route coverage")
            for row in checks:
                if (
                    not re.fullmatch(r"[a-z0-9_-]+", row["name"])
                    or row["screenshot"] != row["name"] + ".jpg"
                ):
                    raise ValueError(
                        "Expected a screenshot basename, without any folders"
                    )
        # Pin the reviewed release, commit, filenames and all ten file digests.
        if digest(package.read("manifest.json")) != PUBLIC_MANIFEST:
            raise ValueError("Unexpected public manifest")


def public_copy(source: bytes) -> bytes:
    if digest(source) != SOURCE:
        raise ValueError("Expected the reviewed v3.3.5 archive")
    with ZipFile(io.BytesIO(source)) as package:
        manifest, files = checked_files(package)
    for item in manifest["files"]:
        name = item["path"]
        if name in REPORTS:
            report = json.loads(files[name])
            for check in report["checks"]:
                filename = check["screenshot"].replace("\\", "/").split("/")[-1]
                if filename != check["name"] + ".jpg":
                    raise ValueError("Unexpected screenshot filename")
                check["screenshot"] = filename
            files[name] = encode(report)
            item.update(bytes=len(files[name]), sha256=digest(files[name]))

    manifest["distribution"] = {
        "source_archive_sha256": SOURCE,
        "change": "Only the screenshot basenames are retained in both route reports.",
    }
    files["manifest.json"] = encode(manifest)
    # Stable timestamps and uncompressed entries keep the ZIP reproducible across
    # operating systems and zlib versions. It is only fetched on download.
    result = io.BytesIO()
    with ZipFile(result, "w") as redacted:
        for name, data in files.items():
            info = ZipInfo(name, (2026, 12, 1, 17, 34, 58))
            info.create_system = 3
            redacted.writestr(info, data)
    return result.getvalue()


if __name__ == "__main__":
    if len(sys.argv) in (2, 3) and sys.argv[1] == "--check":
        archive = (Path(sys.argv[2]) if len(sys.argv) == 3 else OUTPUT).read_bytes()
        verify_public_copy(archive)
    elif len(sys.argv) == 2:
        archive = public_copy(Path(sys.argv[1]).read_bytes())
        verify_public_copy(archive)
        if OUTPUT.exists():
            if OUTPUT.read_bytes() != archive:
                raise ValueError("Existing copy differs from the reviewed archive")
        else:
            OUTPUT.parent.mkdir(parents=True, exist_ok=True)
            with OUTPUT.open("xb") as destination:
                destination.write(archive)
    else:
        sys.exit("Usage: prepare-public-evidence.py SOURCE.zip | --check [PUBLIC.zip]")
    print(f"{len(archive)} bytes, SHA-256 {digest(archive)}")
