"""Check the restored release while holding the production workflow lock."""

import json
import os
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path


def due(event: str, generated: str, now: datetime) -> bool:
    if event in ("workflow_dispatch", "push"):
        return True
    if event not in ("schedule", "repository_dispatch"):
        raise ValueError("unexpected release event")
    age = now - datetime.fromisoformat(generated)
    if age < timedelta(0):
        raise ValueError("release timestamp is in the future")
    return age >= timedelta(minutes=20)


if __name__ == "__main__":
    previous = json.loads(Path(sys.argv[1]).read_bytes())
    build = due(
        os.environ["GITHUB_EVENT_NAME"],
        previous.get("staged", previous)["generated"],
        datetime.now(UTC),
    )
    print("due=true" if build else "due=false")
