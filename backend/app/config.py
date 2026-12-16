"""
FidesOrigin 配置管理（重构版）
集中管理所有环境变量，消除分散的 os.getenv 调用
"""
import json
import logging
import os
from functools import cached_property, lru_cache
from typing import Annotated, Any

from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

# 注意：不能用 app.core.logging —— 它 import app.config，会形成循环 import。
logger = logging.getLogger(__name__)


def _parse_list_setting(value: Any) -> list[str]:
    """把逗号分隔字符串 / JSON 数组 / 序列统一归一化成字符串列表。

    [AUDIT FIX 2026-12-08 P0] pydantic-settings 对 complex 字段默认走
    json.loads()，所以 .env.example 里的
    CORS_ORIGINS=https://a,https://b 这种逗号写法会让 Settings() 直接抛
    SettingsError（error parsing value for field CORS_ORIGINS）——仓库自己的
    .env.example 就是这个格式，复制成 .env 即可让进程启动即崩。

    修复：List[str] 字段统一加 NoDecode（settings source 不再自动 JSON 解码），
    由本函数在 mode="before" 校验器里同时支持逗号分隔与 JSON 数组两种写法。
    """
    if value is None:
        return []
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        if text.startswith("["):
            try:
                parsed = json.loads(text)
            except json.JSONDecodeError as exc:
                raise ValueError(f"invalid JSON array for list setting: {exc}") from exc
            if not isinstance(parsed, list):
                raise ValueError("list setting must be a JSON array")
            return [str(item).strip() for item in parsed if str(item).strip()]
        return [item.strip() for item in text.split(",") if item.strip()]
    if isinstance(value, (list, tuple, set, frozenset)):
        return [str(item).strip() for item in value if str(item).strip()]
    return [str(value)]


# [AUDIT 2026-12-09 P2] backend/.env.example 公开发布的安全占位符。
# validate_security() 原本只拒绝 ADMIN_PASSWORD 与 API_KEY 的两个硬编码占位符；
# .env.example 里的 SECRET_KEY 占位符有 51 字符，能通过「>= 32 字符」的长度校验，
# API_KEY / API_KEY_PEPPER / HMAC_SECRET 的占位符同样能通过 → 运维只改
# DB_PASSWORD / ADMIN_PASSWORD 就能上线一个密钥全部公开的生产实例。
# 这里把仓库自己发布的占位符一并列入拒绝名单（仅生产环境生效，开发/测试不变）。
_PLACEHOLDER_SECRETS = frozenset(
    {
        "YOUR_32CHAR_PLUS_RANDOM_SECRET_KEY_HERE_CHANGE_THIS",
        "YOUR_API_KEY_HERE_CHANGE_THIS",
        "YOUR_API_KEY_PEPPER_HERE_CHANGE_THIS",
        "YOUR_HMAC_SECRET_KEY_HERE_CHANGE_THIS",
    }
)


class Settings(BaseSettings):
    """
    应用配置类

    所有配置项集中在此，通过环境变量或 .env 文件读取
    生产环境必须设置所有安全相关变量，不允许使用默认值
    """

    # ==================== 应用基本信息 ====================
    APP_NAME: str = Field(default="FidesOrigin", description="应用名称")
    APP_VERSION: str = Field(default="2.0.0", description="应用版本")
    APP_ENV: str = Field(default="development", description="运行环境")
    DEBUG: bool = Field(default=False, description="调试模式")
    LOG_LEVEL: str = Field(default="INFO", description="日志级别")

    # ==================== 数据库配置 ====================
    DB_HOST: str = Field(default="localhost", description="数据库主机")
    DB_PORT: int = Field(default=5432, description="数据库端口")
    DB_USER: str = Field(default="fidesorigin", description="数据库用户")
    DB_PASSWORD: str = Field(default="", description="数据库密码")
    DB_NAME: str = Field(default="fidesorigin", description="数据库名称")
    DB_POOL_SIZE: int = Field(default=20, description="连接池大小")
    DB_MAX_OVERFLOW: int = Field(default=10, description="连接池溢出")
    DB_POOL_TIMEOUT: int = Field(default=30, description="连接池超时")
    DB_POOL_RECYCLE: int = Field(default=3600, description="连接回收时间")

    # Explicit deployment URLs are honored before host/user/password expansion.
    # [AUDIT FIX 2026-12-08 P2] AliasChoices 同时接受 DATABASE_URL /
    # DATABASE_URL_VALUE（同步库同理）。原实现 validation_alias 只认
    # DATABASE_URL_SYNC，而 .env.example 写的是 DATABASE_URL_SYNC_VALUE
    # → 该变量被静默忽略，Alembic 会连到与应用不同的库。
    DATABASE_URL_VALUE: str | None = Field(
        default=None,
        validation_alias=AliasChoices("DATABASE_URL", "DATABASE_URL_VALUE"),
        description="异步数据库URL",
    )
    DATABASE_URL_SYNC_VALUE: str | None = Field(
        default=None,
        validation_alias=AliasChoices("DATABASE_URL_SYNC", "DATABASE_URL_SYNC_VALUE"),
        description="同步数据库URL",
    )

    def _database_url(self) -> str:
        """异步数据库 URL（首次访问后缓存）"""
        if self.DATABASE_URL_VALUE:
            return self.DATABASE_URL_VALUE
        if os.environ.get("TESTING", "").lower() == "true":
            test_url = os.environ.get("TEST_DATABASE_URL")
            if test_url:
                return test_url
        password = self.DB_PASSWORD or os.environ.get("DB_PASSWORD", "")
        # [L-20 FIX] 使用 URL.create 安全构造：原实现 f-string 手工拼接，
        # 密码含 @ : / # ? 等特殊字符时生成的连接串非法（部署陷阱）。
        from sqlalchemy.engine import URL
        return URL.create(
            drivername="postgresql+asyncpg",
            username=self.DB_USER,
            password=password or None,
            host=self.DB_HOST,
            port=self.DB_PORT,
            database=self.DB_NAME,
        ).render_as_string(hide_password=False)

    DATABASE_URL = cached_property(_database_url)

    def _database_url_sync(self) -> str:
        """同步数据库 URL（用于 Alembic，首次访问后缓存）"""
        if self.DATABASE_URL_SYNC_VALUE:
            return self.DATABASE_URL_SYNC_VALUE
        # [L-20 FIX] 同样使用 URL.create 安全构造
        from sqlalchemy.engine import URL
        return URL.create(
            drivername="postgresql",
            username=self.DB_USER,
            password=self.DB_PASSWORD or None,
            host=self.DB_HOST,
            port=self.DB_PORT,
            database=self.DB_NAME,
        ).render_as_string(hide_password=False)

    DATABASE_URL_SYNC = cached_property(_database_url_sync)

    # ==================== Redis 配置 ====================
    REDIS_URL: str | None = Field(default=None, description="Redis URL (e.g. redis://localhost:6379)")
    REDIS_HOST: str = Field(default="localhost", description="Redis主机")
    REDIS_PORT: int = Field(default=6379, description="Redis端口")
    REDIS_PASSWORD: str | None = Field(default=None, description="Redis密码")
    REDIS_DB: int = Field(default=0, description="Redis数据库")
    REDIS_SSL: bool = Field(default=False, description="Redis SSL")
    REDIS_POOL_SIZE: int = Field(default=50, description="Redis连接池大小")
    REDIS_POOL_TIMEOUT: int = Field(default=10, description="Redis连接池超时")

    # ==================== Blockscout 配置 ====================
    BLOCKSCOUT_BASE_URL: str = Field(
        default="https://eth.blockscout.com/api/v2",
        description="Blockscout API 基础 URL"
    )
    BLOCKSCOUT_API_KEY: str | None = Field(default=None, description="Blockscout API Key")
    BLOCKSCOUT_TIMEOUT: int = Field(default=30, description="请求超时")
    BLOCKSCOUT_RATE_LIMIT: int = Field(default=5, description="并发请求限制")

    # ==================== CORS 配置 ====================
    # [AUDIT FIX 2026-12-08 P0] NoDecode：settings source 不再对这些字段做
    # json.loads()，改由 _parse_list_setting 同时接受逗号分隔与 JSON 数组。
    CORS_ORIGINS: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: [
            "https://fidesorigin.com",
            "https://www.fidesorigin.com",
            "https://fidesorigin-demo.vercel.app",
            # [MEDIUM-2 NOTE] localhost origins are development-only and MUST NOT be used in production.
            # Production rules live in _apply_production_cors_rules (model value based).
        ],
        description="允许的 CORS 来源（逗号分隔或 JSON 数组）"
    )
    CORS_ALLOW_CREDENTIALS: bool = Field(default=True, description="允许携带凭证")
    CORS_ALLOW_METHODS: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
        description="允许的 HTTP 方法（逗号分隔或 JSON 数组）"
    )
    CORS_ALLOW_HEADERS: Annotated[list[str], NoDecode] = Field(
        # [MEDIUM Fix #21] 将默认值从 ["*"] 改为具体的头列表
        default_factory=lambda: [
            "Accept",
            "Authorization",
            "Content-Type",
            "X-API-Key",
            "X-CSRF-Token",
            "X-Request-ID",
            "X-Request-Timestamp",
            "X-Request-Signature",
            "X-Request-Nonce",
        ],
        description="允许的 HTTP 头（逗号分隔或 JSON 数组）"
    )

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def validate_cors_origins(cls, v: object) -> list[str]:
        """归一化 CORS 来源：逗号分隔或 JSON 数组都接受。

        [AUDIT FIX 2026-12-08 P0] 生产环境的规则（原 os.environ 判定 +
        localhost 过滤 + 禁止 "*"）已移到 _apply_production_cors_rules，
        因为本校验器拿不到已解析的 APP_ENV（.env 里的 APP_ENV 不会进入
        os.environ，原实现因此会跳过生产过滤）。
        """
        return _parse_list_setting(v)

    @field_validator("CORS_ALLOW_METHODS", "CORS_ALLOW_HEADERS", "TRUSTED_PROXIES", mode="before")
    @classmethod
    def validate_list_settings(cls, v: object) -> list[str]:
        """逗号分隔 / JSON 数组统一的列表字段解析。"""
        return _parse_list_setting(v)

    @model_validator(mode="after")
    def _apply_production_cors_rules(self) -> "Settings":
        """[AUDIT FIX 2026-12-08 P3] 生产判定改用模型值 self.APP_ENV。

        原实现读 os.environ.get("APP_ENV")，而 pydantic-settings 读取 .env
        时不会把变量导出到 os.environ → .env 驱动的生产部署（.env.example
        的标准用法）会跳过 localhost 来源过滤与 "*" 拒绝。
        """
        if self.APP_ENV != "production":
            return self

        origins = list(self.CORS_ORIGINS)
        filtered = [o for o in origins if not o.startswith("http://localhost")]
        if len(filtered) != len(origins):
            logger.warning(
                "cors_localhost_origins_removed removed=%s",
                len(origins) - len(filtered),
            )
            self.CORS_ORIGINS = filtered

        if "*" in self.CORS_ORIGINS:
            raise ValueError("CORS_ORIGINS cannot contain '*' in production")
        return self

    # ==================== 登录安全配置 ====================
    LOGIN_MAX_ATTEMPTS: int = Field(default=5, description="登录失败最大尝试次数")
    LOGIN_LOCKOUT_MINUTES: int = Field(default=15, description="登录锁定时间（分钟）")

    # ==================== 速率限制 / 代理配置 ====================
    # [AUDIT FIX 2026-12-08 P0/P1] NoDecode：支持逗号分隔与 JSON 数组两种写法。
    # [AUDIT FIX 2026-12-08 P1] 默认为空 → nginx→backend 拓扑下所有用户共用
    # 一个 60 req/min 桶；生产环境必须在 .env 中配置（见 .env.example）。
    TRUSTED_PROXIES: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description="可信代理 IP 列表（CIDR 或精确 IP），用于解析 X-Forwarded-For"
    )

    # ==================== API Key / HMAC 配置 ====================
    API_KEY_PEPPER: str = Field(
        default="",
        description="API Key 服务端 pepper（用于 HMAC 哈希，必须设置）"
    )

    # 生产环境必须设置强密钥，不允许使用默认值
    SECRET_KEY: str = Field(
        default="",
        description="应用密钥（用于 JWT 签名等）"
    )
    API_KEY: str = Field(
        default="",
        description="API 密钥"
    )
    HMAC_ENABLED: bool = Field(default=True, description="是否启用 HMAC 签名验证")
    HMAC_SECRET: str = Field(default="", description="HMAC 签名密钥")

    # ==================== 风险引擎配置 ====================
    RISK_CACHE_TTL: int = Field(default=300, description="风险缓存 TTL（秒）")
    RISK_ENGINE_TIMEOUT: int = Field(default=30, description="风险引擎超时")
    CHAIN_READ_FALLBACK_ENABLED: bool = Field(default=True, description="数据库未命中时回读 RiskRegistry")
    RISK_REGISTRY_ADDRESS: str = Field(
        default="0x953f985f38f94d6159c0600d1f15D543895cE896",
        description="Sepolia RiskRegistry 地址",
    )
    SEPOLIA_RPC_URL: str = Field(
        default="https://ethereum-sepolia-rpc.publicnode.com",
        description="Sepolia 只读 RPC",
    )
    SEPOLIA_RPC_URLS: str | None = Field(default=None, description="逗号分隔的备用 Sepolia RPC")
    CHAIN_READ_TIMEOUT: int = Field(default=10, description="链上回读超时（秒）")

    # ==================== 监控配置 ====================
    MONITOR_WS_PING_INTERVAL: int = Field(default=30, description="WebSocket ping 间隔")
    MONITOR_CREDENTIAL_MAX_AGE_SECONDS: int = Field(default=3600, ge=1, description="内部复核凭证状态最长有效秒数")
    MONITOR_MAX_CONNECTIONS: int = Field(default=100, description="最大 WebSocket 连接数")

    # ==================== 告警配置 ====================
    ALERT_ENABLED: bool = Field(default=False, description="是否启用告警")
    ALERT_WEBHOOK_URL: str | None = Field(default=None, description="告警 Webhook URL")
    ALERT_COOLDOWN_MINUTES: int = Field(default=5, description="告警冷却时间")

    # ==================== 联系表单邮件通知配置 ====================
    # [Contact Fix] 可选：配置 RESEND_API_KEY 后，contact 收单会同时发送邮件通知
    RESEND_API_KEY: str | None = Field(default=None, description="Resend 邮件服务 API Key（可选）")
    CONTACT_NOTIFY_EMAIL: str = Field(
        default="contact@fidesorigin.com",
        description="联系表单通知收件邮箱"
    )

    # ==================== 请求限制配置 ====================
    MAX_BODY_SIZE_BYTES: int = Field(default=10_485_760, description="最大请求体大小（10MB）")
    QUERY_TIMEOUT_SECONDS: int = Field(default=30, description="查询超时时间（秒）")

    # ==================== 速率限制配置 ====================
    RATE_LIMIT_ENABLED: bool = Field(default=True, description="是否启用速率限制")
    RATE_LIMIT_REQUESTS_PER_MINUTE: int = Field(default=60, description="每分钟请求数限制")

    # ==================== 环境变量文件配置 ====================
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        # [AUDIT FIX 2026-12-08 P2] 允许用字段名初始化（populate_by_name），
        # 这样 DATABASE_URL_SYNC_VALUE / DATABASE_URL_VALUE 这类字段名与
        # AliasChoices 里的别名都能被接受。
        populate_by_name=True,
        # [CRITICAL Fix #1] Settings 通过工厂模式获取，启动时显式验证，
        # 运行时不应被修改（依靠约定和显式验证，而非 pydantic frozen 模式，
        # 以便测试可以 monkeypatch）
    )

    # ==================== 安全验证 ====================
    @property
    def is_production(self) -> bool:
        """是否是生产环境"""
        return self.APP_ENV == "production"

    # [HIGH Fix #6] Admin 密码强度校验
    @staticmethod
    def validate_admin_password(password: str) -> None:
        """
        校验 Admin 密码强度
        - 最小长度 12 字符
        - 生产环境必须包含大小写字母、数字和特殊字符
        """
        if len(password) < 12:
            raise ValueError(
                "ADMIN_PASSWORD must be at least 12 characters long for security. "
                f"Current length: {len(password)}"
            )
        import re
        if not re.search(r"[A-Z]", password):
            raise ValueError("ADMIN_PASSWORD must contain at least one uppercase letter")
        if not re.search(r"[a-z]", password):
            raise ValueError("ADMIN_PASSWORD must contain at least one lowercase letter")
        if not re.search(r"\d", password):
            raise ValueError("ADMIN_PASSWORD must contain at least one digit")
        if not re.search(r"[!@#$%^&*()_+\-=\[\]{};':\",\\.<>\/?]", password):
            raise ValueError("ADMIN_PASSWORD must contain at least one special character")

    def validate_security(self) -> None:
        """
        生产环境安全验证
        启动时调用，检查关键配置是否已设置
        """
        # [CRITICAL Fix #1] 验证 SECRET_KEY 长度和强度
        if not self.SECRET_KEY:
            raise ValueError("SECRET_KEY is required and must be set via environment variable")
        if len(self.SECRET_KEY) < 32:
            raise ValueError(f"SECRET_KEY must be at least 32 characters, got {len(self.SECRET_KEY)}")

        if self.APP_ENV == "production":
            missing = []
            if not self.DB_PASSWORD or self.DB_PASSWORD == "default_password":
                missing.append("DB_PASSWORD")
            if not self.API_KEY or self.API_KEY == "dev-api-key-change-in-production":
                missing.append("API_KEY")
            if not self.API_KEY_PEPPER or len(self.API_KEY_PEPPER) < 32:
                missing.append("API_KEY_PEPPER (must be >= 32 chars)")
            if self.CORS_ORIGINS == ["*"]:
                missing.append("CORS_ORIGINS (cannot be '*')")
            # [AUDIT FIX 2026-12-08 P1] TRUSTED_PROXIES 为空时，nginx→backend
            # 拓扑下所有客户端共用同一个 IP 限流桶（60 req/min），一个客户端
            # 即可耗尽全站配额。生产环境必须显式声明可信代理网段。
            if not self.TRUSTED_PROXIES:
                logger.error(
                    "trusted_proxies_empty_in_production: set TRUSTED_PROXIES to the "
                    "reverse-proxy CIDR, e.g. ['172.16.0.0/12']"
                )
                missing.append("TRUSTED_PROXIES (required in production; see .env.example)")

            # [CRITICAL Fix] 拒绝使用默认/占位符密码
            admin_pwd = os.environ.get("ADMIN_PASSWORD", "")
            if admin_pwd in ("", "CHANGE_ME_IN_PRODUCTION", "Your_Str0ng!AdminP@ssw0rd"):
                missing.append("ADMIN_PASSWORD (must be changed from default/placeholder)")
            elif admin_pwd:
                self.validate_admin_password(admin_pwd)
            else:
                missing.append("ADMIN_PASSWORD")

            # [AUDIT 2026-12-09 P2] 拒绝 .env.example 发布的占位符密钥。
            for _field in ("SECRET_KEY", "API_KEY", "API_KEY_PEPPER", "HMAC_SECRET"):
                if getattr(self, _field) in _PLACEHOLDER_SECRETS:
                    missing.append(
                        f"{_field} (still set to the placeholder published in .env.example)"
                    )

            if missing:
                raise ValueError(
                    f"Production security validation failed. "
                    f"Missing or insecure settings: {', '.join(missing)}"
                )


@lru_cache
def get_settings() -> Settings:
    """获取配置单例（缓存）"""
    return Settings()


def reset_settings() -> None:
    """重置配置缓存（用于测试）"""
    get_settings.cache_clear()
