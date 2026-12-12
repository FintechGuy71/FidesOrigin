-- ============================================
-- FidesOrigin 数据库初始化脚本（已停用）
-- ============================================
-- [AUDIT FIX 2026-12-08 P0]
--
-- 本文件曾手工维护后端 schema，但已与 backend/app/models.py 漂移，并且在空库上
-- 根本无法执行成功：
--   1. addresses / risk_events 是 PARTITION BY RANGE 表，其上的唯一索引
--      （idx_addresses_address_chain、idx_risk_events_uuid）没有包含分区键，
--      PostgreSQL 直接报 "unique index on partitioned table must include all
--      partitioning columns"；
--   2. 分区表 addresses 的主键实际是 (id, created_at)，而 5 处外键只引用
--      addresses(id)，报 "there is no unique constraint matching given keys for
--      referenced table"；
--   3. 视图 v_high_risk_addresses 用 SELECT a.* ... GROUP BY a.id，在分区表上
--      不满足函数依赖捷径；
--   4. 列名与类型已漂移：这里建 metadata JSONB，ORM 要的是 meta_info JSON；
--      risk_rules 这里是 rule_config / threshold_* / tags，ORM 要的是
--      condition / risk_weight / risk_score_impact。
--   5. CREATE EXTENSION pg_stat_statements 需要 shared_preload_libraries 与
--      超级用户权限，在多数托管 PostgreSQL 上会直接失败；而后端并不依赖任何
--      PG 扩展（models.py 的 UUID 主键用 Python 端 default=uuid.uuid4 生成）。
--
-- 权威建库路径现在是 Alembic：
--     cd backend && alembic upgrade head        # 000 → 006
-- 应用启动时的 init_db()（backend/app/database.py:136）再用
-- Base.metadata.create_all 补齐迁移链未覆盖的表。
--
-- 因此本文件不再创建任何对象。保留它只是为了让历史引用不至于失效，并在有人误用
-- 时立刻失败，而不是建出一套 API 无法查询的 schema。
-- ============================================

DO $$
BEGIN
    RAISE EXCEPTION
        'scripts/init-db.sql is disabled: it cannot run on a fresh PostgreSQL database and has drifted from backend/app/models.py. Provision the schema with "cd backend && alembic upgrade head" instead.';
END $$;
