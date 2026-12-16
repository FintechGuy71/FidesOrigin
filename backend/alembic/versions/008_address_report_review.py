"""Add admin review columns to address_reports.

[AUDIT FIX 2026-12-08 P1] 举报闭环此前不存在：
`POST /api/v1/address/{address}/report` 写入的记录硬编码 `status="pending"`，
而全仓没有任何一处能把 status 改成 `confirmed`/`rejected`
（controllers/ 下无 review/approve/reject 路由）。于是
`ReportedAddressStrategy`（risk_engine_service.py:91）的
`AddressReport.status == "confirmed"` 永远为 0 —— 无论多少用户举报，
举报规则永不触发，社区风险情报对风险分零贡献。

本迁移补上审核所需的三列（均为可空，历史 pending 记录无需回填）：
  * reviewed_by  —— 审核人（JWT 用户名；见 get_current_admin_user）
  * reviewed_at  —— 审核时间（UTC）
  * review_note  —— 审核备注

状态机本身（pending -> confirmed | rejected，仅允许从 pending 转移）
由 app/repositories/address_repository.py 的 review_report 以条件 UPDATE 强制，
不引入数据库 CHECK 约束：既有库由 init_db()/create_all 建立，迁移链与
create_all 需保持同构，约束漂移会让 test_audit2026_services 的
「迁移 schema == ORM 元数据」断言失败。

Revision ID: 008
Revises: 007
Create Date: 2026-12-08
"""
import sqlalchemy as sa

from alembic import op

revision = "008"
down_revision = "007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "address_reports",
        sa.Column("reviewed_by", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "address_reports",
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "address_reports",
        sa.Column("review_note", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("address_reports", "review_note")
    op.drop_column("address_reports", "reviewed_at")
    op.drop_column("address_reports", "reviewed_by")
