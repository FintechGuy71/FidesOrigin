"""Track collection attempts without rewriting any active release or outbox."""

from alembic import op

revision = "011"
down_revision = "010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS daily_sync_attempts (
            chain varchar(50) NOT NULL,
            run_id text NOT NULL,
            schedule_day date,
            started_at timestamptz NOT NULL DEFAULT now(),
            finished_at timestamptz,
            status text NOT NULL,
            version text,
            PRIMARY KEY (chain, run_id),
            CONSTRAINT uq_daily_attempt_schedule UNIQUE (chain, schedule_day),
            CONSTRAINT ck_daily_attempt_status CHECK (status IN ('started', 'published', 'failed'))
        )
    """)
    op.execute("""
        CREATE INDEX IF NOT EXISTS ix_daily_attempt_started
        ON daily_sync_attempts (chain, started_at)
    """)


def downgrade() -> None:
    op.execute("""
        DO $$
        BEGIN
            LOCK TABLE daily_sync_attempts IN ACCESS EXCLUSIVE MODE;
            IF EXISTS (SELECT 1 FROM daily_sync_attempts) THEN
                RAISE EXCEPTION 'Archive collection history before removing the attempts table';
            END IF;
        END $$
    """)
    op.drop_table("daily_sync_attempts")
