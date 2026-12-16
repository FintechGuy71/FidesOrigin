"""
FidesOrigin 主入口（重构版）
使用 lifespan 管理应用生命周期
"""

import asyncio
import json
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime

from fastapi import Depends, FastAPI, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from starlette.datastructures import State
from starlette.middleware.base import RequestResponseEndpoint
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import __version__
from app.config import get_settings
from app.core.di import get_container, init_container, shutdown_container
from app.core.exceptions import FidesException, error_envelope
from app.core.logging import get_logger, setup_logging
from app.core.middleware import (
    csrf_protection_middleware,
    rate_limit_middleware,
    request_signature_middleware,
    request_tracing_middleware,
    security_headers_middleware,
)
from app.core.security import get_current_user
from app.database import init_db

# 配置日志
setup_logging()
logger = get_logger(__name__)
settings = get_settings()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """初始化服务，并在启动失败、请求异常和正常退出时统一回收资源。"""
    logger.info("application_starting", version=__version__, env=settings.APP_ENV)
    cleanup_task = None
    is_testing = os.environ.get("TESTING", "").lower() == "true"

    try:
        # [AUDIT FIX 2026-12-08 P3] 安全校验前置：原实现把 validate_security()
        # 放在 init_db()/init_container() 之后 —— 配置不合法的生产实例会先建表
        # （schema 变更落库）、先连 Redis，然后才被拒绝退出。
        settings.validate_security()
        if not is_testing:
            await init_db()
            logger.info("database_initialized")
        await init_container()
        logger.info("di_container_initialized")

        async def _websocket_cleanup_loop() -> None:
            while True:
                try:
                    await asyncio.sleep(60)
                    manager = get_container().ws_manager
                    cleaned = await manager.cleanup_stale_connections(max_age_seconds=300)
                    if cleaned > 0:
                        logger.info("websocket_auto_cleanup", cleaned=cleaned)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    logger.warning("websocket_cleanup_error", error=str(exc))

        cleanup_task = asyncio.create_task(_websocket_cleanup_loop())
        logger.info("application_started")
    except Exception as exc:
        logger.error("application_startup_failed", error=str(exc))
        if cleanup_task is not None:
            cleanup_task.cancel()
            with suppress(asyncio.CancelledError):
                await cleanup_task
        try:
            await shutdown_container()
        except Exception as shutdown_error:
            logger.error("application_startup_cleanup_failed", error=str(shutdown_error))
        raise

    try:
        yield
    finally:
        logger.info("application_shutting_down")
        try:
            if cleanup_task is not None:
                cleanup_task.cancel()
                with suppress(asyncio.CancelledError):
                    await cleanup_task
        finally:
            try:
                await shutdown_container()
                logger.info("di_container_shutdown")
            except Exception as exc:
                logger.error("application_shutdown_error", error=str(exc))
            logger.info("application_shutdown_complete")


# 创建 FastAPI 应用
app = FastAPI(
    title=settings.APP_NAME,
    version=__version__,
    description="FidesOrigin - 区块链地址风险检测与合规协议",
    docs_url="/docs" if settings.APP_ENV == "development" else None,
    redoc_url="/redoc" if settings.APP_ENV == "development" else None,
    openapi_url="/openapi.json" if settings.APP_ENV == "development" else None,
    lifespan=lifespan,
)

# ==================== 安全中间件（按优先级排序） ====================

# 1. 受信任主机中间件（生产环境）
if settings.is_production:
    # [Deploy Fix] 支持通过 ALLOWED_HOSTS 环境变量追加可信主机（逗号分隔），
    # 用于 Render/Railway 等平台分配的默认域名（如 xxx.onrender.com）。
    _default_hosts = ["fidesorigin.com", "www.fidesorigin.com", "api.fidesorigin.com"]
    _extra_hosts = [h.strip() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()]
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=_default_hosts + _extra_hosts)

# 2. CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=settings.CORS_ALLOW_CREDENTIALS,
    allow_methods=settings.CORS_ALLOW_METHODS,
    allow_headers=settings.CORS_ALLOW_HEADERS,
    max_age=600,
)


# 3. 安全响应头 / 4. 请求追踪
# [AUDIT 2026-12-10 findings/07 P2-8] 这两个中间件原先在此处注册。Starlette 的
# add_middleware 是「后添加者在外层」，因此它们落在 rate_limit / csrf_protection /
# request_signature 的内层 —— 那三层返回的 429 / 401 / 403 不经过它们，缺少
# X-Content-Type-Options 等安全响应头，且 request.state.trace_id 未设置
# （general_exception_handler 只能拿到 "unknown"，排障无法关联）。
# 现改为在本文件末尾（sql_query_timeout 之后）注册，使其成为最外层。
# 实测顺序见 .verify/scratch/probe-f49-mw-order.py。


# 5. 速率限制
@app.middleware("http")
async def rate_limit(request: Request[State], call_next: RequestResponseEndpoint) -> Response:
    return await rate_limit_middleware(request, call_next)


# 6. CSRF 保护
@app.middleware("http")
async def csrf_protection(request: Request[State], call_next: RequestResponseEndpoint) -> Response:
    return await csrf_protection_middleware(request, call_next)


# 7. 请求签名验证（敏感端点）
@app.middleware("http")
async def request_signature(request: Request[State], call_next: RequestResponseEndpoint) -> Response:
    return await request_signature_middleware(request, call_next)


# ==================== 全局异常处理 ====================


@app.exception_handler(FidesException)
async def fides_exception_handler(request: Request[State], exc: FidesException) -> JSONResponse:
    """统一异常处理"""
    logger.warning(
        "api_exception",
        path=request.url.path,
        error_code=exc.error_code,
        message=exc.message,
        trace_id=getattr(request.state, "trace_id", "unknown"),
    )

    # [H-3 Fix] 生产环境不暴露异常详情，防止敏感信息泄露
    # [AUDIT FIX 2026-12-08 P2] 原实现只剥离 details，exc.message 仍原样回显
    # （NotFoundException 会带上请求的标识符，Blockscout/Validation/Database
    # 异常会带上上游文本）→ 未认证客户端可读到内部信息。生产环境改用通用文案，
    # 只保留 error code 与 trace_id。
    is_production = settings.is_production
    details = exc.details if not is_production else {}
    message = exc.message if not is_production else "Request failed"

    return JSONResponse(
        status_code=exc.status_code,
        content=error_envelope(
            {
                "code": exc.error_code,
                "message": message,
                "details": details,
                "trace_id": getattr(request.state, "trace_id", "unknown"),
            }
        ),
    )


@app.exception_handler(Exception)
async def general_exception_handler(request: Request[State], exc: Exception) -> JSONResponse:
    """通用异常处理 - [Audit Fix #7] 生产环境不暴露内部错误详情"""
    import traceback

    # 生成追踪 ID
    trace_id = getattr(request.state, "trace_id", "unknown")

    # 记录完整错误（仅服务端）
    # [Audit Fix #7] 堆栈信息只记录到安全审计日志，不返回给客户端
    logger.error(
        "unhandled_exception",
        path=request.url.path,
        error_type=type(exc).__name__,
        trace_id=trace_id,
        traceback=traceback.format_exc(),  # Always log full traceback server-side
    )

    # [Audit Fix #7][2026-12-11 findings/49 P2-7] 默认隐藏；仅 DEBUG=true 回显（原按 not is_production，而 APP_ENV 默认 development）
    if not settings.DEBUG:
        return JSONResponse(
            status_code=500,
            content=error_envelope(
                {
                    "code": "INTERNAL_ERROR",
                    "message": "An internal error occurred",
                    "trace_id": trace_id,
                }
            ),
        )

    # 显式开启 DEBUG 时：返回详细错误信息
    return JSONResponse(
        status_code=500,
        content=error_envelope(
            {"code": "INTERNAL_ERROR", "message": str(exc), "trace_id": trace_id}
        ),
    )


# ==================== 路由注册（API 版本控制） ====================

# 导入 Controller
from app.controllers import (  # noqa: E402 - 应用实例先于路由注册创建
    addresses,
    auth,
    contact,
    dashboard,
    monitor,
    public,
    rules,
    transactions,
)

# API v1 路由（controller 中已定义完整前缀 /api/v1/*）
app.include_router(auth.router)
app.include_router(addresses.router)
app.include_router(transactions.router)
app.include_router(rules.router)
app.include_router(monitor.router)
app.include_router(contact.router)
app.include_router(dashboard.router)
app.include_router(public.router)


# 版本信息端点
@app.get("/api/version", response_model=None, tags=["版本信息"])
async def api_version(
    # [LOW Fix #24] 生产环境对信息端点添加认证
    _: str = Depends(get_current_user) if settings.is_production else Query(default=None),
) -> dict[str, object]:
    """获取 API 版本信息"""
    return {
        "version": "v1",
        "app_version": __version__,
        "deprecated": False,
        "endpoints": {"v1": "/api/v1"},
    }


# ==================== 请求大小限制（在 body 读取前） ====================
# [H-6 Fix] 使用纯 ASGI 中间件，不在 request 对象上 monkey-patch 私有属性 _receive


class _RequestBodyTooLargeError(Exception):
    """请求体超过 MAX_BODY_SIZE_BYTES。

    [AUDIT FIX 2026-12-08 P3] 专用异常类型：原实现靠 "too large" 子串匹配
    来判断异常是不是自己的体积错误，任何含该子串的其它 RuntimeError 都会被
    误报成 413。
    """


class ContentSizeLimitMiddleware:
    """
    请求大小限制中间件 — 纯 ASGI 实现

    在 scope 层面包装 receive() 可调用对象，实时检查流式 body 大小。
    避免 monkey-patching Request._receive 私有属性。
    """

    def __init__(self, app: ASGIApp, max_body_size: int = 10 * 1024 * 1024) -> None:
        self.app = app
        self.max_body_size = max_body_size

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # 先检查 Content-Length 头
        content_length = None
        for name, value in scope.get("headers", []):
            if name.lower() == b"content-length":
                with suppress(ValueError, UnicodeDecodeError):
                    content_length = int(value.decode())
                break

        if content_length is not None and content_length > self.max_body_size:
            logger.warning(
                "request_too_large",
                path=scope.get("path", ""),
                size=content_length,
                max_size=self.max_body_size,
            )
            await send(
                {
                    "type": "http.response.start",
                    "status": 413,
                    "headers": [(b"content-type", b"application/json")],
                }
            )
            body = json.dumps(
                error_envelope(
                    {
                        "code": "REQUEST_TOO_LARGE",
                        "message": f"Request body too large. Max size: {self.max_body_size} bytes",
                    }
                )
            ).encode()
            await send({"type": "http.response.body", "body": body})
            return

        # 包装 receive 以实时检查流式大小
        total_size = 0
        response_started = False

        async def _tracking_send(message: Message) -> None:
            nonlocal response_started
            if message.get("type") == "http.response.start":
                response_started = True
            await send(message)

        async def _sized_receive() -> Message:
            nonlocal total_size
            message = await receive()
            if message.get("type") == "http.request":
                chunk = message.get("body", b"")
                total_size += len(chunk)
                if total_size > self.max_body_size:
                    logger.warning(
                        "request_too_large_streaming",
                        path=scope.get("path", ""),
                        size=total_size,
                        max_size=self.max_body_size,
                    )
                    raise _RequestBodyTooLargeError()
            return message

        # [AUDIT FIX 2026-09-18 R3-M19] 原 _sized_receive 抛 RuntimeError 无任何
        # 映射 → chunked 超限客户端收到 500。捕获后按 413 响应。
        # [AUDIT FIX 2026-12-08 P3] 改用专用异常类型（不再靠 "too large" 子串匹配），
        # 并跟踪下游是否已发出 http.response.start —— 响应已开始后再发 413 会产生
        # 第二个 http.response.start（连接直接损坏成 500/断连）。
        try:
            await self.app(scope, _sized_receive, _tracking_send)
        except _RequestBodyTooLargeError:
            if response_started:
                return
            await send(
                {
                    "type": "http.response.start",
                    "status": 413,
                    "headers": [(b"content-type", b"application/json")],
                }
            )
            await send(
                {
                    "type": "http.response.body",
                    "body": json.dumps(
                        error_envelope(
                            {
                                "code": "REQUEST_TOO_LARGE",
                                "message": "Request body too large",
                            }
                        )
                    ).encode(),
                }
            )


app.add_middleware(ContentSizeLimitMiddleware, max_body_size=settings.MAX_BODY_SIZE_BYTES)


# ==================== SQL 查询超时 ====================


@app.middleware("http")
async def sql_query_timeout(request: Request[State], call_next: RequestResponseEndpoint) -> Response:
    """整请求超时中间件（历史名 sql_query_timeout，实际不只覆盖 SQL）。

    [AUDIT 2026-12-10 findings/06 P2] 名称、docstring 与配置项
    QUERY_TIMEOUT_SECONDS 都写「SQL 查询」，但实现是
    asyncio.wait_for(call_next(request), timeout=...)，覆盖整个下游请求
    （路由 + 仓储 + 出站 Blockscout 调用），不是只覆盖 SQL。运维若据此把
    QUERY_TIMEOUT_SECONDS 调小，会连带截断非 DB 的工作。

    只更正文档、不改行为：整请求超时是更外层的安全网；若真要只约束 SQL，
    应在仓储/会话层设 statement_timeout，而不是缩小这里的范围（那会让请求
    失去整体上限）。

    另：审查单元 06 断言「超时后返回 504 会产生第二个 http.response.start」
    —— 已核实不成立。Starlette 1.10.0 的 BaseHTTPMiddleware.call_next
    （starlette/middleware/base.py:112-198）把下游的 http.response.start
    缓冲在 memory object stream，真实 send 只在 base.py:204（dispatch_func
    返回之后）调用；wait_for 取消 call_next 时缓冲内容被丢弃，不会外发。
    """
    import asyncio

    # [HIGH-3 Fix] Extract magic numbers to settings
    query_timeout = settings.QUERY_TIMEOUT_SECONDS

    try:
        response = await asyncio.wait_for(call_next(request), timeout=query_timeout)
        return response
    except TimeoutError:
        logger.error(
            "request_timeout", path=request.url.path, method=request.method, timeout=query_timeout
        )
        return JSONResponse(
            status_code=504,
            content=error_envelope(
                {
                    "code": "REQUEST_TIMEOUT",
                    "message": f"Request timed out after {query_timeout} seconds",
                }
            ),
        )


# ==================== 最外层中间件 ====================
# [AUDIT 2026-12-10 findings/07 P2-8] 必须最后注册 —— Starlette 的 add_middleware 是
# prepend（后添加者在外层）。注册在 sql_query_timeout / ContentSizeLimitMiddleware 之后，
# 才能让 429 / 401 / 403 / 413 / 504 等所有响应都带上安全响应头与 trace_id。
# 两者都是纯响应装饰器（security.py:1096-1210），外移不改变任何正常路径的行为。

# 安全响应头
@app.middleware("http")
async def security_headers(request: Request[State], call_next: RequestResponseEndpoint) -> Response:
    return await security_headers_middleware(request, call_next)


# 请求追踪
@app.middleware("http")
async def request_tracing(request: Request[State], call_next: RequestResponseEndpoint) -> Response:
    return await request_tracing_middleware(request, call_next)


# ==================== 根路由 ====================
@app.get("/", response_model=None)
async def root(
    # [LOW Fix #24] 生产环境对根端点添加认证
    _: str = Depends(get_current_user) if settings.is_production else Query(default=None),
) -> dict[str, object]:
    """根端点 - API 信息"""
    return {
        "name": "FidesOrigin",
        "version": __version__,
        "description": "区块链地址风险检测与合规协议",
        "endpoints": {"health": "/health", "ready": "/ready", "docs": "/docs", "api_v1": "/api/v1"},
    }


# ==================== 健康检查 ====================


@app.get("/health", response_model=None, tags=["健康检查"])
async def health_check() -> dict[str, str]:
    """健康检查端点"""
    return {"status": "healthy", "version": __version__, "timestamp": datetime.now(UTC).isoformat()}


@app.get("/ready", response_model=None, tags=["健康检查"])
async def readiness_check() -> dict[str, str] | JSONResponse:
    """就绪检查端点"""
    try:
        container = get_container()
        # CacheService.get() deliberately returns a soft miss when Redis is not
        # configured; readiness must verify a real round trip instead.
        if not container.cache.is_connected:
            raise ConnectionError("Redis is not connected")
        await container.cache.redis.ping()
        return {"status": "ready"}
    except Exception as e:
        logger.warning("readiness_check_failed", error_type=type(e).__name__)
        return JSONResponse(status_code=503, content={"status": "not_ready"})


# ==================== 启动入口 ====================

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        reload=settings.APP_ENV == "development",
        log_level="info",
    )
