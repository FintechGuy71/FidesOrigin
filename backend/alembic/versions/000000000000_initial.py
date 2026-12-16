"""
FidesOrigin 数据库迁移脚本

使用说明:
1. 创建新迁移: alembic revision --autogenerate -m "描述"
2. 升级数据库: alembic upgrade head
3. 降级数据库: alembic downgrade -1
4. 查看历史: alembic history
5. 当前版本: alembic current
"""

revision = "000000000000"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    """初始迁移 - 空操作。

    历史说明曾写「数据库结构已通过 scripts/init-db.sql 创建」，但该脚本已停用
    （无法在空库执行，且与 ORM 漂移）。真正的建表由后续迁移 001..006 完成，
    应用启动时的 init_db() 再用 Base.metadata.create_all 补齐剩余表。
    """
    pass


def downgrade() -> None:
    """回滚 - 无操作"""
    pass
