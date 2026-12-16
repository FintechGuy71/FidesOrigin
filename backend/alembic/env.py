"""
FidesOrigin Alembic 环境配置

[P0 FIX 2026-12-08] 原实现用**同步**的 engine_from_config() 去读**异步**的
DATABASE_URL（postgresql+asyncpg://）：SQLAlchemy 直接抛 InvalidRequestError
（异步方言不能用于同步引擎），Alembic 在任何环境都跑不起来；而 deploy.sh 又
吞掉了迁移错误并回退到 create_all()，导致生产库缺少 alembic_version。

现在统一使用 asyncpg **异步**引擎：
  - settings.DATABASE_URL 是异步 URL（postgresql+asyncpg://）；
  - settings.DATABASE_URL_SYNC（postgresql://）依赖 psycopg2/psycopg，
    本仓库 requirements.txt 未安装 → 不再用于迁移；
  - 仍拿到同步 URL 时会被规范化成 asyncpg URL（见 _to_async_url）。
"""
import asyncio
import re
from logging.config import fileConfig

from sqlalchemy import Connection, pool
from sqlalchemy.ext.asyncio import create_async_engine

from alembic import context
from app.config import get_settings
from app.database import Base

# 加载配置
settings = get_settings()
config = context.config

# 配置日志
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# 目标元数据
target_metadata = Base.metadata

# 同步 PostgreSQL 驱动（postgresql://、postgresql+psycopg2:// ...）→ asyncpg
_SYNC_TO_ASYNC_DRIVER = re.compile(r"^postgresql(\+[a-z0-9_]+)?://", re.IGNORECASE)


def _to_async_url(raw_url: str) -> str:
    """把同步 PostgreSQL URL 规范化为 asyncpg URL。"""
    if not raw_url:
        return raw_url
    if "+asyncpg" in raw_url:
        return raw_url
    return _SYNC_TO_ASYNC_DRIVER.sub("postgresql+asyncpg://", raw_url, count=1)


def get_database_url() -> str:
    """返回 Alembic 使用的**异步**数据库 URL。"""
    return _to_async_url(settings.DATABASE_URL)


def run_migrations_offline() -> None:
    """离线模式运行迁移（只渲染 SQL，不连接数据库）"""
    url = get_database_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    """在线模式运行迁移（asyncpg 异步引擎）"""
    url = get_database_url()
    # 保持 alembic.ini 的约定："sqlalchemy.url is set dynamically in env.py"。
    # 只写内存中的 section 副本（不写回 ini 文件），避免含 % 的密码触发
    # ConfigParser 插值错误。
    configuration = config.get_section(config.config_ini_section) or {}
    configuration["sqlalchemy.url"] = url

    connectable = create_async_engine(
        url,
        poolclass=pool.NullPool,
        future=True,
    )

    try:
        async with connectable.connect() as connection:
            await connection.run_sync(do_run_migrations)
    finally:
        await connectable.dispose()


def do_run_migrations(connection: Connection) -> None:
    """执行迁移"""
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        compare_type=True,
        compare_server_default=True,
    )

    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
