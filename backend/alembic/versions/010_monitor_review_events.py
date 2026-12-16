"""Add internal monitoring receipts without changing live application tables."""

from alembic import op

revision = "010"
down_revision = "009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS monitor_review_events (
            sequence bigserial PRIMARY KEY,
            scope_id varchar(64) NOT NULL,
            request_id uuid NOT NULL,
            input_digest varchar(64) NOT NULL,
            receipt jsonb NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT uq_review_scope_request UNIQUE (scope_id, request_id)
        )
    """)
    op.execute("""
        CREATE INDEX IF NOT EXISTS ix_review_scope_sequence
        ON monitor_review_events (scope_id, sequence)
    """)


def downgrade() -> None:
    op.execute("""
        DO $$
        BEGIN
            LOCK TABLE monitor_review_events IN ACCESS EXCLUSIVE MODE;
            IF EXISTS (SELECT 1 FROM monitor_review_events) THEN
                RAISE EXCEPTION 'Archive monitoring receipts before removing the journal';
            END IF;
        END $$
    """)
    op.drop_table("monitor_review_events")
