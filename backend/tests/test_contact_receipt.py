
from __future__ import annotations

import uuid
from typing import TYPE_CHECKING

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.core.security import get_current_admin_user
from app.main import app
from app.models import ContactInquiry

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from httpx import AsyncClient

# Only the contact table is needed; the full production schema uses PostgreSQL-only types.
engine = create_async_engine(
    "sqlite+aiosqlite:///:memory:", poolclass=StaticPool, connect_args={"check_same_thread": False}
)


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def setup_test_database() -> AsyncIterator[None]:
    async with engine.begin() as connection:
        await connection.run_sync(ContactInquiry.metadata.tables[ContactInquiry.__tablename__].create)
    yield
    async with engine.begin() as connection:
        await connection.run_sync(ContactInquiry.metadata.tables[ContactInquiry.__tablename__].drop)
    await engine.dispose()


@pytest_asyncio.fixture
async def db_session() -> AsyncIterator[AsyncSession]:
    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        yield session


@pytest.mark.asyncio
async def test_contact_receipt_is_admin_only_and_contains_no_private_fields(client: AsyncClient, db_session: AsyncSession) -> None:
    inquiry = ContactInquiry(
        name="Receipt Test", email="receipt@example.com", message="private message", ip="192.0.2.1"
    )
    db_session.add(inquiry)
    await db_session.commit()
    await db_session.refresh(inquiry)

    unauthorized = await client.get(f"/api/v1/contact/{inquiry.id}/receipt")
    assert unauthorized.status_code in (401, 403)

    async def admin() -> str:
        return "release-auditor"

    app.dependency_overrides[get_current_admin_user] = admin
    try:
        response = await client.get(f"/api/v1/contact/{inquiry.id}/receipt")
    finally:
        app.dependency_overrides.pop(get_current_admin_user, None)
    assert response.status_code == 200
    body = response.json()
    assert body["stored"] is True
    assert body["receiptId"] == str(inquiry.id)
    assert body["notificationDelivery"] == "not_observed"
    assert not {"name", "email", "message", "ip"}.intersection(body)

    app.dependency_overrides[get_current_admin_user] = admin
    try:
        missing = await client.get(f"/api/v1/contact/{uuid.uuid4()}/receipt")
    finally:
        app.dependency_overrides.pop(get_current_admin_user, None)
    assert missing.status_code == 404
