"""FidesOrigin services with lazy imports to avoid circular package initialization."""
from importlib import import_module
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .alert_service import AlertService as AlertService
    from .blockscout_service import BlockscoutService as BlockscoutService
    from .cache_service import CacheService as CacheService
    from .risk_engine_service import RiskEngineService as RiskEngineService
    from .risk_sync_service import RiskSyncService as RiskSyncService
    from .websocket_manager import WebSocketManager as WebSocketManager

_EXPORTS = {
    "AlertService": "alert_service",
    "BlockscoutService": "blockscout_service",
    "CacheService": "cache_service",
    "RiskEngineService": "risk_engine_service",
    "RiskSyncService": "risk_sync_service",
    "WebSocketManager": "websocket_manager",
}
__all__ = list(_EXPORTS)


def __getattr__(name: str) -> object:
    if name not in _EXPORTS:
        raise AttributeError(name)
    module = import_module(f"app.services.{_EXPORTS[name]}")
    value = getattr(module, name)
    globals()[name] = value
    return value
