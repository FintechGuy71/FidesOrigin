"""Local, versioned evidence. No production configuration, credentials or writes."""

import hashlib
import json
import sqlite3
from datetime import UTC, datetime

from official import uk_today


def now():
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def encode(obj):
    return json.dumps(
        obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    )


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def connect(directory):
    directory.mkdir(exist_ok=True, parents=True)
    db = sqlite3.connect(directory / "intelligence.sqlite3", timeout=10)
    db.row_factory = sqlite3.Row
    db.executescript("""
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS sources (
            name TEXT PRIMARY KEY, version TEXT NOT NULL DEFAULT '', checked TEXT NOT NULL DEFAULT '',
            ok INTEGER NOT NULL, error TEXT, attempted TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS versions (
            source TEXT NOT NULL, version TEXT NOT NULL, published TEXT NOT NULL,
            url TEXT NOT NULL, meta TEXT NOT NULL, count INTEGER NOT NULL, observed TEXT NOT NULL,
            checksum TEXT NOT NULL, PRIMARY KEY(source,version)
        );
        CREATE TABLE IF NOT EXISTS facts (
            id INTEGER PRIMARY KEY, source TEXT NOT NULL, fingerprint TEXT NOT NULL,
            evidence TEXT NOT NULL, since TEXT NOT NULL, until TEXT,
            first_version TEXT NOT NULL, end_version TEXT,
            FOREIGN KEY(source,first_version) REFERENCES versions(source,version)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS active ON facts(source,fingerprint) WHERE until IS NULL;
        CREATE INDEX IF NOT EXISTS subject ON facts(json_extract(evidence,'$.address'));
    """)
    return db


def mark_failed(db, source, error):
    with db:
        db.execute(
            """INSERT INTO sources(name,ok,error,attempted) VALUES(?,0,?,?)
                    ON CONFLICT(name) DO UPDATE SET attempted=excluded.attempted,
                    ok=0,error=excluded.error""",
            (source, error, now()),
        )


def mark_ok(db, source, version, stamp):
    db.execute(
        """INSERT INTO sources(name,version,checked,ok,attempted) VALUES(?,?,?,1,?)
               ON CONFLICT(name) DO UPDATE SET version=excluded.version, checked=excluded.checked,
               ok=1,error=NULL,attempted=excluded.attempted""",
        (source, version, stamp, stamp),
    )


def current(db, name):
    return db.execute(
        """SELECT v.* FROM sources s JOIN versions v ON s.name=v.source
                   AND s.version=v.version WHERE s.name=?""",
        (name,),
    ).fetchone()


def publish(db, name, release):
    stamp = now()
    prior = current(db, name)
    if release is None:
        if not prior:
            raise ValueError("cannot confirm a missing release")
        with db:
            mark_ok(db, name, prior["version"], stamp)
        return 0, 0
    version = release["version"]
    rows = {}
    for fact in release["facts"]:
        raw = encode(fact)
        rows[digest(raw)] = raw
    checksum = digest("".join(sorted(rows)))
    if not version or not rows or len(rows) != len(release["facts"]):
        raise ValueError("empty source or duplicate references")
    if release["published"] > (
        uk_today().isoformat() if name == "uksl" else stamp[:10]
    ):
        raise ValueError("future publication")
    if prior:
        old_meta = json.loads(prior["meta"])
        old_modified = old_meta.get("modified_at")
        new_modified = release["meta"].get("modified_at")
        if name == "trust" and old_meta.get("generated_at"):
            generated = release["meta"].get("generated_at")
            if not generated:
                raise ValueError("missing source generation time")
            before = datetime.fromisoformat(old_meta["generated_at"])
            after = datetime.fromisoformat(generated)
            prior_digest = old_meta.get("manifest_sha256")
            if after < before or (after == before and (
                prior["version"] != version
                or (prior_digest and prior_digest != release["meta"].get("manifest_sha256"))
            )):
                raise ValueError("source generation time rollback or conflict")
        if old_modified and (
            not new_modified
            or datetime.fromisoformat(new_modified)
            < datetime.fromisoformat(old_modified)
        ):
            raise ValueError("source modification time rollback")
        if prior["version"] == version:
            if prior["checksum"] != checksum:
                raise ValueError("same version returned different facts")
        elif db.execute(
            "SELECT 1 FROM versions WHERE source=? AND version=?", (name, version)
        ).fetchone():
            raise ValueError("previously superseded version")
        if release["published"] < prior["published"] or 2 * len(rows) <= prior["count"]:
            raise ValueError("date rollback or count dropped by half")
    old = {
        r[0]
        for r in db.execute(
            "SELECT fingerprint FROM facts WHERE source=? AND until IS NULL", (name,)
        )
    }
    added = rows.keys() - old
    ended = old - rows.keys()
    with db:
        db.execute(
            "INSERT OR IGNORE INTO versions VALUES (?,?,?,?,?,?,?,?)",
            (
                name,
                version,
                release["published"],
                release["url"],
                encode(release["meta"]),
                len(rows),
                stamp,
                checksum,
            ),
        )
        if prior and prior["version"] == version and name == "trust":
            # The event file can be unchanged under a newer publisher manifest.
            # Preserve first observation, advance the source time and its digest together.
            db.execute(
                "UPDATE versions SET published=?,meta=? WHERE source=? AND version=?",
                (release["published"], encode(release["meta"]), name, version),
            )
        elif prior and prior["version"] == version and new_modified and not old_modified:
            # Enrich a version first seen before the publisher supplied modification time.
            meta = json.loads(prior["meta"])
            meta["modified_at"] = new_modified
            db.execute(
                "UPDATE versions SET meta=? WHERE source=? AND version=?",
                (encode(meta), name, version),
            )
        db.executemany(
            """UPDATE facts SET until=?,end_version=?
                           WHERE source=? AND fingerprint=? AND until IS NULL""",
            ((stamp, version, name, k) for k in ended),
        )
        db.executemany(
            """INSERT INTO facts(source,fingerprint,evidence,since,first_version)
                          VALUES(?,?,?,?,?)""",
            ((name, k, rows[k], stamp, version) for k in sorted(added)),
        )
        mark_ok(db, name, version, stamp)
    return len(added), len(ended)


def snapshot(db):
    sources = []
    for source in db.execute("SELECT * FROM sources ORDER BY name"):
        state = dict(source)
        state["ok"] = bool(state["ok"])
        version = current(db, state["name"])
        state.update(published="", url="", meta={}, count=0)
        if version:
            state.update(
                published=version["published"],
                url=version["url"],
                meta=json.loads(version["meta"]),
                count=version["count"],
            )
        sources.append(state)
    facts = [
        dict(
            json.loads(r["evidence"]),
            source=r["source"],
            since=r["since"],
            until=r["until"],
            version=r["first_version"],
            end_version=r["end_version"],
            fingerprint=r["fingerprint"],
        )
        for r in db.execute("SELECT * FROM facts ORDER BY source,id")
    ]
    return {"generated": now(), "sources": sources, "facts": facts}
