"""Exercise the actual isolated BBS issuer against the authenticated ASGI gate."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock
from uuid import uuid4

import pytest
from sqlalchemy import update

from app.core.security import get_request_signer
from app.models import DailySyncAttempt, DailySyncRelease
from app.services import evidence_health
from tests.test_api import create_test_api_key
from tests.test_evidence_health import CHECK, HEALTH, publish

if TYPE_CHECKING:
    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("FO_ISSUER_TEST") != "1",
        reason="Run the cross-runtime check with the pinned credential-pilot dependencies",
    ),
]


async def evaluate(
    client: AsyncClient, key: str, payload: dict[str, Any]
) -> tuple[int, dict[str, Any]]:
    body = json.dumps(payload, separators=(",", ":"))
    timestamp, nonce = str(int(time.time())), uuid4().hex
    response = await client.post(
        CHECK,
        content=body,
        headers={
            "X-API-Key": key,
            "Content-Type": "application/json",
            "X-Request-Timestamp": timestamp,
            "X-Request-Nonce": nonce,
            "X-Request-Signature": get_request_signer().sign_request(
                "POST", CHECK, timestamp, body, nonce
            ),
        },
    )
    assert response.headers["cache-control"] == "no-store"
    receipt = response.json()
    assert receipt["transaction_authorized"] is False
    assert receipt["challenge_digest"] == payload["challenge_digest"]
    return response.status_code, receipt


@pytest.mark.parametrize(
    ("mode", "reason"),
    [
        ("healthy", None),
        ("source_failure", "source_unavailable"),
        ("missing_document", "source_evidence_incomplete"),
        ("failed_refresh", "attempt_failed"),
        ("replay", None),
    ],
)
async def test_issuer_consumes_authenticated_gate_result(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
    reason: str | None,
) -> None:
    data = await publish(db_session, defect=mode)
    start = datetime.fromisoformat(data["evidence_at"])
    # Make the one-hour credential window independent of CI wall clock.
    await db_session.execute(
        update(DailySyncRelease).values(activated_at=start + timedelta(seconds=10))
    )
    await db_session.execute(
        update(DailySyncAttempt).values(finished_at=start + timedelta(seconds=15))
    )
    now = start + timedelta(hours=2)
    if mode == "failed_refresh":
        # Yesterday's active snapshot has another 119 minutes of lifetime.
        now = start + timedelta(days=1, minutes=1)
        db_session.add(
            DailySyncAttempt(
                chain="sepolia",
                run_id="12345892",
                started_at=now - timedelta(seconds=60),
                schedule_day=now.date(),
                finished_at=now - timedelta(seconds=1),
                status="failed",
            )
        )
    await db_session.commit()
    fixed = Mock(wraps=datetime)
    fixed.now.return_value = now
    monkeypatch.setattr(evidence_health, "datetime", fixed)
    key = "synthetic-pilot-exchange"
    await create_test_api_key(db_session, key)
    state = await client.get(HEALTH, headers={"X-API-Key": key})
    assert state.status_code == (503 if reason else 200)
    snapshot = state.json()
    release = {k: snapshot[k] for k in ("data_version", "policy_version", "root", "block_hash")}
    node = shutil.which("node")
    assert node
    worker = Path(__file__).with_name("issuer-exchange.mjs")
    process = await asyncio.create_subprocess_exec(
        node,
        str(worker),
        # Windows needs SystemRoot for the OS random provider. Never pass database
        # credentials, alert settings, or Node loader overrides to the issuer.
        env={"SystemRoot": os.environ["SYSTEMROOT"]} if os.name == "nt" else {},
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        assert process.stdin and process.stdout
        async with asyncio.timeout(15):
            process.stdin.write(
                json.dumps({"release": release, "now": int(now.timestamp() * 1000)}).encode()
                + b"\n"
            )
            await process.stdin.drain()
            request = json.loads(await process.stdout.readline())
            assert set(request) == {
                "challenge_digest",
                "chain",
                "data_version",
                "policy_version",
                "expires_at",
            }
            status, receipt = await evaluate(client, key, request)
            assert status == (503 if reason else 200)
            if reason:
                assert receipt["status"] == "stop" and reason in receipt["reason_codes"]
            if mode == "replay":
                old = {**request, "challenge_digest": "f1" * 32}
                assert old != request
                status, receipt = await evaluate(client, key, old)
                assert status == 200
            process.stdin.write(json.dumps({"status": status, "body": receipt}).encode() + b"\n")
            await process.stdin.drain()
            process.stdin.close()
            outcome = json.loads(await process.stdout.readline())
            assert await process.wait() == 0
            accepted = mode == "healthy"
            assert outcome == {
                "issued": accepted,
                "reserved": accepted,
                "verified": accepted,
                "replayed": False,
                "authorized": False,
            }
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
