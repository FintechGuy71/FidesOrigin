"""Add the versioned daily publisher journal and activation outbox.

Only new objects are installed. Workers using init_db/create_all may have
created these first. Roll back application readers without dropping history.
"""

from alembic import op

revision = "009"
down_revision = "008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS daily_sync_releases (
            chain varchar(50) NOT NULL,
            version text NOT NULL,
            previous_version text,
            status text NOT NULL,
            manifest jsonb NOT NULL,
            journal jsonb NOT NULL DEFAULT '[]'::jsonb,
            created_at timestamptz NOT NULL DEFAULT now(),
            activated_at timestamptz,
            block_number bigint,
            block_hash text,
            PRIMARY KEY (chain, version),
            CONSTRAINT ck_daily_sync_status CHECK (
                status IN ('prepared', 'active', 'superseded', 'abandoned')
            ),
            CONSTRAINT ck_daily_sync_active_block CHECK (
                status <> 'active' OR (activated_at IS NOT NULL AND block_number IS NOT NULL
                AND block_number >= 0 AND block_hash IS NOT NULL
                AND block_hash ~ '^0x[0-9a-fA-F]{64}$')
            )
        )
    """)
    op.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_sync_active_chain
        ON daily_sync_releases (chain) WHERE status = 'active'
    """)
    op.execute("""
        CREATE TABLE IF NOT EXISTS daily_sync_outbox (
            chain varchar(50) NOT NULL,
            version text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            delivered_at timestamptz,
            PRIMARY KEY (chain, version),
            FOREIGN KEY (chain, version) REFERENCES daily_sync_releases (chain, version)
        )
    """)


def downgrade() -> None:
    op.execute("""
        DO $$
        BEGIN
            LOCK TABLE daily_sync_releases, daily_sync_outbox IN ACCESS EXCLUSIVE MODE;
            IF EXISTS (SELECT 1 FROM daily_sync_releases) THEN
                RAISE EXCEPTION 'Archive publication history before removing the journal';
            END IF;
        END $$
    """)
    op.drop_table("daily_sync_outbox")
    op.drop_table("daily_sync_releases")
