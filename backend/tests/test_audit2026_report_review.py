r"""[AUDIT 2026-12-08 · P1] 举报审核闭环回归测试。

背景：`POST /api/v1/address/{address}/report` 写死 `status="pending"`，而全仓没有任何
一处能把 status 改成 `confirmed` / `rejected`（controllers/ 下无 review / approve /
reject 路由）。于是 `ReportedAddressStrategy`（risk_engine_service.py:91）的
`AddressReport.status == "confirmed"` 永远为 0 —— 无论多少用户举报，举报规则永不触发，
社区风险情报对风险分零贡献。

本文件验证新增的管理员闭环：

  1. 未鉴权 / 非 admin 角色 → 401（列表与审核两个端点都要）
  2. pending → confirmed：状态、审核人、审核时间真的落库，且举报规则开始计数
  3. pending → rejected：落库，且举报规则**不**计数（判据保持 `== "confirmed"`）
  4. 非法状态转移（已审核再审）→ 409；未知 id → 404；非法 decision → 422
  5. 列表端点按状态过滤、分页正确；非法状态过滤 → 400

注意：不能使用 noauth 标记 —— 该标记会把签名中间件替换成直通，
恰好抹掉本文件要验证的控制。

运行方式（必须使用独立数据库）::

    $env:TEST_DATABASE_URL="postgresql+asyncpg://postgres:@127.0.0.1:$port/fides_audit_review"
    $env:DATABASE_URL=$env:TEST_DATABASE_URL
    $env:DATABASE_URL_SYNC="postgresql://postgres:@127.0.0.1:$port/fides_audit_review"
    $env:TESTING='true'
    Set-Location <root>\backend
    & "<root>\backend\.venv\Scripts\python.exe" -m pytest -q tests/test_audit2026_report_review.py
"""

from __future__ import annotations

import json
import time
import uuid
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import select

from app.core.exceptions import ConflictException, ValidationException
from app.models import AddressReport, RiskRule
from app.repositories.address_repository import AddressRepository
from app.services.blockscout_service import BlockscoutService
from app.services.risk_engine_service import ReportedAddressStrategy

if TYPE_CHECKING:
    from collections.abc import Iterator

    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

# EIP-55 校验和形式（故意混合大小写：仓库边界必须折叠成小写）
ADDRESS = "0x175d44451403Edf28469dF03A9280c1197ADb92c"
ADDRESS_2 = "0x8ba1f109551bD432803012645Ac136ddd64DBA72"
ADDRESS_LOWER = ADDRESS.lower()
ADDRESS_2_LOWER = ADDRESS_2.lower()
CHAIN = "ethereum"
REPORTS_PATH = "/api/v1/address/reports"


@pytest.fixture(autouse=True)
def _isolate_rate_limit_bucket() -> Iterator[None]:
    """只验证举报审核闭环，不受套件其它用例的限流配额影响。

    应用的限流按客户端 IP 分桶，而 ASGI 测试客户端的源 IP 恒为 127.0.0.1，
    与套件里其它用例共用同一个 60 req/min 配额 —— 整轮跑完可能把本模块的
    请求挤成 429。这里只放大配额（限流逻辑本身由既有测试覆盖）。
    """
    import app.core.security as security_module

    limiter = security_module.get_rate_limiter()
    original = limiter.requests_per_minute
    limiter.requests_per_minute = 10000
    try:
        yield
    finally:
        limiter.requests_per_minute = original


def _signed_headers(method: str, path: str, body: str = "") -> dict[str, str]:
    """用服务端同一个签名器生成合法签名头（含一次性 nonce）。

    path 必须与 `request.url.path + "?" + request.url.query` 逐字一致：
    签名覆盖面含 query string（security.py:598）。
    """
    from app.core.security import get_request_signer

    signer = get_request_signer()
    timestamp = str(int(time.time()))
    nonce = uuid.uuid4().hex
    signature = signer.sign_request(method, path, timestamp, body, nonce)
    return {
        "Content-Type": "application/json",
        "X-Request-Timestamp": timestamp,
        "X-Request-Signature": signature,
        "X-Request-Nonce": nonce,
    }


def _auth_headers(
    method: str,
    path: str,
    body: str = "",
    role: str = "admin",
    username: str = "audit-admin",
) -> dict[str, str]:
    """签名头 + 指定角色的 JWT Bearer。"""
    from app.core.security import create_access_token

    headers = _signed_headers(method, path, body)
    headers["Authorization"] = "Bearer " + create_access_token(username, role=role)
    return headers


async def _make_report(
    db_session: AsyncSession,
    address: str = ADDRESS,
    chain: str = CHAIN,
    report_type: str = "scam",
) -> AddressReport:
    repo = AddressRepository(db_session)
    return await repo.create_report(
        address=address,
        chain=chain,
        report_type=report_type,
        description="举报审核闭环回归用例",
    )


async def _evaluate_reported(db_session: AsyncSession, address: str, chain: str = CHAIN) -> tuple[float, str]:
    """按生产判据（status == "confirmed"）跑一次举报策略，返回 (score, description)。"""
    rule = RiskRule(
        name="reported_address",
        description="地址被举报",
        rule_type="PATTERN",
        category="reputation",
        condition={"min_reports": 1},
        risk_score_impact=50,
        risk_weight=1.0,
        priority=10,
        is_active=True,
    )
    return await ReportedAddressStrategy().evaluate(
        address, chain, rule, db_session, BlockscoutService()
    )


# ==================== 负向对照：审核前必须不计数 ====================


async def test_pending_report_is_not_counted_before_review(db_session: AsyncSession) -> None:
    """未审核的举报不得让规则计数 —— 证明本文件其余断言有牙齿。"""
    report = await _make_report(db_session)
    assert report.status == "pending"
    assert report.reviewed_by is None
    assert report.reviewed_at is None

    score, description = await _evaluate_reported(db_session, ADDRESS_LOWER)
    assert score == 0, f"pending 举报不得计入风险，实际得分 {score}（{description}）"


# ==================== 鉴权 ====================


async def test_list_reports_requires_authentication(client: AsyncClient) -> None:
    """列表端点未鉴权 → 401。"""
    response = await client.get(REPORTS_PATH, headers=_signed_headers("GET", REPORTS_PATH))
    assert response.status_code == 401, response.text


async def test_list_reports_rejects_non_admin_role(client: AsyncClient) -> None:
    """列表端点普通角色 → 401 Admin role required。"""
    headers = _auth_headers(
        "GET", REPORTS_PATH, role="viewer", username="audit-viewer"
    )
    response = await client.get(REPORTS_PATH, headers=headers)
    assert response.status_code == 401, response.text
    assert response.json()["message"] == "Admin role required"


async def test_review_rejects_non_admin_role(client: AsyncClient, db_session: AsyncSession) -> None:
    """审核端点普通角色 → 401，且不得产生任何状态变更。"""
    report = await _make_report(db_session)
    path = f"{REPORTS_PATH}/{report.id}/review"
    body = json.dumps({"decision": "confirmed"})
    headers = _auth_headers("POST", path, body, role="viewer", username="audit-viewer")

    response = await client.post(path, content=body, headers=headers)
    assert response.status_code == 401, response.text
    assert response.json()["message"] == "Admin role required"

    await db_session.refresh(report)
    assert report.status == "pending", "鉴权失败不得改动举报状态"
    assert report.reviewed_by is None


# ==================== pending → confirmed ====================


async def test_pending_report_can_be_confirmed(client: AsyncClient, db_session: AsyncSession) -> None:
    """确认举报：状态 / 审核人 / 审核时间落库，且举报规则开始计数。"""
    report = await _make_report(db_session)
    path = f"{REPORTS_PATH}/{report.id}/review"
    body = json.dumps({"decision": "confirmed", "note": "证据充分"})

    response = await client.post(
        path, content=body, headers=_auth_headers("POST", path, body)
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["status"] == "confirmed"
    assert payload["reviewed_by"] == "audit-admin"
    assert payload["review_note"] == "证据充分"
    assert payload["address"] == ADDRESS_LOWER
    assert payload["reviewed_at"], "审核时间必须回填"

    await db_session.refresh(report)
    assert report.status == "confirmed"
    assert report.reviewed_by == "audit-admin"
    assert report.reviewed_at is not None

    score, description = await _evaluate_reported(db_session, ADDRESS_LOWER)
    assert score > 0, "确认后的举报必须让 reported_address 规则开始计数"
    assert "1" in description, description


# ==================== pending → rejected ====================


async def test_pending_report_can_be_rejected_and_is_not_counted(client: AsyncClient, db_session: AsyncSession) -> None:
    """驳回举报：落库为 rejected，且不计入风险（判据仍是 status == "confirmed"）。"""
    report = await _make_report(db_session)
    path = f"{REPORTS_PATH}/{report.id}/review"
    body = json.dumps({"decision": "rejected", "note": "证据不足"})

    response = await client.post(
        path, content=body, headers=_auth_headers("POST", path, body)
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["status"] == "rejected"
    assert payload["review_note"] == "证据不足"

    await db_session.refresh(report)
    assert report.status == "rejected"

    score, description = await _evaluate_reported(db_session, ADDRESS_LOWER)
    assert score == 0, f"驳回的举报不得计入风险，实际得分 {score}（{description}）"


# ==================== 非法状态转移 / 非法输入 ====================


async def test_reviewed_report_cannot_be_reviewed_again(client: AsyncClient, db_session: AsyncSession) -> None:
    """已审核记录再次审核 → 409，且不得覆盖第一次的结论。"""
    report = await _make_report(db_session)
    path = f"{REPORTS_PATH}/{report.id}/review"

    body = json.dumps({"decision": "confirmed"})
    first = await client.post(
        path, content=body, headers=_auth_headers("POST", path, body)
    )
    assert first.status_code == 200, first.text

    body2 = json.dumps({"decision": "rejected"})
    second = await client.post(
        path, content=body2, headers=_auth_headers("POST", path, body2)
    )
    assert second.status_code == 409, second.text

    await db_session.refresh(report)
    assert report.status == "confirmed", "第二次审核不得覆盖第一次的结论"
    assert report.reviewed_by == "audit-admin"


async def test_unknown_report_id_returns_404(client: AsyncClient) -> None:
    """未知举报 id → 404。"""
    path = f"{REPORTS_PATH}/{uuid.uuid4()}/review"
    body = json.dumps({"decision": "confirmed"})

    response = await client.post(
        path, content=body, headers=_auth_headers("POST", path, body)
    )
    assert response.status_code == 404, response.text


async def test_invalid_decision_is_rejected(client: AsyncClient, db_session: AsyncSession) -> None:
    """非法审核结论 → 422，且记录保持 pending。"""
    report = await _make_report(db_session)
    path = f"{REPORTS_PATH}/{report.id}/review"
    body = json.dumps({"decision": "maybe"})

    response = await client.post(
        path, content=body, headers=_auth_headers("POST", path, body)
    )
    assert response.status_code == 422, response.text

    await db_session.refresh(report)
    assert report.status == "pending"


async def test_repository_review_report_only_transitions_from_pending(db_session: AsyncSession) -> None:
    """仓储层：条件 UPDATE 只允许 pending 出发；非法 decision 在触库前即被拒。"""
    repo = AddressRepository(db_session)
    report = await _make_report(db_session)

    confirmed = await repo.review_report(report.id, "confirmed", "op-1", "ok")
    assert confirmed.status == "confirmed"
    assert confirmed.reviewed_by == "op-1"
    assert confirmed.review_note == "ok"

    with pytest.raises(ConflictException):
        await repo.review_report(report.id, "rejected", "op-2")

    with pytest.raises(ValidationException):
        await repo.review_report(uuid.uuid4(), "pending", "op-3")


# ==================== 列表端点 ====================


async def test_list_reports_filters_by_status_and_paginates(client: AsyncClient, db_session: AsyncSession) -> None:
    """列表：总数、状态过滤、分页均正确。"""
    repo = AddressRepository(db_session)
    await _make_report(db_session, address=ADDRESS)
    await _make_report(db_session, address=ADDRESS_2)
    third = await _make_report(db_session, address=ADDRESS_2, report_type="phishing")
    await repo.review_report(third.id, "confirmed", "audit-admin")

    response = await client.get(
        REPORTS_PATH, headers=_auth_headers("GET", REPORTS_PATH)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 3
    assert len(body["items"]) == 3
    assert {item["status"] for item in body["items"]} == {"pending", "confirmed"}

    pending_path = f"{REPORTS_PATH}?status=pending"
    response = await client.get(
        pending_path, headers=_auth_headers("GET", pending_path)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 2
    assert all(item["status"] == "pending" for item in body["items"])

    paged_path = f"{REPORTS_PATH}?page=1&page_size=2"
    response = await client.get(paged_path, headers=_auth_headers("GET", paged_path))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 3
    assert body["pages"] == 2
    assert len(body["items"]) == 2

    by_address = f"{REPORTS_PATH}?address={ADDRESS_2}"
    response = await client.get(
        by_address, headers=_auth_headers("GET", by_address)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 2
    assert all(item["address"] == ADDRESS_2_LOWER for item in body["items"])


async def test_list_reports_rejects_invalid_status_filter(client: AsyncClient) -> None:
    """非法状态过滤 → 400（不得静默忽略成「全部」）。"""
    path = f"{REPORTS_PATH}?status=bogus"
    response = await client.get(path, headers=_auth_headers("GET", path))
    assert response.status_code == 400, response.text


async def test_list_reports_exposes_review_metadata(client: AsyncClient, db_session: AsyncSession) -> None:
    """已审核记录必须带审核留痕，便于运维追溯。"""
    repo = AddressRepository(db_session)
    report = await _make_report(db_session)
    await repo.review_report(report.id, "rejected", "audit-admin", "证据不足")

    response = await client.get(
        REPORTS_PATH, headers=_auth_headers("GET", REPORTS_PATH)
    )
    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["status"] == "rejected"
    assert item["reviewed_by"] == "audit-admin"
    assert item["review_note"] == "证据不足"
    assert item["reviewed_at"]

    result = await db_session.execute(
        select(AddressReport).where(AddressReport.id == report.id)
    )
    stored = result.scalar_one()
    assert stored.reviewed_by == "audit-admin"
