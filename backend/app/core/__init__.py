"""FidesOrigin core exports with lazy imports to prevent circular initialization."""
from importlib import import_module
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .di import DIContainer as DIContainer
    from .di import get_container as get_container
    from .exceptions import AuthenticationException as AuthenticationException
    from .exceptions import ConflictException as ConflictException
    from .exceptions import DatabaseException as DatabaseException
    from .exceptions import ErrorCode as ErrorCode
    from .exceptions import FidesException as FidesException
    from .exceptions import NotFoundException as NotFoundException
    from .exceptions import RateLimitException as RateLimitException
    from .exceptions import RiskCalculationException as RiskCalculationException
    from .exceptions import ValidationException as ValidationException
    from .lock_manager import DistributedLockManager as DistributedLockManager
    from .lock_manager import get_lock_manager as get_lock_manager
    from .logging import get_logger as get_logger
    from .message_queue import MessageQueue as MessageQueue
    from .message_queue import get_message_queue as get_message_queue
    from .security import HMACValidator as HMACValidator
    from .security import RateLimiter as RateLimiter
    from .security import get_hmac_validator as get_hmac_validator
    from .security import get_rate_limiter as get_rate_limiter
    from .security import verify_api_key as verify_api_key

_EXPORTS = {
    "DIContainer": "di",
    "get_container": "di",
    "DistributedLockManager": "lock_manager",
    "get_lock_manager": "lock_manager",
    "MessageQueue": "message_queue",
    "get_message_queue": "message_queue",
    "get_logger": "logging",
    "ErrorCode": "exceptions",
    "FidesException": "exceptions",
    "AuthenticationException": "exceptions",
    "NotFoundException": "exceptions",
    "ValidationException": "exceptions",
    "ConflictException": "exceptions",
    "RateLimitException": "exceptions",
    "DatabaseException": "exceptions",
    "RiskCalculationException": "exceptions",
    "HMACValidator": "security",
    "RateLimiter": "security",
    "get_hmac_validator": "security",
    "get_rate_limiter": "security",
    "verify_api_key": "security",
}
__all__ = list(_EXPORTS)


def __getattr__(name: str) -> object:
    if name not in _EXPORTS:
        raise AttributeError(name)
    module = import_module(f"app.core.{_EXPORTS[name]}")
    value = getattr(module, name)
    globals()[name] = value
    return value
