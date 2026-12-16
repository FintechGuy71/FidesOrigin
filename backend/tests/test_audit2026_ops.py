"""
[AUDIT 2026-12-08 · 单元 10] 部署与运维配置：状态变更请求回归测试。

背景：此前整个测试套件没有任何一个状态变更请求（唯一的 POST 是 POST /health
断言 405）→ CSRF、HMAC 请求签名、规则写鉴权三条控制零覆盖，
把中间件改坏也能全绿。

本文件补上第一条真实写路径（走完整 ASGI 栈：httpx AsyncClient + ASGITransport
+ asgi_lifespan.LifespanManager，见 tests/conftest.py 的 client 固件），
被测端点为 POST /api/v1/rules/（写操作，要求 admin 角色）：

  1. 缺签名头        → 401 Request signature required
  2. 签名错误        → 401 Invalid request signature
  3. 缺 CSRF 凭据    → 401 CSRF token missing
  4. 非 admin 角色   → 401 Admin role required
  5. 凭据+签名齐全   → 201，规则真的落库，审计主体是用户名而不是明文密钥

注意：这些用例不能使用 noauth 标记 —— 该标记会把签名中间件替换成直通，
恰好抹掉本文件要验证的控制。
"""

from __future__ import annotations

import json
import time
import uuid
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import select

from app.models import RiskRule

if TYPE_CHECKING:
    from collections.abc import Iterator

    from httpx import AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

RULES_PATH = "/api/v1/rules/"


@pytest.fixture(autouse=True)
def _isolate_rate_limit_bucket() -> Iterator[None]:
    """只验证 CSRF / 请求签名 / 写鉴权，不受套件其它用例的限流配额影响。

    应用的限流按客户端 IP 分桶，而 ASGI 测试客户端的源 IP 恒为 127.0.0.1，
    与套件里其它用例共用同一个 60 req/min 配额 —— 整轮跑完可能把本模块的
    请求挤成 429。这里只放大配额（限流逻辑本身由既有测试覆盖），不改动其它行为。
    """
    import app.core.security as security_module

    limiter = security_module.get_rate_limiter()
    original = limiter.requests_per_minute
    limiter.requests_per_minute = 10000
    try:
        yield
    finally:
        limiter.requests_per_minute = original


def _rule_payload(name: str) -> str:
    """构造 RiskRuleCreate 请求体（字段与 app/schemas.py 一致）。"""
    return json.dumps(
        {
            "name": name,
            "description": "audit 2026-12-08 ops unit regression rule",
            "rule_type": "PATTERN",
            "category": "audit",
            "condition": {"always_apply": True},
            "risk_weight": 0.5,
            "risk_score_impact": 10,
            "priority": 50,
        }
    )


def _signed_headers(method: str, path: str, body: str) -> dict[str, str]:
    """用服务端同一个签名器生成合法签名头（含一次性 nonce）。"""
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


def _hmac_enabled() -> bool:
    from app.config import get_settings

    return bool(get_settings().HMAC_ENABLED)


async def test_state_change_without_signature_is_rejected(client: AsyncClient) -> None:
    """缺签名头的写请求必须被拒绝（401）。"""
    body = _rule_payload("audit-signature-missing")
    response = await client.post(
        RULES_PATH,
        content=body,
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 401, response.text
    assert response.json()["message"] == "Request signature required"


async def test_state_change_with_invalid_signature_is_rejected(client: AsyncClient) -> None:
    """签名错误的写请求必须被拒绝（401）。"""
    if not _hmac_enabled():
        pytest.skip("HMAC_ENABLED=false：请求签名中间件被全局关闭")
    body = _rule_payload("audit-signature-invalid")
    headers = _signed_headers("POST", RULES_PATH, body)
    headers["X-Request-Signature"] = "0" * 64
    response = await client.post(RULES_PATH, content=body, headers=headers)
    assert response.status_code == 401, response.text
    assert response.json()["message"] == "Invalid request signature"


async def test_state_change_without_csrf_token_is_rejected(client: AsyncClient) -> None:
    """签名合法但缺 CSRF 双提交凭据 → 401（CSRF token missing）。"""
    if not _hmac_enabled():
        pytest.skip("HMAC_ENABLED=false：签名中间件被全局关闭，签名头无意义")
    body = _rule_payload("audit-csrf-missing")
    headers = _signed_headers("POST", RULES_PATH, body)
    # 刻意不带 Authorization / X-API-Key（带了就跳过 CSRF 校验），
    # 也不带 csrf cookie 与 X-CSRF-Token 头。
    response = await client.post(RULES_PATH, content=body, headers=headers)
    assert response.status_code == 401, response.text
    assert response.json()["message"] == "CSRF token missing"


async def test_state_change_with_non_admin_role_is_rejected(client: AsyncClient) -> None:
    """签名合法 + 普通角色 → 401（Admin role required）。"""
    from app.core.security import create_access_token

    if not _hmac_enabled():
        pytest.skip("HMAC_ENABLED=false：签名中间件被全局关闭")
    body = _rule_payload("audit-role-forbidden")
    headers = _signed_headers("POST", RULES_PATH, body)
    headers["Authorization"] = "Bearer " + create_access_token("audit-viewer", role="viewer")
    response = await client.post(RULES_PATH, content=body, headers=headers)
    assert response.status_code == 401, response.text
    assert response.json()["message"] == "Admin role required"


async def test_state_change_with_valid_credentials_creates_rule(client: AsyncClient, db_session: AsyncSession) -> None:
    """凭据 + 签名齐全 → 201，规则真的落库，审计主体是用户名而非明文密钥。"""
    from app.core.security import create_access_token

    if not _hmac_enabled():
        pytest.skip("HMAC_ENABLED=false：签名中间件被全局关闭")
    body = _rule_payload("audit-valid-create")
    headers = _signed_headers("POST", RULES_PATH, body)
    headers["Authorization"] = "Bearer " + create_access_token("audit-admin", role="admin")
    response = await client.post(RULES_PATH, content=body, headers=headers)
    assert response.status_code == 201, response.text
    payload = response.json()
    assert payload["name"] == "audit-valid-create"
    assert payload["created_by"] == "audit-admin"

    result = await db_session.execute(
        select(RiskRule).where(RiskRule.name == "audit-valid-create")
    )
    rule = result.scalar_one()
    assert rule.created_by == "audit-admin"
    assert rule.is_active is True


async def test_signed_admin_cannot_publish_a_condition_without_an_executor(client: AsyncClient) -> None:
    from app.core.security import create_access_token

    payload = json.loads(_rule_payload("audit-unsupported"))
    payload["condition"] = {"pattern": "0xdeadbeef"}
    body = json.dumps(payload)
    headers = _signed_headers("POST", RULES_PATH, body)
    headers["Authorization"] = "Bearer " + create_access_token("audit-admin", role="admin")
    response = await client.post(RULES_PATH, content=body, headers=headers)
    assert response.status_code == 400, response.text
    assert "executable" in response.json()["message"]


async def test_separate_draft_route_requires_explicit_inactive_and_admin(client: AsyncClient) -> None:
    from app.core.security import create_access_token

    path = "/api/v1/rules/drafts"
    payload = json.loads(_rule_payload("draft-condition"))
    payload["condition"] = {"unsupported": True}
    for enabled, role, expected in (
        (None, "admin", 400), (True, "admin", 400), (False, "viewer", 401), (False, "admin", 201)
    ):
        if enabled is not None:
            payload["is_active"] = enabled
        body = json.dumps(payload)
        headers = _signed_headers("POST", path, body)
        headers["Authorization"] = "Bearer " + create_access_token("audit-drafter", role=role)
        response = await client.post(path, content=body, headers=headers)
        assert response.status_code == expected, response.text
        if expected == 201:
            assert response.json()["is_active"] is False
