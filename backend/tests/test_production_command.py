"""Check the Docker entrypoint on Linux without starting a server."""

import json
import subprocess
import sys
from pathlib import Path

import pytest


@pytest.mark.skipif(sys.platform == "win32", reason="Gunicorn requires POSIX")
def test_production_gunicorn_config() -> None:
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
    # --print-config also checks that Gunicorn can load the application.
    result = subprocess.run(
        [sys.executable, "-m", "gunicorn", "--print-config", *args],
        cwd=backend,
        check=True,
        stdout=subprocess.PIPE,
        text=True,
        timeout=30,
    )
    # The container's system user has no writable home for gunicorn.ctl.
    assert any(
        line.split() == ["control_socket_disable", "=", "True"]
        for line in result.stdout.splitlines()
    )
