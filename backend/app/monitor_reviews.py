"""Run one authenticated review command from stdin. No HTTP endpoint or background task."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
from typing import TYPE_CHECKING, Any

from pydantic import ValidationError

from app.config import get_settings
from app.core.di import get_container, init_container, shutdown_container
from app.core.exceptions import AuthenticationException, FidesError
from app.core.logging import setup_logging
from app.core.security import get_current_admin_user, verify_api_key_record
from app.database import get_async_engine, get_async_session_maker
from app.services.chain_registry_service import chain_registry_service
from app.services.monitor_reviews import MonitorReviews, ReviewCommand

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


async def execute_review(
    command: ReviewCommand,
    db: AsyncSession,
    *,
    tenant_key: str,
    operator_token: str,
) -> dict[str, Any]:
    operator = await get_current_admin_user(operator_token)
    tenant = await verify_api_key_record(tenant_key, db)
    if tenant is None:
        raise AuthenticationException("Invalid or expired tenant key")
    reviews = MonitorReviews(
        get_container().get_risk_engine(db), tenant_id=tenant.id, operator=operator
    )
    if command.action == "pending":
        return {"pending": await reviews.pending(command)}
    if command.action == "history":
        events = await reviews.history(command)
        return {
            "history": [event.model_dump(mode="json") for event in events],
            "overdue": bool(events and events[0].overdue),
        }
    receipt = await reviews.record(command)
    return {"receipt": receipt.model_dump(mode="json"), "overdue": receipt.overdue}


async def _run(command: ReviewCommand) -> dict[str, Any]:
    operator_token = os.environ.get("FIDES_MONITOR_ADMIN_TOKEN")
    tenant_key = os.environ.get("FIDES_MONITOR_API_KEY")
    if not operator_token or not tenant_key:
        raise AuthenticationException("Operator and tenant credentials required")
    get_settings().validate_security()
    try:
        await init_container()
        async with get_async_session_maker().begin() as db:
            return await execute_review(
                command, db, tenant_key=tenant_key, operator_token=operator_token
            )
    finally:
        await chain_registry_service.close()
        await shutdown_container()
        await get_async_engine().dispose()


def main() -> int:
    # Only emit receipts and fixed codes. Validation errors can include raw input.
    # Route structlog through the standard logger before silencing it.
    setup_logging()
    logging.disable(logging.CRITICAL)
    try:
        payload = sys.stdin.buffer.read(16_385)
        if len(payload) > 16_384:
            raise ValueError("Oversized input")
        command = ReviewCommand.model_validate_json(payload)
        result = asyncio.run(_run(command))
    except (ValueError, ValidationError):
        print('{"error":"invalid_command"}', file=sys.stderr)
    except FidesError as exc:
        print(json.dumps({"error": exc.error_code}), file=sys.stderr)
    except Exception:
        print('{"error":"review_unavailable"}', file=sys.stderr)
    else:
        print(json.dumps(result, ensure_ascii=True, allow_nan=False))
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
