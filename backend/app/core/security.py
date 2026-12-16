"""
FidesOrigin 安全中间件
认证、授权、速率限制、请求追踪、CSRF保护、会话管理
"""
import hashlib
import hmac
import secrets
import time
import uuid
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, TypedDict

import jwt
from fastapi import Depends, Request, Response, Security
from fastapi.security import APIKeyHeader, HTTPBearer, OAuth2PasswordBearer
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import State
from starlette.middleware.base import RequestResponseEndpoint

from app.config import get_settings
from app.core.di import get_db
from app.core.exceptions import AuthenticationException, error_envelope
from app.core.logging import get_logger
from app.models import APIKey

if TYPE_CHECKING:
    from redis.asyncio import Redis

    from app.services.cache_service import CacheService

logger = get_logger(__name__)
# [CRITICAL Fix #1] 不缓存 settings 单例在模块级别，每次通过 get_settings() 获取（已缓存）
# settings = get_settings()  # REMOVED - 防止导入时即初始化且被篡改

# 安全 Header
api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)
http_bearer = HTTPBearer(auto_error=False)
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)

# ==================== JWT 认证 ====================

JWT_ALGORITHM = "HS256"
JWT_EXPIRE_MINUTES = 30  # [K3 Fix] Shortened from 480 to 30 minutes
JWT_REFRESH_EXPIRE_MINUTES = 10080  # 7 days


class TokenData(BaseModel):
    """JWT Token 中携带的用户数据"""
    username: str
    # [AUDIT FIX 2026-12-08 P2] 不再默认 admin：任何未来签发的、没带 role
    # 声明的 token 都不应自动获得管理员权限（默认提权 = 默认放行）。
    role: str


class Token(BaseModel):
    """登录响应模型"""
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int = JWT_EXPIRE_MINUTES * 60


# [MEDIUM-1 FIX] Refresh Token 旋转配置
REFRESH_TOKEN_FAMILY_PREFIX = "fidesorigin:refresh_family:"
REFRESH_TOKEN_JTI_PREFIX = "fidesorigin:refresh_jti:"


def _hash_jti(jti: str, secret: str) -> str:
    """
    [CRITICAL Fix #2] 使用 HMAC-SHA256 哈希 JTI，避免在 Redis 中存储明文 JTI。
    Redis key 本身变为哈希值，防止 JTI 泄露。
    """
    return hmac.new(secret.encode(), jti.encode(), hashlib.sha256).hexdigest()


def _get_redis_refresh_client() -> "CacheService | None":
    """获取 Redis 连接用于 refresh token 管理"""
    try:
        from app.core.di import get_container
        cache = get_container().cache
        return cache
    except Exception:
        return None


class IssuedRefreshToken(TypedDict):
    token: str
    family_id: str
    jti: str
    username: str


def _build_refresh_token(username: str, family_id: str | None = None) -> IssuedRefreshToken:
    """Build a signed token without persisting its one-time-use state."""
    secret = get_settings().SECRET_KEY
    if not secret:
        raise RuntimeError("SECRET_KEY is not configured")
    jti = str(uuid.uuid4())
    family = family_id or str(uuid.uuid4())
    payload = {
        "sub": username,
        "type": "refresh",
        "iat": int(time.time()),
        "exp": int(time.time()) + JWT_REFRESH_EXPIRE_MINUTES * 60,
        "jti": jti,
        "family": family,
    }
    return {
        "token": jwt.encode(payload, secret, algorithm=JWT_ALGORITHM),
        "family_id": family,
        "jti": jti,
        "username": username,
    }


def _require_refresh_store() -> "Redis":
    """Refresh rotation is fail-closed when its authoritative store is unavailable."""
    cache = _get_redis_refresh_client()
    if not cache or not getattr(cache, "is_connected", False):
        logger.error("refresh_token_store_unavailable_fail_closed")
        raise AuthenticationException("Refresh token store unavailable")
    try:
        return cache.redis
    except Exception as exc:
        logger.error("refresh_token_store_unavailable_fail_closed")
        raise AuthenticationException("Refresh token store unavailable") from exc


async def create_refresh_token(username: str, family_id: str | None = None) -> IssuedRefreshToken:
    """Issue and persist a refresh token; no token is returned on storage failure."""
    issued = _build_refresh_token(username, family_id)
    redis = _require_refresh_store()
    secret = get_settings().SECRET_KEY
    ttl = JWT_REFRESH_EXPIRE_MINUTES * 60
    jti_hash = _hash_jti(issued["jti"], secret)
    family_key = f"{REFRESH_TOKEN_FAMILY_PREFIX}{issued['family_id']}"
    try:
        pipe = redis.pipeline()
        pipe.set(f"{REFRESH_TOKEN_JTI_PREFIX}{jti_hash}", issued["family_id"], ex=ttl)
        pipe.sadd(family_key, jti_hash)
        pipe.expire(family_key, ttl)
        result = await pipe.execute()
        if not result or not result[0]:
            raise RuntimeError("refresh JTI was not persisted")
    except Exception as exc:
        logger.error("refresh_token_store_write_failed", error_type=type(exc).__name__)
        raise AuthenticationException("Refresh token store unavailable") from exc
    return issued


def _decode_refresh_token(token: str) -> dict[str, Any]:
    try:
        payload = jwt.decode(token, get_settings().SECRET_KEY, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError as exc:
        raise AuthenticationException("Refresh token expired") from exc
    except jwt.InvalidTokenError as exc:
        raise AuthenticationException("Invalid refresh token") from exc
    if payload.get("type") != "refresh":
        raise AuthenticationException("Invalid token type: expected refresh token")
    if not payload.get("sub") or not payload.get("jti") or not payload.get("family"):
        raise AuthenticationException("Invalid refresh token format")
    return payload


async def _revoke_refresh_family(family: str) -> None:
    redis = _require_refresh_store()
    family_key = f"{REFRESH_TOKEN_FAMILY_PREFIX}{family}"
    # Enumerating and deleting in separate commands can race a rotation: the new
    # JTI may be added after enumeration but after the family set was deleted.
    # A single Redis script makes family revocation a serializable operation.
    script = """
    local members = redis.call('SMEMBERS', KEYS[1])
    for _, member in ipairs(members) do
        redis.call('DEL', ARGV[1] .. member)
    end
    redis.call('DEL', KEYS[1])
    return #members
    """
    try:
        await redis.eval(script, 1, family_key, REFRESH_TOKEN_JTI_PREFIX)
    except Exception as exc:
        logger.error("refresh_token_revocation_store_failed", error_type=type(exc).__name__)
        raise AuthenticationException("Refresh token store unavailable") from exc


async def revoke_refresh_token(token: str) -> None:
    """Revoke every token in the family identified by a valid refresh token."""
    payload = _decode_refresh_token(token)
    await _revoke_refresh_family(payload["family"])


async def rotate_refresh_token(old_token: str) -> IssuedRefreshToken:
    """Atomically consume the old JTI and issue its replacement."""
    payload = _decode_refresh_token(old_token)
    redis = _require_refresh_store()
    secret = get_settings().SECRET_KEY
    family = payload["family"]
    issued = _build_refresh_token(payload["sub"], family)
    old_hash = _hash_jti(payload["jti"], secret)
    new_hash = _hash_jti(issued["jti"], secret)
    family_key = f"{REFRESH_TOKEN_FAMILY_PREFIX}{family}"
    script = """
    local family = redis.call('GET', KEYS[1])
    if not family then return {0, 'REUSE'} end
    if family ~= ARGV[1] then return {0, 'MISMATCH'} end
    redis.call('DEL', KEYS[1])
    redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[2])
    redis.call('SADD', KEYS[3], ARGV[3])
    redis.call('EXPIRE', KEYS[3], ARGV[2])
    return {1, family}
    """
    try:
        result = await redis.eval(
            script,
            3,
            f"{REFRESH_TOKEN_JTI_PREFIX}{old_hash}",
            f"{REFRESH_TOKEN_JTI_PREFIX}{new_hash}",
            family_key,
            family,
            JWT_REFRESH_EXPIRE_MINUTES * 60,
            new_hash,
        )
    except Exception as exc:
        logger.error("refresh_token_rotation_store_failed", error_type=type(exc).__name__)
        raise AuthenticationException("Refresh token store unavailable") from exc
    if not result or result[0] != 1:
        await _revoke_refresh_family(family)
        reason = result[1] if result and len(result) > 1 else "REUSE"
        if reason == "MISMATCH":
            raise AuthenticationException("Refresh token family mismatch")
        raise AuthenticationException("Refresh token reuse detected. Token family revoked.")
    return issued


# 向后兼容：create_refresh_token 返回字符串


def create_access_token(username: str, role: str = "admin") -> str:
    """生成 JWT access token"""
    # [CRITICAL Fix #2] 移除硬编码 fallback secret，secret 为空时直接报错
    _settings = get_settings()
    secret = _settings.SECRET_KEY
    if not secret:
        raise RuntimeError(
            "SECRET_KEY is not configured. Set it via environment variable or .env file. "
            "JWT token generation is disabled until a proper secret is provided."
        )
    payload = {
        "sub": username,
        "role": role,
        "type": "access",
        "iat": int(time.time()),
        "exp": int(time.time()) + JWT_EXPIRE_MINUTES * 60,
    }
    return jwt.encode(payload, secret, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> TokenData:
    """解码并验证 JWT token"""
    # [CRITICAL Fix #2] 移除硬编码 fallback secret
    _settings = get_settings()
    secret = _settings.SECRET_KEY
    if not secret:
        raise AuthenticationException("SECRET_KEY is not configured")
    try:
        payload = jwt.decode(token, secret, algorithms=[JWT_ALGORITHM])
        username = payload.get("sub")
        role = payload.get("role")
        if payload.get("type") != "access":
            raise AuthenticationException("Invalid token type: expected access token")
        if not isinstance(username, str) or not username or not isinstance(role, str) or not role:
            raise AuthenticationException("Invalid token: missing subject or role")
        return TokenData(username=username, role=role)
    except jwt.ExpiredSignatureError as exc:
        raise AuthenticationException("Token expired") from exc
    except jwt.InvalidTokenError as exc:
        raise AuthenticationException("Invalid token") from exc


async def get_current_user(
    token: str | None = Depends(oauth2_scheme),
    api_key: str | None = Security(api_key_header),
    db: AsyncSession = Depends(get_db),
) -> str:
    """
    获取当前认证用户（JWT 或 API Key 双模式）

    优先使用 JWT Bearer token，其次使用 X-API-Key。
    返回用户名（JWT）或稳定非机密标识（API Key → "apikey:<id>"）。

    [AUDIT FIX 2026-12-08 P1] 原实现把**原始 API Key** 当身份返回。该值随后
    被写进 RiskRule.created_by/updated_by、由 API 回显、并写进日志 ——
    等于把凭据落库、泄露给任何已认证调用方、且让密钥无法安全轮换。
    """
    # 模式 1: JWT Bearer Token
    if token:
        token_data = decode_access_token(token)
        return token_data.username

    # 模式 2: API Key
    if api_key:
        record = await verify_api_key_record(api_key, db)
        if record is None:
            raise AuthenticationException("Invalid or expired API key")
        # 稳定、非机密的调用方标识（记录本身不含原始密钥）
        return f"apikey:{record.id}"

    raise AuthenticationException("Authentication required: provide JWT token or API key")


async def get_current_admin_user(
    token: str | None = Depends(oauth2_scheme),
) -> str:
    """Require a JWT with an explicit admin role for operator-only endpoints."""
    if not token:
        raise AuthenticationException("Admin bearer token required")
    token_data = decode_access_token(token)
    if token_data.role != "admin":
        raise AuthenticationException("Admin role required")
    return token_data.username

# ==================== CSRF 保护 ====================

CSRF_TOKEN_COOKIE = "csrf_token"
CSRF_TOKEN_HEADER = "X-CSRF-Token"


def generate_csrf_token() -> str:
    """生成 CSRF Token（带旋转机制）"""
    return secrets.token_urlsafe(32)


async def rotate_csrf_token(request: Request[State], response: Response) -> str:
    """
    旋转 CSRF Token

    [HIGH Fix #2] 仅在需要时旋转 Token（如登录后、会话创建时），
    不在每个状态改变请求后旋转，避免竞态条件。
    """
    new_token = generate_csrf_token()
    _settings = get_settings()
    response.set_cookie(
        CSRF_TOKEN_COOKIE,
        new_token,
        httponly=False,  # 需要 JS 读取
        # [AUDIT FIX 2026-12-08 P2] 生产环境必须 Secure；纯 HTTP 的开发/预发
        # 环境若也强制 Secure，浏览器根本不保存该 Cookie，cookie 模式写请求
        # 恒 401（见审查单元 06 的 CSRF P2）。
        secure=_settings.is_production or request.url.scheme == "https",
        samesite="strict",
        max_age=86400  # 24小时
    )
    return new_token


async def csrf_protection_middleware(
    request: Request[State],
    call_next: RequestResponseEndpoint
) -> Response:
    """
    CSRF 保护中间件（双重 Cookie 模式）

    [HIGH Fix #2] 使用会话级 CSRF Token，不在每个请求后旋转，
    避免并发请求导致的 Token 竞态失效。

    对状态改变请求（POST/PUT/PATCH/DELETE）验证 CSRF Token
    安全请求（GET/HEAD/OPTIONS）设置新的 CSRF Token Cookie
    """
    _settings = get_settings()

    # 安全方法：设置 CSRF Cookie（如果还没有的话）
    if request.method in ("GET", "HEAD", "OPTIONS", "TRACE"):
        response = await call_next(request)
        # 如果请求没有 CSRF Cookie，设置一个
        if not request.cookies.get(CSRF_TOKEN_COOKIE):
            csrf_token = generate_csrf_token()
            response.set_cookie(
                CSRF_TOKEN_COOKIE,
                csrf_token,
                httponly=False,  # 需要 JS 读取
                # [AUDIT FIX 2026-12-08 P2] 生产环境必须 Secure；纯 HTTP 的
                # 开发/预发环境允许非 Secure，否则浏览器不保存该 Cookie。
                secure=_settings.is_production or request.url.scheme == "https",
                samesite="strict",
                max_age=86400  # 24小时
            )
        return response

    # 状态改变方法：验证 CSRF Token
    # [HIGH Fix #7] 仅对携带 Authorization header（API Key / Bearer token 模式）的请求跳过 CSRF
    # JWT cookie 请求仍需 CSRF 检查
    # X-API-Key header 也视为 API Key 模式，跳过 CSRF
    if request.headers.get("authorization") or request.headers.get("x-api-key"):
        response = await call_next(request)
        return response

    # 验证 CSRF Token
    cookie_token = request.cookies.get(CSRF_TOKEN_COOKIE)
    header_token = request.headers.get(CSRF_TOKEN_HEADER)

    if not cookie_token or not header_token:
        logger.warning("csrf_token_missing", path=request.url.path, method=request.method)
        # 返回 401 响应而不是抛出异常
        from fastapi.responses import JSONResponse
        return JSONResponse(
            status_code=401,
            content=error_envelope({"code": "UNAUTHORIZED", "message": "CSRF token missing"})
        )

    # 常数时间比较防止时序攻击
    if not secrets.compare_digest(cookie_token, header_token):
        logger.warning("csrf_token_mismatch", path=request.url.path, method=request.method)
        # [AUDIT FIX 2026-12-08 P1] 同 rate limit：user middleware 在
        # ExceptionMiddleware 之外，raise 只会变成 500。这里直接返回 401。
        from fastapi.responses import JSONResponse

        return JSONResponse(
            status_code=401,
            content=error_envelope(
                {"code": "UNAUTHORIZED", "message": "CSRF token mismatch"}
            ),
        )

    # [HIGH Fix #2] 验证通过，继续处理请求 — 不再每个请求后旋转 Token
    # Token 只在会话创建/登录时旋转一次，避免竞态条件
    response = await call_next(request)
    return response


# [S-11 Fix] Session timeout middleware removed — no endpoint creates sessions,
# so the middleware was dead code. If session support is needed in the future,
# implement a proper /session endpoint first.


# ==================== 请求签名验证 ====================

class RequestSigner:
    """请求签名验证器"""

    def __init__(self, secret: str) -> None:
        self.secret = secret.encode()

    def sign_request(
        self,
        method: str,
        path: str,
        timestamp: str,
        body: str = "",
        nonce: str | None = None
    ) -> str:
        """生成请求签名
        [R3-L2] path 参数可携带 query string（path?query），签名覆盖面含 query。
        [AUDIT FIX 2026-12-08 P2] nonce 纳入签名串，配合服务端 Redis 去重，
        使同一签名在 ±300s 窗口内无法重放。
        向后兼容：未携带 nonce 的老客户端（apps/api 代理、packages/sdk）沿用
        旧签名串格式，不会被本次改动打断。
        """
        if nonce:
            message = f"{method}\n{path}\n{timestamp}\n{nonce}\n{body}"
        else:
            message = f"{method}\n{path}\n{timestamp}\n{body}"
        signature = hmac.new(
            self.secret,
            message.encode(),
            hashlib.sha256
        ).hexdigest()
        return signature

    def verify(
        self,
        method: str,
        path: str,
        timestamp: str,
        signature: str,
        body: str = "",
        max_age_seconds: int = 300,  # 5分钟有效期
        nonce: str | None = None,
    ) -> bool:
        """
        验证请求签名

        同时检查时间戳防止重放攻击
        """
        # 检查时间戳
        try:
            ts = int(timestamp)
            now = int(time.time())
            if abs(now - ts) > max_age_seconds:
                logger.warning("request_signature_timestamp_expired",
                           timestamp=timestamp, now=now)
                return False
        except ValueError:
            logger.warning("request_signature_invalid_timestamp", timestamp=timestamp)
            return False

        # 验证签名
        expected = self.sign_request(method, path, timestamp, body, nonce)
        return secrets.compare_digest(expected, signature)


def get_request_signer() -> RequestSigner:
    """获取请求签名验证器"""
    _settings = get_settings()
    return RequestSigner(_settings.HMAC_SECRET or _settings.SECRET_KEY)


# [AUDIT FIX 2026-12-08 P2] 请求签名防重放
REQUEST_NONCE_PREFIX = "fidesorigin:req_nonce:"
REQUEST_NONCE_TTL_SECONDS = 300


async def _claim_request_nonce(nonce: str) -> bool:
    """登记一次性 nonce，返回 True 表示这是首次使用。

    [AUDIT FIX 2026-12-08 P2] 签名串纳入 nonce 后仍需服务端去重，否则
    ±300s 窗口内的重放依然成立。这里用 Redis SET NX EX 300 实现。

    Redis 不可用时保持既有行为（放行）并记 warning：去重失败只降级
    "重放保护"这一步，签名本身的校验仍然生效；也不因 Redis 故障把所有
    正常客户端拒掉（fail-closed）。
    """
    try:
        from app.core.di import get_container
        cache = get_container().cache

        if not cache.is_connected:
            raise ConnectionError("cache service not connected")

        # 只存摘要，不存原始 nonce
        digest = hashlib.sha256(nonce.encode()).hexdigest()
        key = f"{REQUEST_NONCE_PREFIX}{digest}"
        claimed = await cache.redis.set(
            key,
            "1",
            nx=True,
            ex=REQUEST_NONCE_TTL_SECONDS,
        )
        return bool(claimed)
    except Exception as exc:
        logger.warning("request_nonce_store_unavailable", error=str(exc))
        return True


async def request_signature_middleware(
    request: Request[State],
    call_next: RequestResponseEndpoint
) -> Response:
    """
    请求签名验证中间件

    [M-6 Fix] 扩展保护范围：所有写操作端点（POST/PUT/PATCH/DELETE）到 /api/v1/* 路径
    以及原有敏感端点，均需验证请求签名以防止重放攻击
    """
    # [AUDIT FIX 2026-12-08 P2] HMAC_ENABLED 此前是死配置（无任何读取方）
    # → 运维无法关闭请求签名。现在真正生效。
    if not get_settings().HMAC_ENABLED:
        return await call_next(request)
    # 对 /api/v1/ 下的所有写操作端点验证签名
    is_api_write = (
        request.url.path.startswith("/api/v1/") and
        request.method in ("POST", "PUT", "PATCH", "DELETE")
    )
    # 保留原有的敏感端点列表（所有方法都需要保护）
    sensitive_paths = ["/api/v1/address/report", "/api/v1/rules"]
    is_sensitive_path = any(request.url.path.startswith(p) for p in sensitive_paths)

    # [Auth Fix] 公开端点豁免签名：
    #   login/refresh 是获取凭证的入口，contact 是公开表单 —— 这些端点按定义
    #   不可能要求调用方预先持有共享密钥（密钥若在浏览器里就等于公开）。
    #   对这些端点强制签名是自相矛盾的设计缺陷：它们本就面向匿名调用方。
    #   它们的滥用防护由限流 + 账户锁定 + 蜜罐承担，与签名无关。
    #   敏感端点（address/report、rules 等）的签名要求保持不变。
    #   （deploy-trigger: 2026-09-04 重新触发 Render 构建，无逻辑变化）
    public_write_paths = (
        "/api/v1/auth/login",
        "/api/v1/auth/refresh",
        "/api/v1/auth/logout",
        "/api/v1/contact",
    )
    is_public_write = any(request.url.path.startswith(p) for p in public_write_paths)

    # [H-2 Fix] 敏感端点所有方法都需要签名验证，不仅仅是写操作
    if (is_api_write or is_sensitive_path) and not is_public_write:
        timestamp = request.headers.get("X-Request-Timestamp")
        signature = request.headers.get("X-Request-Signature")
        # [AUDIT FIX 2026-12-08 P2] nonce 纳入签名串 + 服务端去重（防重放）
        nonce = request.headers.get("X-Request-Nonce")

        if not timestamp or not signature:
            logger.warning("request_signature_missing", path=request.url.path, method=request.method)
            from fastapi.responses import JSONResponse
            return JSONResponse(
                status_code=401,
                content=error_envelope(
                    {"code": "UNAUTHORIZED", "message": "Request signature required"}
                ),
            )

        # 读取请求体
        body = ""
        try:
            body_bytes = await request.body()
            body = body_bytes.decode("utf-8")
        except Exception:
            pass

        signer = get_request_signer()
        # [AUDIT FIX 2026-09-18 R3-L2] 原签名消息不含 query string → 可篡改 query
        path_with_query = request.url.path + (("?" + request.url.query) if request.url.query else "")
        if not signer.verify(
            request.method, path_with_query, timestamp, signature, body, nonce=nonce or None
        ):
            logger.warning("request_signature_invalid", path=request.url.path, method=request.method)
            from fastapi.responses import JSONResponse
            return JSONResponse(
                status_code=401,
                content=error_envelope(
                    {"code": "UNAUTHORIZED", "message": "Invalid request signature"}
                ),
            )

        # [AUDIT FIX 2026-12-08 P2] 重放去重：同一 nonce 在 300s 窗口内只允许
        # 使用一次（Redis SET NX EX 300）。
        if nonce and not await _claim_request_nonce(nonce):
            logger.warning("request_signature_replayed", path=request.url.path, method=request.method)
            from fastapi.responses import JSONResponse
            return JSONResponse(
                status_code=401,
                content=error_envelope(
                    {"code": "UNAUTHORIZED", "message": "Request replay detected"}
                ),
            )

    response = await call_next(request)
    return response


# ==================== 日志脱敏 ====================

SENSITIVE_FIELDS = frozenset({
    "password", "secret", "token", "api_key", "apikey", "api-key",
    "authorization", "auth", "cookie", "session", "credit_card",
    "cvv", "ssn", "private_key", "mnemonic", "seed",
    "db_password", "redis_password", "hmac_secret", "bearer",
    "refresh_token", "access_token", "x-api-key",
})

SENSITIVE_PATTERNS = [
    r"(password|secret|token|api_key)\s*[=:]\s*[^\s&]+",
    # [AUDIT FIX 2026-09-24 B12] 原模式 `(0x[a-fA-F0-9]{64})` 整体捕获后以 \1***
    # 替换 —— 完整私钥被原样保留、仅追加 ***，等于没有脱敏。改为保留前 6 位
    # 前缀，其余以 *** 掩蔽。
    r"(0x[a-fA-F0-9]{4})[a-fA-F0-9]{60}",
    r"(Bearer\s+)[a-zA-Z0-9_\-\.]+",
]


def mask_sensitive_data(data: dict[str, object]) -> dict[str, object]:
    """
    递归脱敏敏感数据

    [MEDIUM Fix #4] 使用精确键名匹配，避免子串匹配导致的误脱敏。
    例如 "user_password" 匹配 "password" 是合理的，但 "api" 不应匹配 "api_key"。
    """
    if not isinstance(data, dict):
        return data

    masked: dict[str, object] = {}
    for key, value in data.items():
        key_lower = key.lower().replace("-", "_")

        # [MEDIUM Fix #4] 精确键名匹配：键名本身或下划线分隔的部分匹配敏感字段
        is_sensitive = key_lower in SENSITIVE_FIELDS
        if not is_sensitive:
            # 也检查下划线前缀/后缀形式，如 user_password、api_key_value
            parts = key_lower.split("_")
            is_sensitive = any(part in SENSITIVE_FIELDS for part in parts)

        if is_sensitive:
            if isinstance(value, str) and len(value) > 4:
                masked[key] = value[:2] + "***" + value[-2:]
            else:
                masked[key] = "***"
        elif isinstance(value, dict):
            masked[key] = mask_sensitive_data(value)
        elif isinstance(value, list):
            masked[key] = [
                mask_sensitive_data(item) if isinstance(item, dict) else item
                for item in value
            ]
        else:
            masked[key] = value

    return masked


def sanitize_log_message(message: str) -> str:
    """清理日志消息中的敏感信息"""
    import re

    # 替换敏感模式
    for pattern in SENSITIVE_PATTERNS:
        message = re.sub(pattern, r"\1***", message, flags=re.IGNORECASE)

    return message


# ==================== 速率限制器 ====================

# [AUDIT FIX 2026-12-08 P1] 429 响应的 Retry-After 秒数。
RATE_LIMIT_RETRY_AFTER_SECONDS = 60


class RateLimiter:
    """
    速率限制器（基于 Redis）

    实现滑动窗口计数器算法
    """

    def __init__(self) -> None:
        _settings = get_settings()
        self.requests_per_minute = _settings.RATE_LIMIT_REQUESTS_PER_MINUTE
        self._local_cache: dict[str, list[int]] = {}  # 本地缓存（Redis 不可用时降级）
        # [MEDIUM-2 FIX] 记录上次全局清理时间，防止攻击者用大量唯一 key 撑爆内存
        self._last_local_cleanup: int = 0
        self._local_cleanup_interval: int = 60  # 每 60 秒触发一次全局清理

    async def is_allowed(self, key: str, limit: int | None = None) -> bool:
        """
        检查是否允许请求

        [HIGH-1 FIX] 使用原子化 INCR 替代 GET+INCR 两步操作，消除竞态条件。
        并发场景下，旧代码可能让 ~2x 配置速率的请求通过。

        Args:
            key: 限流键（IP + API Key 或用户 ID）
            limit: [AUDIT FIX 2026-09-18 R3-H5] 可选的自定义每分钟限额
                   （None 时用 settings.RATE_LIMIT_REQUESTS_PER_MINUTE）

        Returns:
            bool: 是否允许
        """
        effective_limit = self.requests_per_minute if limit is None else limit
        if isinstance(effective_limit, bool) or not isinstance(effective_limit, int) or effective_limit <= 0:
            raise ValueError("Rate limit must be a positive integer")
        try:
            from app.core.di import get_container
            cache = get_container().cache

            # [AUDIT FIX 2026-09-24 B2] CacheService 未连接时对 incr/expire 返回
            # 软默认值（1/False）而非抛异常——原实现因此恒走 Redis 分支且
            # count 永远为 1 → Redis 启动期未连接时限流被静默禁用，
            # 声称的"Redis 不可用时降级本地内存"成为死代码。
            # 现显式检查连接状态，未连接直接走本地降级。
            if not cache.is_connected:
                raise ConnectionError("cache service not connected")

            # [HIGH-1 FIX] 添加服务前缀防止多服务共享 Redis 时的 key 碰撞
            cache_key = f"fidesorigin:rate_limit:{key}"

            # [AUDIT FIX 2026-09-24 B4] 原实现 INCR 与 EXPIRE 为两步：
            # 进程在两步之间崩溃/EXPIRE 失败 → 计数 key 无 TTL 永久累积，
            # 该限流键一旦达到上限即被永久封锁。改用 Lua 脚本原子化执行。
            incr_expire_lua = (
                "local c = redis.call('INCR', KEYS[1]) "
                "if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end "
                "return c"
            )
            count = await cache.redis.eval(incr_expire_lua, 1, cache_key, 60)

            return int(count) <= effective_limit

        except Exception as e:
            # Redis 不可用时降级到本地内存
            logger.warning("rate_limit_redis_fallback", error=str(e))
            now = int(time.time())
            window_start = now - 60
            return self._local_check(key, now, window_start, effective_limit)

    def _cleanup_local_cache(self, now: int, window_start: int) -> None:
        """[MEDIUM-2 FIX] 全局清理本地缓存中所有过期条目"""
        expired_keys = []
        for k, timestamps in self._local_cache.items():
            self._local_cache[k] = [ts for ts in timestamps if ts > window_start]
            if not self._local_cache[k]:
                expired_keys.append(k)
        for k in expired_keys:
            del self._local_cache[k]
        self._last_local_cleanup = now

    def _local_check(self, key: str, now: int, window_start: int, limit: int | None = None) -> bool:
        """本地滑动窗口降级；使用与 Redis 分支相同的有效配额。"""
        effective_limit = self.requests_per_minute if limit is None else limit
        logger.warning(
            "rate_limit_local_fallback_active",
            message="Rate limiting is using per-instance local memory; configure Redis for multi-instance enforcement.",
        )
        if now - self._last_local_cleanup > self._local_cleanup_interval:
            self._cleanup_local_cache(now, window_start)
        if key not in self._local_cache:
            self._local_cache[key] = []
        self._local_cache[key] = [
            ts for ts in self._local_cache[key] if ts > window_start
        ]
        if len(self._local_cache[key]) >= effective_limit:
            return False
        self._local_cache[key].append(now)
        return True

    def cleanup_local_cache(self) -> None:
        """清理本地缓存中的过期记录"""
        now = int(time.time())
        window_start = now - 60
        expired_keys = []

        for key, timestamps in self._local_cache.items():
            self._local_cache[key] = [
                ts for ts in timestamps if ts > window_start
            ]
            if not self._local_cache[key]:
                expired_keys.append(key)

        for key in expired_keys:
            del self._local_cache[key]

    async def get_remaining(self, key: str) -> int:
        """获取剩余请求次数"""
        try:
            from app.core.di import get_container
            cache = get_container().cache

            # [AUDIT FIX 2026-09-24 B2] 同 is_allowed：未连接时显式走本地降级，
            # 避免 CacheService 软默认值（None）被误读为"未消费配额"。
            if not cache.is_connected:
                raise ConnectionError("cache service not connected")

            # [MEDIUM-3 FIX] 添加服务前缀防止多服务共享 Redis 时的 key 碰撞
            cache_key = f"fidesorigin:rate_limit:{key}"
            # [AUDIT FIX 2026-12-08 P3] 原实现走 CacheService.get()，它优先返回
            # L1 内存副本（默认 TTL 60s），而计数只在 Redis 里被 Lua INCR 更新
            # → L1 副本陈旧或缺失，X-RateLimit-Remaining 长期不准（已被限流时
            # 仍可能显示满额）。这里直读 Redis，绕开 L1。
            count = await cache.redis.get(cache_key)

            if count is None:
                return self.requests_per_minute

            return max(0, self.requests_per_minute - int(count))

        except Exception:
            # 降级
            now = int(time.time())
            window_start = now - 60

            if key in self._local_cache:
                local_count = sum(ts > window_start for ts in self._local_cache[key])
                return max(0, self.requests_per_minute - local_count)

            return self.requests_per_minute


# 全局速率限制器实例
_rate_limiter: RateLimiter | None = None

def get_rate_limiter() -> RateLimiter:
    """获取速率限制器"""
    global _rate_limiter
    if _rate_limiter is None:
        _rate_limiter = RateLimiter()
    return _rate_limiter


async def verify_api_key_record(
    api_key: str,
    db: AsyncSession
) -> APIKey | None:
    """
    验证 API Key 并返回对应的 APIKey 记录（失败返回 None）。

    [AUDIT FIX 2026-12-08 P1] 新增返回记录版本：调用方需要一个稳定、非机密的
    身份标识（apikey:<id>），而不是原始密钥本身。

    [CRITICAL Fix #5] 使用 HMAC-SHA256(pepper + key) 作为查找哈希，
    替代无盐 SHA-256，防止彩虹表攻击。

    [HIGH Fix #5] 使用 secrets.compare_digest() 进行常数时间比较，
    防止时序攻击。
    """
    if not api_key:
        return None

    _settings = get_settings()
    pepper = _settings.API_KEY_PEPPER or _settings.SECRET_KEY
    if not pepper:
        logger.error("api_key_pepper_not_configured")
        return None

    try:
        # [CRITICAL Fix #5] 计算 HMAC-SHA256(pepper, api_key) 作为查找哈希
        key_lookup_hash = hmac.new(
            pepper.encode(),
            api_key.encode(),
            hashlib.sha256
        ).hexdigest()

        # 查询数据库：使用 key_lookup_hash 查找
        result = await db.execute(
            select(APIKey).where(
                APIKey.key_lookup_hash == key_lookup_hash,
                APIKey.is_active.is_(True)
            )
        )
        key_record = result.scalar_one_or_none()

        if not key_record:
            logger.warning("api_key_invalid", api_key_prefix=api_key[:8] if len(api_key) > 8 else "")
            return None

        # [MEDIUM-1 FIX] key_hash 已废弃（原 unsalted SHA-256 存在安全风险），
        # 仅保留 key_lookup_hash（HMAC-SHA256）进行安全查找。
        # 不再对 key_hash 做二次验证。

        # 检查是否过期
        if key_record.expires_at and key_record.expires_at < datetime.now(UTC):
            logger.warning("api_key_expired", api_key_id=str(key_record.id))
            return None

        # [AUDIT FIX 2026-09-18 R3-H5] 原实现 request_count 终身单调递增却与
        # rate_limit（每分钟配额语义）比较 → 累计第 1001 次调用后 key 永久失效。
        # 改为滑动窗口限流（复用 RateLimiter 的 Redis 原子 INCR，每分钟窗口）。
        if key_record.request_count is None or key_record.rate_limit is None:
            raise RuntimeError("Missing API key quota configuration")
        key_record.request_count += 1  # 仅作统计用途，不再参与配额判定
        if key_record.rate_limit > 0:
            # [AUDIT FIX 2026-12-08 P2] 必须用共享单例 get_rate_limiter()。
            # 原实现每次 new RateLimiter()，每个实例都带一个全新的空
            # _local_cache —— Redis 不可用时降级到本地滑窗，窗口恒为空，
            # per-key 配额静默失效（被盗 API Key 可无限调用）。
            limiter = get_rate_limiter()
            if not await limiter.is_allowed(f"apikey:{key_record.id}", limit=key_record.rate_limit):
                logger.warning(
                    "api_key_rate_limit_exceeded",
                    api_key_id=str(key_record.id),
                    rate_limit=key_record.rate_limit
                )
                return None

        # [S-4 Fix] 更新最后使用时间 — 不调用 db.commit()，
        # 让请求级事务统一处理，避免破坏原子性
        key_record.last_used_at = datetime.now(UTC)
        # await db.commit()  # REMOVED — 请求级事务负责提交

        logger.info("api_key_verified", api_key_id=str(key_record.id), request_count=key_record.request_count)
        return key_record

    except Exception as e:
        # [M-EH-1 Fix] 不再捕获所有异常并返回 False（会掩盖系统错误如数据库连接失败）。
        # 所有"密钥无效"的业务场景（未找到、过期、超限）均已在上文显式处理。
        # 到达此处的异常均为系统级错误，应向上传播由全局异常处理器处理。
        # [R3-L1] error_type 取捕获实例的真实类型（原取类 Exception 恒失真）
        # [AUDIT FIX 2026-09-22] 补回 as e 绑定：原 `except Exception:` 未绑定异常实例，
        # 却引用 type(e).__name__ → 触发 NameError，掩盖了真正的系统级异常。
        logger.error("api_key_verification_system_error", error_type=type(e).__name__)
        raise


async def verify_api_key(
    api_key: str,
    db: AsyncSession
) -> bool:
    """验证 API Key（布尔版本，向后兼容）。

    [AUDIT FIX 2026-12-08 P1] 新增兄弟函数 verify_api_key_record() 返回记录；
    本函数保持布尔语义，避免破坏既有调用方（controllers/monitor.py 等）。
    """
    return await verify_api_key_record(api_key, db) is not None


async def get_current_api_key(
    api_key: str | None = Security(api_key_header),
    db: AsyncSession = Depends(get_db)
) -> str:
    """
    获取当前 API Key（依赖注入）

    用于需要认证的端点
    """
    if not api_key:
        raise AuthenticationException("Missing API key")

    if not await verify_api_key(api_key, db):
        raise AuthenticationException("Invalid or expired API key")

    return api_key


def _get_client_ip(request: Request[State]) -> str:
    """Resolve XFF only through exact-IP or CIDR trusted proxies."""
    import ipaddress

    _settings = get_settings()
    networks = []
    for configured in _settings.TRUSTED_PROXIES:
        try:
            networks.append(ipaddress.ip_network(configured, strict=False))
        except ValueError:
            logger.warning("client_ip_invalid_trusted_proxy", proxy=configured)

    def is_trusted(value: str) -> bool:
        try:
            address = ipaddress.ip_address(value)
        except ValueError:
            return False
        return any(address in network for network in networks)

    direct_ip = request.client.host if request.client else "unknown"
    forwarded_for = request.headers.get("X-Forwarded-For", "")
    if not forwarded_for:
        return direct_ip
    if not networks:
        logger.warning("client_ip_trusted_proxies_empty")
        return direct_ip
    if not is_trusted(direct_ip):
        return direct_ip

    ips = [ip.strip() for ip in forwarded_for.split(",") if ip.strip()]
    for ip in reversed(ips):
        try:
            ipaddress.ip_address(ip)
        except ValueError:
            return direct_ip
        if not is_trusted(ip):
            return ip
    return ips[0] if ips else direct_ip


async def rate_limit_middleware(
    request: Request[State],
    call_next: RequestResponseEndpoint
) -> Response:
    """
    速率限制中间件

    基于客户端 IP 和 API Key 的组合限流
    跳过健康检查端点
    """
    _settings = get_settings()

    # [AUDIT FIX 2026-12-08 P2] RATE_LIMIT_ENABLED 此前是死配置（无任何读取方）
    # → 运维无法在事故中关闭限流。现在真正生效。
    if not _settings.RATE_LIMIT_ENABLED:
        return await call_next(request)

    # 跳过健康检查端点
    if request.url.path in ("/health", "/ready", "/"):
        return await call_next(request)

    # [HIGH Fix #1] 安全获取客户端 IP，防止 X-Forwarded-For 伪造
    client_ip = _get_client_ip(request)

    api_key = request.headers.get("X-API-Key", "")

    # The outer request budget is always per client IP. Including any part of
    # the caller-controlled API key lets attackers mint a fresh bucket per request.
    # Valid API keys have a separate, authenticated quota in verify_api_key().
    rate_key = f"ip:{client_ip}"

    limiter = get_rate_limiter()

    # 检查限流
    if not await limiter.is_allowed(rate_key):
        remaining = await limiter.get_remaining(rate_key)

        logger.warning(
            "rate_limit_exceeded",
            client_ip=client_ip,
            api_key_prefix=api_key[:8] if api_key else None,
            path=request.url.path
        )

        # [AUDIT FIX 2026-12-08 P1] 不能在这里 raise：user middleware 位于
        # ExceptionMiddleware 之外，异常只会命中 ServerErrorMiddleware →
        # 客户端收到 500 而不是 429，且丢失 Retry-After 头。
        from fastapi.responses import JSONResponse

        return JSONResponse(
            status_code=429,
            content=error_envelope(
                {"code": "RATE_LIMITED", "message": "Rate limit exceeded"}
            ),
            headers={"Retry-After": str(RATE_LIMIT_RETRY_AFTER_SECONDS)},
        )

    # 继续处理请求
    response = await call_next(request)

    # 添加限流响应头
    remaining = await limiter.get_remaining(rate_key)
    _settings = get_settings()
    response.headers["X-RateLimit-Limit"] = str(_settings.RATE_LIMIT_REQUESTS_PER_MINUTE)
    response.headers["X-RateLimit-Remaining"] = str(remaining)

    return response


async def request_tracing_middleware(
    request: Request[State],
    call_next: RequestResponseEndpoint
) -> Response:
    """
    请求追踪中间件

    为每个请求生成唯一追踪 ID，并记录请求/响应信息
    注意：不记录敏感信息（API Key、密码等）
    """


    # Accept only bounded, printable trace IDs; arbitrary client headers must not
    # become response-header or log-injection vectors.
    candidate = request.headers.get("X-Request-ID", "")
    import re
    trace_id = candidate if re.fullmatch(r"[A-Za-z0-9._-]{1,128}", candidate) else str(uuid.uuid4())
    request.state.trace_id = trace_id

    # 记录请求开始 - 安全地记录信息，不泄露敏感数据
    start_time = time.time()

    # 安全地获取 user agent，限制长度
    user_agent = request.headers.get("User-Agent", "")[:200]

    # [AUDIT FIX 2026-09-24 B13] 删除 safe_headers 构造：下方日志从未引用它，
    # 每请求白做一次全量 header 拷贝+脱敏（纯死代码开销）。脱敏的响应头
    # 白名单由 security_headers_middleware 与日志字段选择共同保证。

    # 脱敏 URL 查询参数
    safe_url = str(request.url)
    from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
    parsed = urlsplit(safe_url)
    query_params = parse_qsl(parsed.query)
    safe_params = []
    for param_name, param_value in query_params:
        if any(s in param_name.lower() for s in ["api_key", "token", "secret", "password", "key"]):
            safe_params.append((param_name, "***"))
        else:
            safe_params.append((param_name, param_value))
    safe_query = urlencode(safe_params)
    safe_url = urlunsplit((parsed.scheme, parsed.netloc, parsed.path, safe_query, parsed.fragment))

    logger.info(
        "request_started",
        trace_id=trace_id,
        method=request.method,
        path=request.url.path,
        query=safe_query,
        client_ip=request.client.host if request.client else "unknown",
        user_agent=user_agent
    )

    # 处理请求
    try:
        response = await call_next(request)

        # 计算耗时
        duration_ms = (time.time() - start_time) * 1000

        # 记录请求完成
        logger.info(
            "request_completed",
            trace_id=trace_id,
            method=request.method,
            path=request.url.path,
            status_code=response.status_code,
            duration_ms=round(duration_ms, 2)
        )

        # 添加追踪 ID 到响应头
        response.headers["X-Request-ID"] = trace_id
        response.headers["X-Response-Time"] = f"{duration_ms:.2f}ms"

        return response

    except Exception as e:
        duration_ms = (time.time() - start_time) * 1000

        # 不记录异常的具体内容到日志，避免泄露敏感信息
        logger.error(
            "request_failed",
            trace_id=trace_id,
            method=request.method,
            path=request.url.path,
            error_type=type(e).__name__,
            duration_ms=round(duration_ms, 2)
        )

        raise


async def security_headers_middleware(
    request: Request[State],
    call_next: RequestResponseEndpoint
) -> Response:
    """
    安全响应头中间件

    添加安全相关的 HTTP 响应头
    """
    response = await call_next(request)

    # 安全响应头
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains; preload"
    response.headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://api.fidesorigin.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self';"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=(), payment=(), usb=(), magnetometer=(), gyroscope=()"
    response.headers["X-Permitted-Cross-Domain-Policies"] = "none"
    response.headers["Cross-Origin-Embedder-Policy"] = "require-corp"
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"

    return response


class HMACValidator:
    """
    HMAC 签名验证器

    用于 Webhook 和敏感 API 的签名验证
    """

    def __init__(self, secret: str) -> None:
        self.secret = secret.encode()

    def generate_signature(self, payload: str, timestamp: str) -> str:
        """生成 HMAC 签名"""
        message = f"{timestamp}.{payload}"
        signature = hmac.new(
            self.secret,
            message.encode(),
            hashlib.sha256
        ).hexdigest()
        return signature

    def verify(self, payload: str, timestamp: str, signature: str) -> bool:
        """
        验证 HMAC 签名

        使用 secrets.compare_digest 防止时序攻击
        """
        expected = self.generate_signature(payload, timestamp)
        return secrets.compare_digest(expected, signature)


def get_hmac_validator() -> HMACValidator:
    """获取 HMAC 验证器"""
    _settings = get_settings()
    return HMACValidator(_settings.HMAC_SECRET or _settings.SECRET_KEY)
