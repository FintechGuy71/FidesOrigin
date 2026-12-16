"""Best-effort publication owned by the request transaction."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from sqlalchemy import event

from app.core.logging import get_logger

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession
    from sqlalchemy.orm import Session

    from app.services.cache_service import CacheService

logger = get_logger(__name__)
_QUEUE = "risk_cache_publications"


class CachePublications:
    """The DB owner explicitly publishes only after its outer commit succeeds."""

    def __init__(self, session: AsyncSession) -> None:
        self.pending: dict[str, tuple[CacheService, object, int]] = {}
        session.info[_QUEUE] = self
        event.listen(session.sync_session, "after_rollback", self._discard)

    def _discard(self, _session: Session) -> None:
        # A rolled-back savepoint can also contain queued writes. Dropping all
        # entries costs cache hits but never publishes a rolled-back result.
        self.pending.clear()

    async def publish(self) -> None:
        try:
            async with asyncio.timeout(0.3):
                for key, (cache, value, ttl) in self.pending.items():
                    if value is None:
                        await cache.delete(key)
                    else:
                        await cache.set_json(key, value, expire=ttl)
        except Exception as exc:
            logger.warning("post_commit_cache_failed", error_type=type(exc).__name__)
        finally:
            self.pending.clear()


def cache_after_commit(
    session: AsyncSession,
    cache: CacheService,
    key: str,
    value: object = None,
    ttl: int = 0,
) -> None:
    """A session without an owning publisher never writes to a shared cache."""
    queue = session.info.get(_QUEUE) if isinstance(session.info, dict) else None
    if isinstance(queue, CachePublications):
        queue.pending[key] = (cache, value, ttl)
