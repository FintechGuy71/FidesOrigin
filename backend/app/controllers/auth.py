"""
FidesOrigin 认证 Controller
提供 Admin Dashboard 登录端点
"""
import hashlib
import os
import secrets as _secrets
import time
from typing import TYPE_CHECKING

import bcrypt
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel, Field

from app.config import get_settings
from app.core.exceptions import AuthenticationException
from app.core.logging import get_logger
from app.core.security import (
    JWT_EXPIRE_MINUTES,
    Token,
    create_access_token,
    create_refresh_token,
    decode_access_token,
    revoke_refresh_token,
    rotate_refresh_token,
)

if TYPE_CHECKING:
    from app.services.cache_service import CacheService

logger = get_logger(__name__)

router = APIRouter(prefix="/api/v1/auth", tags=["认证"])

_oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)

# [CRITICAL Fix #3] Admin 密码哈希缓存，带 TTL（避免每次重新计算，同时允许热更新）
_admin_password_hash: bytes | None = None
_admin_password_cache_time: float = 0.0
_ADMIN_PASSWORD_CACHE_TTL_SECONDS = 300  # 5 分钟 TTL

# [HIGH-2 FIX] 登录失败计数器已迁移至 Redis。
# 保留内存级 fallback 仅用于开发/单实例场景。
_login_attempts_fallback: dict[str, tuple[int, float, float | None]] = {}

LOGIN_LOCKOUT_PREFIX = "fidesorigin:login_lockout"


def _get_lockout_key(username: str) -> str:
    """生成 Redis 登录锁定键"""
    return f"{LOGIN_LOCKOUT_PREFIX}:{username}"


async def _get_redis_client() -> "CacheService | None":
    """获取 Redis 客户端（如可用）"""
    try:
        from app.core.di import get_container
        return get_container().cache
    except Exception:
        return None


async def _check_account_lockout(username: str) -> str | None:
    """
    [HIGH-2 FIX] 检查账户是否被锁定。
    使用 Redis 实现分布式锁定，多 worker 场景下共享状态。

    返回 None 表示未锁定，否则返回锁定原因消息。

    [AUDIT 2026-12-09] DEAD CODE —— 本函数当前无任何调用点。
      原 P1 缺陷（存储格式与 _consume_login_attempt 的 Lua 脚本不一致，
      一旦启用会在 hash 键上抛 WRONGTYPE 被 except 吞掉后降级到进程级内存
      fallback，分布式锁定静默失效）**已修复**：下方实现已统一为 Redis HASH
      （hgetall / hset），与 _consume_login_attempt 一致。
      残留的只是「无调用点」。本机安全策略禁止删除命令，故保留并显式标注。
    """
    _settings = get_settings()
    max_attempts = _settings.LOGIN_MAX_ATTEMPTS
    now = time.time()

    redis = await _get_redis_client()
    # [AUDIT FIX 2026-09-24 B3] CacheService 未连接时 get/set 返回软默认值
    # （None/False）而非抛异常——原实现因此把"未连接"误判为"无锁定记录"，
    # 账户锁定在 Redis 启动期未连接时被静默禁用，内存 fallback 成为死代码。
    # 显式检查连接状态，未连接直接走内存 fallback。
    if redis and redis.is_connected:
        try:
            key = _get_lockout_key(username)
            # [AUDIT FIX 2026-12-08] 统一为 Redis HASH 存储，与 _consume_login_attempt
            # 的 Lua 脚本（HGETALL/HSET）一致。原实现用 GET + JSON 字符串：
            # 一旦本函数被重新启用，GET 会在 hash 键上抛 WRONGTYPE，被下面的
            # except 吞掉后降级到进程级内存 fallback -> 分布式锁定静默失效。
            data = await redis.redis.hgetall(key)
            if not data:
                return None

            failed_count = int(data.get("failed_count") or 0)
            locked_until = float(data.get("locked_until") or 0)

            # 检查是否仍在锁定期内
            if locked_until and now < locked_until:
                remaining = int(locked_until - now)
                return f"Account locked due to too many failed attempts. Try again in {remaining} seconds."

            # 锁定已过期但仍在窗口内：若失败次数未达上限，允许继续尝试
            if failed_count < max_attempts:
                return None

            # 失败次数已达上限但锁定已过期，重置
            await redis.delete(key)
            return None
        except Exception as e:
            logger.warning("login_lockout_redis_error", error=str(e), username=username[:16])
            # 降级到内存 fallback

    # 内存 fallback（开发/单实例）
    record = _login_attempts_fallback.get(username)
    if not record:
        return None

    failed_count, first_failure_time, local_locked_until = record

    if local_locked_until and now < local_locked_until:
        remaining = int(local_locked_until - now)
        return f"Account locked due to too many failed attempts. Try again in {remaining} seconds."

    if local_locked_until and now >= local_locked_until:
        _login_attempts_fallback.pop(username, None)
        return None

    return None


async def _record_login_failure(username: str) -> None:
    """
    [HIGH-2 FIX] 记录登录失败。
    使用 Redis 实现分布式计数，多 worker 场景下共享状态。
    """
    _settings = get_settings()
    max_attempts = _settings.LOGIN_MAX_ATTEMPTS
    lockout_minutes = _settings.LOGIN_LOCKOUT_MINUTES
    lockout_seconds = lockout_minutes * 60
    now = time.time()

    redis = await _get_redis_client()
    # [AUDIT FIX 2026-09-24 B3] 同 _check_account_lockout：未连接时 set() 静默
    # 返回 False，失败计数从未真正写入 → 锁定机制静默失效。显式走内存 fallback。
    if redis and redis.is_connected:
        try:
            key = _get_lockout_key(username)
            # [AUDIT FIX 2026-12-08] 统一为 Redis HASH（见 _check_account_lockout）。
            # 原实现用 SET + JSON 字符串，会覆盖 _consume_login_attempt 写入的 hash，
            # 使后续 HGETALL 读到空值 -> 失败计数归零 -> 锁定失效。
            data = await redis.redis.hgetall(key)

            if not data:
                failed_count = 1
                first_failure_time = now
                locked_until = 0.0
            else:
                failed_count = int(data.get("failed_count") or 0) + 1
                first_failure_time = float(data.get("first_failure_time") or now)
                locked_until = float(data.get("locked_until") or 0)

            if failed_count >= max_attempts:
                locked_until = now + lockout_seconds
                logger.warning(
                    "account_locked",
                    username=username[:16],
                    failed_attempts=failed_count,
                    lockout_minutes=lockout_minutes
                )

            await redis.redis.hset(
                key,
                mapping={
                    "failed_count": failed_count,
                    "first_failure_time": first_failure_time,
                    "locked_until": locked_until,
                },
            )
            await redis.redis.expire(key, lockout_seconds * 2)
            return
        except Exception as e:
            logger.warning("login_failure_redis_error", error=str(e), username=username[:16])
            # 降级到内存 fallback

    # 内存 fallback
    record = _login_attempts_fallback.get(username)
    if not record:
        _login_attempts_fallback[username] = (1, now, None)
        return

    failed_count, first_failure_time, local_locked_until = record
    failed_count += 1

    if failed_count >= max_attempts:
        local_locked_until = now + lockout_seconds
        logger.warning(
            "account_locked",
            username=username[:16],
            failed_attempts=failed_count,
            lockout_minutes=lockout_minutes
        )

    _login_attempts_fallback[username] = (failed_count, first_failure_time, local_locked_until)


async def _record_login_success(username: str) -> None:
    """
    [HIGH-2 FIX] 登录成功后清除失败记录。
    """
    redis = await _get_redis_client()
    # [AUDIT FIX 2026-09-24 B3] 同上：未连接时 delete() 静默返回 0，
    # 锁定记录不被清除。显式走内存 fallback。
    if redis and redis.is_connected:
        try:
            await redis.delete(_get_lockout_key(username))
            return
        except Exception as e:
            logger.warning("login_success_redis_error", error=str(e), username=username[:16])

    _login_attempts_fallback.pop(username, None)


async def _consume_login_attempt(username: str) -> tuple[bool, int]:
    """Atomically reserve one login attempt before expensive password verification.

    A separate lockout check followed by a later increment lets concurrent requests
    all pass the pre-check. Reserving first closes that race; a successful login
    clears the reservation and failure history.
    """
    settings = get_settings()
    max_attempts = settings.LOGIN_MAX_ATTEMPTS
    lockout_seconds = settings.LOGIN_LOCKOUT_MINUTES * 60
    now = time.time()
    redis = await _get_redis_client()
    if redis and redis.is_connected:
        script = """
        local data = redis.call('HGETALL', KEYS[1])
        local values = {}
        for i = 1, #data, 2 do values[data[i]] = data[i + 1] end
        local now = tonumber(ARGV[1])
        local max_attempts = tonumber(ARGV[2])
        local lockout_seconds = tonumber(ARGV[3])
        local failed_count = tonumber(values.failed_count or '0')
        local locked_until = tonumber(values.locked_until or '0')
        if locked_until > 0 and now < locked_until then
            return {0, math.ceil(locked_until - now)}
        end
        if locked_until > 0 and now >= locked_until then
            failed_count = 0
            locked_until = 0
        end
        failed_count = failed_count + 1
        local first_failure_time = tonumber(values.first_failure_time or now)
        if failed_count >= max_attempts then
            locked_until = now + lockout_seconds
        end
        redis.call('HSET', KEYS[1],
            'failed_count', failed_count,
            'first_failure_time', first_failure_time,
            'locked_until', locked_until)
        redis.call('EXPIRE', KEYS[1], lockout_seconds * 2)
        if failed_count > max_attempts then
            return {0, lockout_seconds}
        end
        return {1, 0}
        """
        try:
            allowed, retry_after = await redis.redis.eval(
                script,
                1,
                _get_lockout_key(username),
                now,
                max_attempts,
                lockout_seconds,
            )
            return bool(allowed), int(retry_after)
        except Exception as exc:
            logger.warning("login_attempt_redis_error", error_type=type(exc).__name__)

    # No await occurs in this branch, so read-modify-write is atomic in one process.
    record = _login_attempts_fallback.get(username)
    if record:
        failed_count, first_failure_time, locked_until = record
        if locked_until and now < locked_until:
            return False, max(1, int(locked_until - now))
        if locked_until and now >= locked_until:
            record = None
    if not record:
        failed_count, first_failure_time, locked_until = 0, now, None
    else:
        failed_count, first_failure_time, locked_until = record
    failed_count += 1
    if failed_count >= max_attempts:
        locked_until = now + lockout_seconds
    _login_attempts_fallback[username] = (failed_count, first_failure_time, locked_until)
    return failed_count <= max_attempts, 0 if failed_count <= max_attempts else lockout_seconds


def _get_admin_password_hash() -> bytes:
    """
    [CRITICAL Fix #3] 获取 Admin 密码的 bcrypt 哈希，带 TTL 缓存。

    如果环境变量 ADMIN_PASSWORD 是明文，则自动哈希并缓存。
    如果已经是 bcrypt 哈希（以 $2 开头），直接使用。
    每 5 分钟重新读取环境变量，支持热更新。
    返回空 bytes 表示未配置。
    """
    global _admin_password_hash, _admin_password_cache_time

    now = time.time()
    if (_admin_password_hash is not None and
        (now - _admin_password_cache_time) < _ADMIN_PASSWORD_CACHE_TTL_SECONDS):
        return _admin_password_hash

    pwd = os.environ.get("ADMIN_PASSWORD", "")
    if not pwd:
        _admin_password_hash = b""
        _admin_password_cache_time = now
        return b""

    # 检测是否已是 bcrypt 哈希
    if pwd.startswith(("$2a$", "$2b$", "$2x$", "$2y$")):
        _admin_password_hash = pwd.encode()
    else:
        # 明文密码：哈希后缓存，并发出安全警告
        # [AUDIT FIX 2026-09-18 R3-L5] 与校验侧一致先 prehash（>72 字节密码两侧输入必须相同）
        _admin_password_hash = bcrypt.hashpw(_prehash_password_for_bcrypt(pwd), bcrypt.gensalt())
        logger.warning(
            "admin_password_plaintext_detected",
            message="ADMIN_PASSWORD is stored in plaintext. "
                    "Please set a bcrypt-hashed password (e.g. generated via 'python -c \"import bcrypt; print(bcrypt.hashpw(b\\\"yourpassword\\\", bcrypt.gensalt()).decode())\"')"
        )

    _admin_password_cache_time = now
    return _admin_password_hash


def _prehash_password_for_bcrypt(password: str) -> bytes:
    """
    [MEDIUM Fix #3] bcrypt 最大输入长度为 72 字节。
    对长密码先进行 SHA-256 哈希，再传给 bcrypt，避免截断导致碰撞。
    """
    # 如果密码较短（<= 72 字节），直接返回原始字节
    password_bytes = password.encode("utf-8")
    if len(password_bytes) <= 72:
        return password_bytes
    # 长密码：先 SHA-256 哈希，再传给 bcrypt
    return hashlib.sha256(password_bytes).digest()


class LoginRequest(BaseModel):
    """登录请求模型"""
    username: str = Field(..., min_length=1, max_length=64, description="用户名")
    password: str = Field(..., min_length=1, max_length=128, description="密码")


class RefreshRequest(BaseModel):
    """[Auth Fix] Refresh token 刷新请求模型"""
    refresh_token: str = Field(..., min_length=1, max_length=4096, description="Refresh token")


class UserInfo(BaseModel):
    """用户信息响应"""
    username: str
    role: str
    token_type: str = "bearer"
    expires_in: int = JWT_EXPIRE_MINUTES * 60


@router.post(
    "/login",
    response_model=Token,
    summary="Admin 登录",
    description="管理员登录，获取 JWT access token",
    responses={
        200: {"description": "登录成功"},
        401: {"description": "用户名或密码错误"},
        423: {"description": "账户已锁定"},
    }
)
async def login(body: LoginRequest) -> Token:
    """
    管理员登录

    使用环境变量 ADMIN_USERNAME / ADMIN_PASSWORD 验证。
    ADMIN_PASSWORD 支持 bcrypt 哈希格式（推荐）或明文（会发出警告）。
    返回 JWT token，后续请求通过 `Authorization: Bearer <token>` 携带。

    [HIGH-2 FIX] 支持分布式账户锁定：连续 N 次失败后将锁定 M 分钟。
    """
    # [F-20 FIX R2] 用户名不再提供默认值 "admin"（可预测用户名降低爆破成本）。
    # 未配置 ADMIN_USERNAME 时与密码未配置一样拒绝服务（fail-closed）。
    admin_username = os.environ.get("ADMIN_USERNAME", "")
    admin_password_hash = _get_admin_password_hash()

    if not admin_username:
        logger.error("ADMIN_USERNAME not configured")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Server authentication not configured",
        )

    if not admin_password_hash:
        logger.error("ADMIN_PASSWORD not configured")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Server authentication not configured",
        )

    # Reserve the attempt before bcrypt so concurrent guesses cannot all pass
    # a lockout pre-check and then increment the counter afterwards.
    attempt_allowed, retry_after = await _consume_login_attempt(body.username)
    if not attempt_allowed:
        logger.warning("login_rejected_locked", username=body.username[:16])
        detail = f"Account locked due to too many failed attempts. Try again in {retry_after} seconds."
        raise HTTPException(
            status_code=status.HTTP_423_LOCKED,
            detail=detail,
            headers={"WWW-Authenticate": "Bearer", "Retry-After": str(retry_after)},
        )

    # 常数时间比较用户名（防止时序攻击）
    username_ok = _secrets.compare_digest(body.username, admin_username)

    # [MEDIUM Fix #3] 对长密码预哈希后再传给 bcrypt
    password_bytes = _prehash_password_for_bcrypt(body.password)
    password_ok = bcrypt.checkpw(password_bytes, admin_password_hash)

    if not (username_ok and password_ok):

        # 获取当前失败次数（仅用于服务端日志）
        failed_count = 0
        redis = await _get_redis_client()
        if redis and redis.is_connected:  # [AUDIT FIX 2026-09-24 B3] 同锁定助手
            try:
                data = await redis.hgetall(_get_lockout_key(body.username))
                if data:
                    failed_count = int(data.get("failed_count", 0))
            except Exception as e:
                # [AUDIT FIX 2026-09-22] 原静默 pass：失败计数读取失败仅影响服务端
                # 日志中的 remaining_attempts 展示，降级为 debug 级记录即可。
                logger.debug("login_failed_count_read_error", username=body.username[:16], error=str(e))
        else:
            record = _login_attempts_fallback.get(body.username)
            if record:
                failed_count = record[0]

        _settings = get_settings()
        remaining = max(0, _settings.LOGIN_MAX_ATTEMPTS - failed_count)

        logger.warning("login_failed", username=body.username[:16], remaining_attempts=remaining)
        # [F-20 FIX R2] 响应不再泄露剩余尝试次数（OWASP ASVS 2.2.1：统一错误消息，
        # 防止攻击者校准爆破节奏）。剩余次数仅保留在服务端日志中。
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # [HIGH-2 FIX] 登录成功，清除失败记录（分布式）
    await _record_login_success(body.username)

    access_token = create_access_token(username=body.username, role="admin")
    refresh_token_data = await create_refresh_token(username=body.username)

    logger.info("login_success", username=body.username[:16])

    return Token(
        access_token=access_token,
        refresh_token=refresh_token_data["token"],
        token_type="bearer",
        expires_in=JWT_EXPIRE_MINUTES * 60,
    )


@router.post(
    "/refresh",
    response_model=Token,
    summary="刷新访问令牌",
    description="使用 refresh token 换取新的 access token 与 refresh token（旋转机制）",
    responses={
        200: {"description": "刷新成功"},
        401: {"description": "refresh token 无效、过期或已被撤销"},
    }
)
async def refresh(body: RefreshRequest) -> Token:
    """
    刷新 access token

    [Auth Fix] 暴露 app/core/security.py 中已实现的 rotate_refresh_token()：
    - 验证旧 refresh token（签名、类型、jti 白名单）
    - 使旧 jti 失效并签发同一 family 的新 refresh token（旋转）
    - 检测到 token 重放时撤销整个 family 并返回 401
    """
    try:
        refresh_token_data = await rotate_refresh_token(body.refresh_token)
    except AuthenticationException as e:
        # 与 /login 一致的错误处理风格：401 + WWW-Authenticate 头
        logger.warning("refresh_token_rejected", reason=e.message)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=e.message,
            headers={"WWW-Authenticate": "Bearer"},
        ) from e

    # 旋转成功：以同一用户签发新的 access token
    access_token = create_access_token(username=refresh_token_data["username"], role="admin")

    logger.info("token_refreshed", username=refresh_token_data["username"])

    return Token(
        access_token=access_token,
        refresh_token=refresh_token_data["token"],
        token_type="bearer",
        expires_in=JWT_EXPIRE_MINUTES * 60,
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(body: RefreshRequest) -> None:
    """Revoke the complete refresh-token family on the server side."""
    try:
        await revoke_refresh_token(body.refresh_token)
    except AuthenticationException as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=e.message,
            headers={"WWW-Authenticate": "Bearer"},
        ) from e


@router.get(
    "/me",
    response_model=UserInfo,
    summary="获取当前用户信息",
    description="验证 JWT token 并返回当前登录用户信息",
    responses={
        200: {"description": "成功"},
        401: {"description": "未认证"},
    }
)
async def get_me(token: str | None = Depends(_oauth2_scheme)) -> UserInfo:
    """获取当前登录用户信息"""
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )
    data = decode_access_token(token)
    return UserInfo(username=data.username, role=data.role)
