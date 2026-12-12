"""Add risk_score index on address_risks.

[AUDIT FIX 2026-12-08] address_repository.search 的 `ORDER BY risk_score DESC`
在 address_risks 上没有可用索引 -> 全表扫描 + 全表排序。

注意：risk_level 的索引 ix_address_risks_risk_level 已由 001_initial.py:63 创建，
本迁移不得重复创建（否则 DuplicateTableError）。models.py 同步补上该索引声明，
消除 ORM 元数据与迁移链之间的索引漂移。

Revision ID: 007
Revises: 006
Create Date: 2026-12-08
"""
from alembic import op

revision = "007"
down_revision = "006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_address_risks_risk_score",
        "address_risks",
        ["risk_score"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_address_risks_risk_score", table_name="address_risks")
