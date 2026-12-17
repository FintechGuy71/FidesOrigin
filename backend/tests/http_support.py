"""ASGI requests and in-memory WebSocket frames for tests."""

from collections.abc import Awaitable, Callable, Sequence
from ipaddress import IPv6Address
from uuid import uuid4

from fastapi import Request, WebSocket, WebSocketDisconnect
from httpx import ASGITransport
from starlette.datastructures import Headers, State
from starlette.types import ASGIApp, Message, Receive, Scope
from starlette.websockets import WebSocketState


def transport_for(app: ASGIApp) -> ASGITransport:
    """Adapt Starlette's mutable mappings to HTTPX 0.27's dict-only send callback."""
    async def handle(
        scope: Scope,
        receive: Receive,
        send: Callable[[dict[str, object]], Awaitable[None]],
    ) -> None:
        async def forward(message: Message) -> None:
            await send(dict(message))

        await app(scope, receive, forward)

    # Each function-scoped ASGI client owns a stable test IP. Fast CI runs must
    # not spend another test's 60-second budget, locally or through Redis.
    host = str(IPv6Address("2001:db8::") + (uuid4().int >> 32))
    return ASGITransport(app=handle, raise_app_exceptions=False, client=(host, 123))


def make_request(
    headers: dict[str, str] | None = None,
    *,
    path: str = "/",
    host: str = "127.0.0.1",
) -> Request[State]:
    return Request({
        "type": "http",
        "method": "GET",
        "path": path,
        "client": (host, 443),
        "headers": Headers(headers or {}).raw,
    })


class FakeWebSocket(WebSocket[State]):
    """Exercise Starlette's frame handling without a live server."""

    def __init__(
        self,
        incoming: Sequence[str | BaseException] | None = None,
        accept_error: Exception | None = None,
        *,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.incoming = list(incoming or [])
        self.sent: list[dict[str, object]] = []
        self.closed: tuple[int, str | None] | None = None

        async def receive() -> Message:
            if self.client_state == WebSocketState.CONNECTING:
                return {"type": "websocket.connect"}
            if not self.incoming:
                raise WebSocketDisconnect()
            frame = self.incoming.pop(0)
            if isinstance(frame, BaseException):
                raise frame
            return {"type": "websocket.receive", "text": frame}

        async def send(message: Message) -> None:
            if message["type"] == "websocket.accept" and accept_error:
                raise accept_error
            if message["type"] == "websocket.close":
                self.closed = message["code"], message["reason"]

        super().__init__({"type": "websocket", "headers": Headers(headers or {}).raw}, receive, send)

    async def send_json(self, data: object, mode: str = "text") -> None:
        assert mode == "text" and isinstance(data, dict)
        self.sent.append(data)
