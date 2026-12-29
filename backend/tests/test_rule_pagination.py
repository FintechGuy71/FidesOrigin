"""Rule filters apply before counting and paginating the result."""

from __future__ import annotations

import time
from typing import TYPE_CHECKING

from app.core.security import create_access_token, get_request_signer
from app.models import RiskRule

if TYPE_CHECKING:
    from httpx import AsyncClient, Response
    from sqlalchemy.ext.asyncio import AsyncSession


async def test_rule_pages_distinguish_all_from_inactive(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    db_session.add_all([
        RiskRule(name=f"rule-{i}", category="compliance", priority=i, is_active=i % 2 == 0)
        for i in range(1, 42)
    ])
    db_session.add(RiskRule(name="other", category="custom", priority=1, is_active=False))
    await db_session.commit()
    path = "/api/v1/rules/?category=compliance&rule_type=PATTERN"

    async def read(query: str) -> Response:
        url = f"{path}&{query}"
        timestamp = str(int(time.time()))
        return await client.get(url, headers={
            "Authorization": "Bearer " + create_access_token("rule-reader", role="viewer"),
            "X-Request-Timestamp": timestamp,
            "X-Request-Signature": get_request_signer().sign_request("GET", url, timestamp, ""),
        })

    for query, applied, total, page, expected in [
        ("page=1", "active", 20, 1, range(2, 41, 2)),
        ("status=active&page=2", "active", 20, 2, []),
        ("active_only=false&page=1&page_size=20", "all", 41, 1, range(1, 21)),
        ("active_only=false&page=3&page_size=20", "all", 41, 3, [41]),
        ("status=inactive&page=1", "inactive", 21, 1, range(1, 41, 2)),
        ("status=inactive&page=2", "inactive", 21, 2, [41]),
        ("status=inactive&page=3", "inactive", 21, 3, []),
        ("status=inactive&limit=20&offset=20", "inactive", 21, 2, [41]),
    ]:
        response = await read(query)
        assert response.status_code == 200
        data = response.json()
        assert data["applied_status"] == applied
        assert data["total"] == total
        assert data["page"] == page
        assert [item["name"] for item in data["items"]] == [f"rule-{i}" for i in expected]
    for invalid in [
        "status=inactive&active_only=true", "offset=1&limit=20", "offset=0&page=2",
        "page_size=10&limit=20", "offset=1000000&limit=100",
    ]:
        assert (await read(invalid)).status_code == 400
