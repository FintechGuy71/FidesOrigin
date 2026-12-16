"""Create the ORM tables the migration chain never created: addresses + address_relationships.

Revision ID: 005
Revises: 004

[AUDIT FIX 2026-12-08 P1] models.py 定义了 Address（__tablename__ = 'addresses'）与
AddressRelationship（'address_relationships'），但迁移链 000..004 从未创建这两张表。
按迁移建库得到的数据库缺核心表 addresses，任何读写它的代码都会运行期失败；
tests/test_audit2026_services.py::test_migration_chain_matches_orm_models 在 004
修好后才第一次真正跑通并报出该漂移。

注意：001 已创建 risk_level 枚举类型，因此此处列类型必须 create_type=False。
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "005"
down_revision = "004"
branch_labels = None
depends_on = None

_RISK_LEVEL = postgresql.ENUM(
    "LOW", "MEDIUM", "HIGH", "CRITICAL", "UNKNOWN",
    name="risk_level",
    create_type=False,
)


def upgrade() -> None:
    op.create_table(
        "addresses",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("address", sa.String(length=255), nullable=False),
        sa.Column("chain", sa.String(length=50), nullable=False),
        sa.Column("address_type", sa.String(length=50), nullable=True),
        sa.Column("risk_score", sa.Numeric(precision=5, scale=2), nullable=True),
        sa.Column("risk_level", _RISK_LEVEL, nullable=True),
        sa.Column("risk_factors", sa.JSON(), nullable=True),
        sa.Column("tags", postgresql.ARRAY(sa.String()), nullable=True),
        sa.Column("entity_name", sa.String(length=255), nullable=True),
        sa.Column("entity_category", sa.String(length=100), nullable=True),
        sa.Column("total_transactions", sa.Integer(), nullable=True),
        sa.Column("total_volume_usd", sa.Numeric(precision=24, scale=8), nullable=True),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("meta_info", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=True),
        sa.Column("created_by", sa.String(length=255), nullable=True),
        sa.Column("updated_by", sa.String(length=255), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("address", "chain", name="uix_address_chain"),
    )
    op.create_index("ix_addresses_id", "addresses", ["id"])
    op.create_index("ix_addresses_address", "addresses", ["address"])
    op.create_index("ix_addresses_chain", "addresses", ["chain"])
    op.create_index("ix_addresses_risk_score", "addresses", ["risk_score"])
    op.create_index("ix_addresses_risk_level", "addresses", ["risk_level"])
    op.create_index("ix_addresses_entity_name", "addresses", ["entity_name"])
    op.create_index(
        "ix_addresses_risk_score_active",
        "addresses",
        ["risk_score"],
        postgresql_where=sa.text("deleted_at IS NULL"),
    )
    op.create_index(
        "ix_addresses_tags", "addresses", ["tags"], postgresql_using="gin"
    )

    op.create_table(
        "address_relationships",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("source_address_id", sa.BigInteger(), nullable=False),
        sa.Column("target_address_id", sa.BigInteger(), nullable=False),
        sa.Column("relationship_type", sa.String(length=100), nullable=False),
        sa.Column("strength", sa.Numeric(precision=5, scale=2), nullable=True),
        sa.Column("evidence", sa.JSON(), nullable=True),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=True),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=True),
        sa.ForeignKeyConstraint(["source_address_id"], ["addresses.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["target_address_id"], ["addresses.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "source_address_id",
            "target_address_id",
            "relationship_type",
            name="uix_addr_rel_source_target_type",
        ),
    )
    op.create_index("ix_address_relationships_id", "address_relationships", ["id"])
    op.create_index(
        "ix_address_relationships_relationship_type",
        "address_relationships",
        ["relationship_type"],
    )


def downgrade() -> None:
    op.drop_index("ix_address_relationships_relationship_type", table_name="address_relationships")
    op.drop_index("ix_address_relationships_id", table_name="address_relationships")
    op.drop_table("address_relationships")
    op.drop_index("ix_addresses_tags", table_name="addresses")
    op.drop_index("ix_addresses_risk_score_active", table_name="addresses")
    op.drop_index("ix_addresses_entity_name", table_name="addresses")
    op.drop_index("ix_addresses_risk_level", table_name="addresses")
    op.drop_index("ix_addresses_risk_score", table_name="addresses")
    op.drop_index("ix_addresses_chain", table_name="addresses")
    op.drop_index("ix_addresses_address", table_name="addresses")
    op.drop_index("ix_addresses_id", table_name="addresses")
    op.drop_table("addresses")
