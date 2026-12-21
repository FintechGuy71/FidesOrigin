"""WebSocket 实时监控与连接统计。"""

import asyncio
import json
import math
import secrets
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Query, WebSocketDisconnect
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.controllers.request_types import HTTPRequest, WebSocketConnection
from app.core.di import get_container, get_db, get_ws_manager
from app.core.logging import get_logger
from app.core.security import get_current_user, oauth2_scheme
from app.repositories.address_repository import AddressRecordConflict
from app.schemas import MonitorScope, MonitorStreamMessage, MonitorSubscription
from app.services.evidence_health import (
    EvidenceHealth,
    IssuanceCheck,
    IssuanceReceipt,
    check_issuance,
    evidence_health,
)
from app.services.websocket_manager import WebSocketManager
from app.validators import validate_address

logger = get_logger(__name__)
settings = get_settings()
router = APIRouter(prefix="/api/v1/monitor", tags=["实时监控"])

_MAX_PENDING_AUTH = 100
_MAX_SUBSCRIPTION_ADDRESSES = 100
_MAX_AUTH_MESSAGE_CHARS = 16_384
_MAX_WS_MESSAGE_CHARS = 65_536
_pending_auth_count = 0
_pending_auth_lock = asyncio.Lock()


def _evidence_response(receipt: EvidenceHealth | IssuanceReceipt) -> JSONResponse:
    return JSONResponse(
        receipt.model_dump(mode="json"),
        status_code=200 if receipt.status == "current" else 503,
        headers={"Cache-Control": "no-store"},
    )


@router.get(
    "/evidence-health",
    response_model=EvidenceHealth,
    responses={503: {"model": EvidenceHealth}},
    summary="核对已发布证据的完整性与时效",
)
async def get_evidence_health(
    chain: str = Query(),
    _current_user: str = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    if chain != "sepolia":
        return JSONResponse(
            {"error": "unsupported_chain"}, status_code=422, headers={"Cache-Control": "no-store"}
        )
    return _evidence_response(await evidence_health(db))


def _unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate field")
    return fields


@router.post(
    "/issuance-check",
    response_model=IssuanceReceipt,
    summary="签发前检查数据与策略，不签发许可",
    responses={503: {"model": IssuanceReceipt}},
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": IssuanceCheck.model_json_schema()}},
        }
    },
)
async def get_issuance_check(
    request: HTTPRequest,
    _current_user: str = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    try:
        raw = await request.body()
        if len(raw) > 2048:
            raise ValueError("Oversized request")
        check = IssuanceCheck.model_validate(
            json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields)
        )
    except (ValueError, RecursionError):
        # Do not echo arbitrary request fields into validation errors.
        return JSONResponse(
            {"error": "invalid_issuance_check"},
            status_code=422,
            headers={"Cache-Control": "no-store"},
        )
    return _evidence_response(await check_issuance(db, check))


def _get_allowed_ws_origins() -> set[str]:
    origins = set(settings.CORS_ORIGINS)
    if not settings.is_production:
        origins |= {"http://localhost:3000", "http://localhost:5173"}
    return origins


async def _release_pending_auth() -> None:
    global _pending_auth_count
    async with _pending_auth_lock:
        _pending_auth_count = max(0, _pending_auth_count - 1)


async def _validate_origin(websocket: WebSocketConnection) -> bool:
    origin = websocket.headers.get("origin", "")
    if not origin:
        logger.debug("websocket_no_origin_header")
        return True
    return origin in _get_allowed_ws_origins()


_ALLOWED_EVENT_TYPES = frozenset({"transaction", "risk_alert", "compliance_alert"})


def _parse_event_types(message: dict[str, object], default: list[str] | None = None) -> list[str]:
    data = message.get("data")
    nested = data.get("eventTypes") if isinstance(data, dict) else None
    raw = message.get("eventTypes", message.get("event_types", nested))
    if raw is None:
        if default is None:
            raise ValueError("eventTypes is required")
        return list(default)
    if not isinstance(raw, list) or len(raw) > len(_ALLOWED_EVENT_TYPES):
        raise ValueError("eventTypes contains unsupported events")
    if any(not isinstance(item, str) or item not in _ALLOWED_EVENT_TYPES for item in raw):
        raise ValueError("eventTypes contains unsupported events")
    return list(dict.fromkeys(raw))


@router.websocket("/stream")
async def monitor_stream(
    websocket: WebSocketConnection,
    addresses: str = Query(default="", description="监控的地址列表,逗号分隔"),
    min_risk_score: float = Query(default=0.0, ge=0, le=100, description="最小风险评分"),
    db: AsyncSession = Depends(get_db),
    manager: WebSocketManager = Depends(get_ws_manager),
) -> None:
    """连接后使用 ``{"type":"auth","api_key":"..."}`` 完成认证。"""
    if not await _validate_origin(websocket):
        await websocket.close(code=4003, reason="Origin not allowed")
        return

    address_list = [addr.strip().lower() for addr in addresses.split(",") if addr.strip()]
    if not address_list:
        await websocket.close(code=4000, reason="No addresses provided")
        return
    if len(address_list) > _MAX_SUBSCRIPTION_ADDRESSES:
        await websocket.close(code=4001, reason="Too many addresses")
        return
    for addr in address_list:
        try:
            validate_address(addr)
        except Exception:
            await websocket.close(code=4001, reason="Invalid address format")
            return

    global _pending_auth_count
    async with _pending_auth_lock:
        if _pending_auth_count >= _MAX_PENDING_AUTH:
            await websocket.close(code=4003, reason="Too many pending authentications")
            return
        _pending_auth_count += 1

    pending_auth = True
    try:
        await websocket.accept()
        try:
            auth_data = await asyncio.wait_for(websocket.receive_text(), timeout=10.0)
            if len(auth_data) > _MAX_AUTH_MESSAGE_CHARS:
                await websocket.close(code=4009, reason="Authentication message too large")
                return
            auth_msg = json.loads(auth_data)
            if not isinstance(auth_msg, dict):
                raise ValueError("Authentication message must be an object")
            if "tenant_id" in auth_msg or "principal" in auth_msg:
                raise ValueError("Tenant is determined by authentication")
            scope = MonitorScope.model_validate(auth_msg["scope"]) if "scope" in auth_msg else None
            api_key = auth_msg.get("api_key")
            if auth_msg.get("type") != "auth" or not isinstance(api_key, str) or not api_key:
                await websocket.close(code=4001, reason="Authentication required")
                return
            if len(api_key) > 512:
                await websocket.close(code=4001, reason="Invalid API key")
                return
        except TimeoutError:
            await websocket.close(code=4001, reason="Authentication timeout")
            return
        except (json.JSONDecodeError, ValueError):
            await websocket.close(code=4001, reason="Invalid auth message")
            return
        except WebSocketDisconnect:
            return

        from app.core.security import verify_api_key_record

        try:
            verified = await verify_api_key_record(api_key, db)
            if verified is not None:
                tenant_id = verified.id
                # Do not hold a database connection or quota update for a stream's lifetime.
                await db.commit()
        except Exception as exc:
            logger.warning("websocket_auth_unavailable", error_type=type(exc).__name__)
            await websocket.close(code=1011, reason="Authentication unavailable")
            return
        finally:
            # 字符串无法保证安全擦除；仅解除本地引用，且不记录密钥。
            del auth_msg, auth_data, api_key

        if verified is None:
            await asyncio.sleep(secrets.randbelow(400) / 1000 + 0.1)
            await websocket.close(code=4001, reason="Invalid API key")
            return

        del verified
        await _release_pending_auth()
        pending_auth = False
    finally:
        if pending_auth:
            await _release_pending_auth()

    client_id = f"ws_{secrets.token_urlsafe(16)}"
    subscription = MonitorSubscription(
        addresses=address_list, min_risk_score=min_risk_score, tenant_id=tenant_id, scope=scope
    )
    if not await manager.connect(websocket, client_id, subscription):
        return

    try:
        # [AUDIT FIX 2026-12-10 P2] 握手帧与初始快照帧由服务端生成、条数受
        # _MAX_SUBSCRIPTION_ADDRESSES 约束，不套用 30 条/分钟客户端限速。
        connected = await manager.send_message(
            client_id,
            MonitorStreamMessage(
                type="system",
                data={
                    "event": "connected",
                    "client_id": client_id,
                    "monitored_addresses": address_list,
                    "min_risk_score": min_risk_score,
                    **({"subscribed_scope": scope.model_dump()} if scope else {}),
                },
            ),
            bypass_rate_limit=True,
        )
        if not connected:
            return

        # The original address table has no tenant, asset, purpose or release version.
        # Only legacy subscribers can receive its unversioned Ethereum snapshot.
        addr_repo = get_container().get_address_repository(db) if scope is None else None
        for index, address in enumerate(address_list):
            if addr_repo is None:
                break
            try:
                addr_risk = await addr_repo.get_visible_by_address(address)
            except AddressRecordConflict:
                # System frames cannot carry an address. The index refers
                # to monitored_addresses in the preceding connected frame.
                snapshot = MonitorStreamMessage(
                    type="system",
                    data={"event": "error", "index": index, "reason": AddressRecordConflict.reason},
                )
            else:
                if not addr_risk:
                    continue
                snapshot = MonitorStreamMessage(
                    type="risk_alert",
                    data={
                        "event": "initial_risk",
                        "address": address,
                        "record_scope": addr_risk.record_scope,
                        "risk_score": addr_risk.risk_score,
                        "risk_level": addr_risk.risk_level,
                        "status": addr_risk.status,
                    },
                )
            delivered = await manager.send_message(
                client_id, snapshot, bypass_rate_limit=True
            )
            if not delivered:
                # send_message 返回 False 时连接已被 disconnect()（发送超时或异常）。
                # 原实现不检查返回值，继续对剩余地址做无用的数据库查询。
                logger.warning(
                    "websocket_initial_snapshot_aborted",
                    client_id=client_id,
                    remaining=len(address_list) - index - 1,
                )
                break

        if db.in_transaction():
            await db.rollback()
        while True:
            try:
                data = await asyncio.wait_for(
                    websocket.receive_text(), timeout=settings.MONITOR_WS_PING_INTERVAL
                )
                manager.mark_activity(client_id)
                if len(data) > _MAX_WS_MESSAGE_CHARS:
                    await manager.send_message(
                        client_id,
                        MonitorStreamMessage(
                            type="system",
                            data={"event": "error", "message": "Message too large"},
                        ),
                    )
                    continue
                try:
                    message = json.loads(data)
                    if not isinstance(message, dict):
                        raise ValueError("Message must be an object")
                    if any(name in message for name in ("tenant_id", "principal", "scope")):
                        raise ValueError("Scope changes require a new authenticated subscription")
                    msg_type = message.get("type")

                    if msg_type == "ping":
                        await manager.send_message(
                            client_id,
                            MonitorStreamMessage(
                                type="system",
                                data={
                                    "event": "pong",
                                    "timestamp": datetime.now(UTC).isoformat(),
                                },
                            ),
                        )
                    elif msg_type == "update_subscription":
                        current = manager.connection_configs.get(client_id)
                        if current is None:
                            return
                        new_addresses = message.get("addresses", current.addresses)
                        new_min_score = message.get("min_risk_score", current.min_risk_score)
                        new_event_types = _parse_event_types(message, current.event_types)
                        if (
                            not isinstance(new_addresses, list)
                            or len(new_addresses) > _MAX_SUBSCRIPTION_ADDRESSES
                        ):
                            await manager.send_message(
                                client_id,
                                MonitorStreamMessage(
                                    type="system",
                                    data={
                                        "event": "error",
                                        "message": "addresses must be a list of at most 100 items",
                                    },
                                ),
                            )
                            continue
                        try:
                            new_addresses = [validate_address(item) for item in new_addresses]
                        except Exception:
                            await manager.send_message(
                                client_id,
                                MonitorStreamMessage(
                                    type="system",
                                    data={
                                        "event": "error",
                                        "message": "Invalid address format in subscription",
                                    },
                                ),
                            )
                            continue
                        if (
                            isinstance(new_min_score, bool)
                            or not isinstance(new_min_score, (int, float))
                            or not math.isfinite(new_min_score)
                            or not 0 <= new_min_score <= 100
                        ):
                            await manager.send_message(
                                client_id,
                                MonitorStreamMessage(
                                    type="system",
                                    data={
                                        "event": "error",
                                        "message": "min_risk_score must be a finite number in [0, 100]",
                                    },
                                ),
                            )
                            continue

                        # [AUDIT FIX 2026-12-10 P2] 同一连接换订阅，不是真正断开：
                        # 保留 30 条/分钟窗口，否则客户端可用 update_subscription
                        # 无限重置限速。
                        manager.disconnect(client_id, keep_rate_limit=True)
                        new_subscription = MonitorSubscription(
                            addresses=new_addresses,
                            min_risk_score=new_min_score,
                            event_types=new_event_types,
                            scope=current.scope,
                            tenant_id=current.tenant_id,
                        )
                        if not await manager.connect(websocket, client_id, new_subscription):
                            return
                        await manager.send_message(
                            client_id,
                            MonitorStreamMessage(
                                type="system",
                                data={
                                    "event": "subscription_updated",
                                    "addresses": new_addresses,
                                    "event_types": new_event_types,
                                },
                            ),
                        )
                    elif msg_type in {"subscribe", "unsubscribe"}:
                        current = manager.connection_configs.get(client_id)
                        if current is None:
                            return
                        requested = _parse_event_types(message)
                        if msg_type == "subscribe":
                            current.event_types = requested
                        else:
                            current.event_types = [
                                item for item in current.event_types if item not in requested
                            ]
                        await manager.send_message(
                            client_id,
                            MonitorStreamMessage(
                                type="system",
                                data={
                                    "event": "subscription_updated",
                                    "event_types": current.event_types,
                                },
                            ),
                        )
                    elif msg_type == "get_stats":
                        await manager.send_message(
                            client_id,
                            MonitorStreamMessage(
                                type="system",
                                data={
                                    "event": "stats",
                                    "stats": manager.get_stats(principal=f"apikey:{tenant_id}"),
                                },
                            ),
                        )
                except (json.JSONDecodeError, ValueError):
                    await manager.send_message(
                        client_id,
                        MonitorStreamMessage(
                            type="system",
                            data={"event": "error", "message": "Invalid JSON message"},
                        ),
                    )
            except TimeoutError:
                if not await manager.send_heartbeat(client_id):
                    break
    except WebSocketDisconnect:
        logger.info("websocket_client_disconnected", client_id=client_id)
    except Exception as exc:
        logger.error("websocket_error", client_id=client_id, error_type=type(exc).__name__)
    finally:
        manager.disconnect(client_id)


@router.get(
    "/stats",
    response_model=None,
    summary="获取监控统计",
    description="获取当前 WebSocket 连接的统计信息",
    responses={401: {"description": "未授权"}, 429: {"description": "请求过于频繁"}},
)
async def get_monitor_stats(
    manager: WebSocketManager = Depends(get_ws_manager),
    _current_user: str = Depends(get_current_user),
    _token: str | None = Depends(oauth2_scheme),
) -> dict[str, object]:
    # A JWT subject string cannot stand in for an authenticated API key record.
    return manager.get_stats(principal="" if _token else _current_user)
