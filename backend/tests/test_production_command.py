"""Check the Docker entrypoint on Linux without starting a server."""

import json
from pathlib import Path
import subprocess
import sys

import pytest


@pytest.mark.skipif(sys.platform == "win32", reason="Gunicorn requires POSIX")
def test_production_gunicorn_config():
    backend = Path(__file__).resolve().parents[1]
    lines = (backend / "Dockerfile").read_text(encoding="utf-8").splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("CMD ["))
    command = lines[start][4:]
    for line in lines[start + 1:]:
        if not command.endswith("\\"):
            break
        command = command[:-1] + line
    program, *args = json.loads(command)
    assert program == "gunicorn"
    subprocess.run(
        [sys.executable, "-m", "gunicorn", "--check-config", *args],
        cwd=backend,
        check=True,
        timeout=30,
    )
