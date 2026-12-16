"""Preserve single-attempt Redis operations across redis-py upgrades."""

from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff


def single_attempt() -> Retry:
    # redis-py 8 defaults to ten retries. A delayed ping stalls startup and
    # replaying commands such as INCR or XADD can apply a write twice.
    # Each connection pool owns its retry policy. Callers handle recovery.
    return Retry(NoBackoff(), 0)


def redis_text(value: bytes | str) -> str:
    """Decode a Redis value once, regardless of the pool's decode_responses option."""
    return value.decode() if isinstance(value, bytes) else value
