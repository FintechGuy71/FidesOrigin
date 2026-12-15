"""Check the image default and Render override on Linux without starting a server."""

import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

import pytest

RENDER_COMMAND = (
    "gunicorn -k uvicorn.workers.UvicornWorker -w 2 --bind 0.0.0.0:8000 "
    "--access-logfile - --error-logfile - --log-level info --timeout 60 --keep-alive 5 "
    "app.main:app"
)


@pytest.mark.skipif(sys.platform == "win32", reason="Gunicorn requires POSIX")
@pytest.mark.parametrize(
    ("override", "workers"), [(None, 4), (RENDER_COMMAND, 2)], ids=["docker", "render"]
)
def test_production_gunicorn_config(override: str | None, workers: int) -> None:
    backend = Path(__file__).resolve().parents[1]
    dockerfile = (backend / "Dockerfile").read_text(encoding="utf-8")
    lines = dockerfile.rsplit("\nFROM ", 1)[1].replace("\\\n", "").splitlines()
    # Only the final stage supplies runtime defaults, never the test runner's shell.
    gunicorn_args = ""
    for line in lines:
        if line.startswith("ENV GUNICORN_CMD_ARGS="):
            gunicorn_args = shlex.split(line)[1].split("=", 1)[1]
    command = next(line[4:] for line in lines if line.startswith("CMD ["))
    program, *args = shlex.split(override) if override else json.loads(command)
    assert program == "gunicorn"
    # --print-config also checks that Gunicorn can load the application.
    result = subprocess.run(
        [sys.executable, "-m", "gunicorn", "--print-config", *args],
        cwd=backend,
        env={**os.environ, "GUNICORN_CMD_ARGS": gunicorn_args},
        check=True,
        stdout=subprocess.PIPE,
        text=True,
        timeout=30,
    )
    # The container's system user has no writable home for gunicorn.ctl.
    settings = [line.split() for line in result.stdout.splitlines()]
    assert ["control_socket_disable", "=", "True"] in settings
    assert ["workers", "=", str(workers)] in settings
