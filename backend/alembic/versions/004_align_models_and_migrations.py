"""Align the Alembic schema with the ORM models.

Revision ID: 004
Revises: 003

[AUDIT FIX 2026-12-08] 修复审查单元 11 的 P0/P1 schema 漂移。

P0 — transactions.value: numeric(36,18) → numeric(78,18)
    交易金额以 wei【整数】存储：1 ETH = 1e18 wei 已需 19 位整数，而
    numeric(36,18) 最多容纳 18 位整数（上限 ≈1e18）→ 任何 ≥1 ETH 的交易写入
    时 PostgreSQL 抛 "numeric field overflow"，异常被 risk_engine_service 的
    except Exception 吞掉 → 接口仍返回 200 但数据静默丢失，
    large_amount_transfer（默认阈值 100 ETH = 1e20 wei）永不成立。

P1 — address_risks.id: BIGINT → UUID
    models.py 的 AddressRisk.id 是 UUID，001_initial.py 建表时却是 BigInteger
    （注释称"改为 BigInteger 以匹配 models.py"，但模型后来改成了 UUID）→
    按迁移建库后首次写入 address_risks 必失败（uuid4 写入 bigint 列 → DataError，
    仓储层的 except IntegrityError 接不住）→ 每个未入库地址的风险计算 500。

    同类漂移核对结果：
      * address_reports.id —— 迁移与模型【已一致】（均为 UUID），无需改动；
      * sanctions_lists —— 模型有该表（UUID 主键），迁移链却完全没有；
        scripts/init-db.sql 建的还是单数形式 sanctions_list。本迁移补建与模型
        一致的 sanctions_lists（IF NOT EXISTS，可重复执行）。

注意：在由 init_db()/create_all 建立的库上，迁移链需要先执行
`alembic stamp 003`（否则 001 会因"表已存在"失败，本迁移不会被执行）。
"""

from alembic import op

# revision identifiers, used by Alembic.
revision = "004"
down_revision = "003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ---------- P0: 加宽交易金额列（wei 整数需要 60 位整数部分） ----------
    op.execute("ALTER TABLE transactions ALTER COLUMN value TYPE numeric(78, 18)")

    # ---------- P1: address_risks.id 与模型对齐（BigInteger -> UUID） ----------
    # 幂等实现：已经是 uuid 列时整段跳过；已有数据用 md5 生成稳定唯一 UUID。
    op.execute(
        """
        DO $$
        DECLARE
            pk_name text;
        BEGIN
            IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_name = 'address_risks'
                  AND column_name = 'id'
                  AND data_type = 'bigint'
            ) THEN
                ALTER TABLE address_risks ADD COLUMN IF NOT EXISTS id_uuid uuid;
                UPDATE address_risks
                   SET id_uuid = md5(id::text || clock_timestamp()::text)::uuid
                 WHERE id_uuid IS NULL;
                -- 逐个删除主键约束（不依赖具体约束名）
                FOR pk_name IN
                    SELECT con.conname
                      FROM pg_constraint con
                      JOIN pg_class rel ON rel.oid = con.conrelid
                     WHERE rel.relname = 'address_risks'
                       AND con.contype = 'p'
                LOOP
                    EXECUTE format('ALTER TABLE address_risks DROP CONSTRAINT %I', pk_name);
                END LOOP;
                ALTER TABLE address_risks DROP COLUMN IF EXISTS id;
                ALTER TABLE address_risks RENAME COLUMN id_uuid TO id;
                ALTER TABLE address_risks ALTER COLUMN id SET NOT NULL;
                ALTER TABLE address_risks ADD PRIMARY KEY (id);
            END IF;
        END $$
        """
    )

    # ---------- sanctions_lists：补建模型定义的表（迁移链原本缺失） ----------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS sanctions_lists (
            id UUID NOT NULL,
            address VARCHAR(255) NOT NULL,
            chain VARCHAR(50) NOT NULL,
            source VARCHAR(100) NOT NULL,
            list_name VARCHAR(255),
            entity_name VARCHAR(255),
            entity_type VARCHAR(100),
            programs VARCHAR(255)[],
            published_at TIMESTAMPTZ,
            sanctions_metadata JSON,
            created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
            updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
            CONSTRAINT sanctions_lists_pkey PRIMARY KEY (id),
            CONSTRAINT uix_sanctions_address_chain_source
                UNIQUE (address, chain, source)
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_sanctions_lists_address ON sanctions_lists (address)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_sanctions_lists_chain ON sanctions_lists (chain)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_sanctions_lists_source ON sanctions_lists (source)"
    )


def downgrade() -> None:
    # transactions.value：仅在没有超出 numeric(36,18) 范围的数据时才收窄，
    # 否则 ALTER 会因 "numeric field overflow" 失败（宁可保留更宽的列也不丢数据）。
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM transactions WHERE value >= 10^18) THEN
                ALTER TABLE transactions ALTER COLUMN value TYPE numeric(36, 18);
            END IF;
        END $$
        """
    )

    # address_risks.id：UUID → BIGINT（UUID 值不可逆地映射为自增序号）
    op.execute(
        """
        DO $$
        DECLARE
            pk_name text;
        BEGIN
            IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_name = 'address_risks'
                  AND column_name = 'id'
                  AND data_type = 'uuid'
            ) THEN
                ALTER TABLE address_risks ADD COLUMN IF NOT EXISTS id_old BIGSERIAL;
                FOR pk_name IN
                    SELECT con.conname
                      FROM pg_constraint con
                      JOIN pg_class rel ON rel.oid = con.conrelid
                     WHERE rel.relname = 'address_risks'
                       AND con.contype = 'p'
                LOOP
                    EXECUTE format('ALTER TABLE address_risks DROP CONSTRAINT %I', pk_name);
                END LOOP;
                ALTER TABLE address_risks DROP COLUMN IF EXISTS id;
                ALTER TABLE address_risks RENAME COLUMN id_old TO id;
                ALTER TABLE address_risks ALTER COLUMN id SET NOT NULL;
                ALTER TABLE address_risks ADD PRIMARY KEY (id);
            END IF;
        END $$
        """
    )

    # sanctions_lists：回滚时保留该表（避免丢失已写入的制裁名单数据）。
