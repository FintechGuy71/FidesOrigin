"""Align column types with the ORM: risk_rules.rule_type and address_risks.risk_level.

Revision ID: 006
Revises: 005

[AUDIT FIX 2026-12-08 P1] 迁移链与 ORM 存在两处列类型漂移（由
tests/test_audit2026_services.py::test_migration_chain_matches_orm_models 检出）：

1) risk_rules.rule_type —— 模型是 ENUM(RuleType, name='rule_type')，迁移 001 建的是
   sa.String(50)。**在按迁移建立的库上创建风险规则会失败**，因为枚举类型 rule_type
   根本不存在（pytest 用 create_all 建库，所以测试从未暴露这一点）。
2) address_risks.risk_level —— 模型是 String(20)，迁移 001 建的是 enum:risk_level。

001 插入的种子规则 rule_type 全部为 'PATTERN'，是合法枚举成员，可安全转换。
"""

from alembic import op

revision = "006"
down_revision = "005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1) risk_rules.rule_type: varchar(50) -> enum rule_type
    op.execute(
        "CREATE TYPE rule_type AS ENUM ('PATTERN', 'THRESHOLD', 'ML_MODEL', 'MANUAL')"
    )
    op.execute(
        "ALTER TABLE risk_rules "
        "ALTER COLUMN rule_type TYPE rule_type USING rule_type::rule_type"
    )

    # 2) address_risks.risk_level: enum risk_level -> varchar(20)
    op.execute(
        "ALTER TABLE address_risks "
        "ALTER COLUMN risk_level TYPE varchar(20) USING risk_level::text"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE address_risks ALTER COLUMN risk_level TYPE risk_level USING risk_level::risk_level")
    op.execute("ALTER TABLE risk_rules ALTER COLUMN rule_type TYPE varchar(50) USING rule_type::text")
    op.execute("DROP TYPE IF EXISTS rule_type")
