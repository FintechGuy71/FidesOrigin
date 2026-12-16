"""FastAPI inspects concrete classes when it registers request dependencies."""

from typing import TYPE_CHECKING

from fastapi import Request, WebSocket

if TYPE_CHECKING:
    from starlette.datastructures import State

    HTTPRequest = Request[State]
    WebSocketConnection = WebSocket[State]
else:
    HTTPRequest = Request
    WebSocketConnection = WebSocket
