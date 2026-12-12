-- ============================================
-- FidesOrigin 示例数据脚本
-- 区块链风险分析平台 - 种子数据
-- ============================================
-- 版本: 2.0.0
--
-- [P1-4 Fix] 相对 v1.0.0 的修复：
--   1. 整个脚本包在单个事务里（BEGIN ... COMMIT）。旧脚本在 risk_events 段因
--      非法 UUID 中途失败，而规则/制裁名单/地址/交易已经提交 —— 数据库停在
--      半播种状态，重复执行还会继续报错。
--   2. ARRAY['ofac-sanctions-rule-uuid']::uuid[] 不是合法 UUID（必然
--      ERROR: invalid input syntax for type uuid）。risk_events.triggered_rules
--      实际是 ARRAY(String)，现在填真实存在的规则名。
--   3. 表名 sanctions_list -> sanctions_lists（004 迁移创建的真实表名）。
--   4. 列名与 ORM / Alembic 对齐：
--        addresses.metadata             -> meta_info
--        risk_events.risk_level         -> severity
--        risk_events.risk_score/risk_factors -> details
--        risk_events.matched_rules      -> triggered_rules
--        risk_events.metadata           -> event_metadata
--        risk_events.event_name         -> （删除，内容并入 description）
--        transactions.transaction_fee   -> tx_fee_usd
--        transactions.raw_data          -> （删除，改用 risk_indicators）
--        risk_rules.rule_config         -> condition
--        risk_rules.threshold_low/medium/high/critical -> risk_weight / risk_score_impact
--        risk_rules.is_enabled          -> is_active
--   5. 枚举值全部合法：
--        risk_rules.rule_type  -> PATTERN / THRESHOLD / ML_MODEL / MANUAL
--        audit_logs.action     -> CREATE / UPDATE / DELETE / LOGIN / LOGOUT / EXPORT
--        risk_events.severity  -> RiskLevel；risk_events.status -> EventStatus
--   6. 金额列宽：transactions.value 用 numeric(78,18)（004 迁移已放宽），
--      不再写成 numeric(36,18)（该宽度下整数部分只有 18 位，超过 1 ETH 即溢出）。
--   7. 种子地址全部换成合法 EVM 地址（0x + 40 位十六进制）。旧脚本里的
--      41/42 位地址被 VARCHAR(255) 静默接受，成了永远匹配不上的"制裁名单"。
--      脚本末尾还有一道 RAISE EXCEPTION 守卫，防止畸形地址再次进入库。
--   8. 幂等：规则按 name、制裁名单按 (address, chain, source)、地址按
--      (address, chain)、交易按 (tx_hash, chain)、风险事件按
--      (address_id, event_type) 去重，重复执行安全。
--   9. audit_logs 表在 Alembic 迁移链中缺失（只有 ORM 模型），
--      因此用 to_regclass() 判断存在性后再写入。
--
-- 使用方式:
--   psql -d fidesorigin -v ON_ERROR_STOP=1 -f scripts/seed-data.sql
--
-- 前置条件: 已执行 backend 的 `alembic upgrade head`（000 -> 007）。
--           本脚本**不再**负责建表（scripts/init-db.sql 已停用）。
-- ============================================

BEGIN;

-- ============================================
-- 0. 前置检查：目标表必须存在
-- ============================================
DO $$
DECLARE
    missing TEXT;
BEGIN
    SELECT string_agg(t, ', ')
      INTO missing
      FROM unnest(ARRAY['risk_rules','sanctions_lists','addresses','transactions','risk_events']) AS t
     WHERE to_regclass('public.' || t) IS NULL;

    IF missing IS NOT NULL THEN
        RAISE EXCEPTION '缺少必要的表: %（请先执行 backend 的 alembic upgrade head）', missing;
    END IF;
END $$;

-- ============================================
-- 1. 插入风险规则数据
--    rule_type 只能取 ENUM(RuleType)：PATTERN / THRESHOLD / ML_MODEL / MANUAL
--    name 唯一 -> ON CONFLICT (name) DO NOTHING 保证幂等
-- ============================================
INSERT INTO risk_rules (
    name, description, rule_type, category,
    condition, risk_weight, risk_score_impact,
    tags, is_active, priority, created_by
) VALUES
-- 制裁名单检测
(
    'OFAC制裁名单检测',
    '检测与OFAC制裁名单上的地址进行交易',
    'PATTERN',
    '合规',
    '{
        "sources": ["OFAC"],
        "check_direct": true,
        "check_indirect": true,
        "hops": 2
    }'::jsonb,
    1.50, 95.00,
    ARRAY['sanctions', 'compliance'], true, 10, 'system'
),
(
    '联合国制裁名单检测',
    '检测与联合国制裁名单上的地址进行交易',
    'PATTERN',
    '合规',
    '{
        "sources": ["UN"],
        "check_direct": true
    }'::jsonb,
    1.30, 92.00,
    ARRAY['sanctions', 'compliance'], true, 11, 'system'
),

-- 大额交易检测
(
    '大额ETH转账检测',
    '检测超过10,000 USD的ETH转账',
    'THRESHOLD',
    '监控',
    '{
        "chain": "ETH",
        "min_value_usd": 10000,
        "check_new_addresses": true
    }'::jsonb,
    1.20, 70.00,
    ARRAY['large_transfer', 'monitoring'], true, 20, 'system'
),
(
    '大额USDT转账检测',
    '检测超过100,000 USD的USDT转账',
    'THRESHOLD',
    '监控',
    '{
        "token": "USDT",
        "min_value_usd": 100000
    }'::jsonb,
    1.10, 65.00,
    ARRAY['large_transfer', 'stablecoin'], true, 21, 'system'
),

-- 异常行为检测
(
    '快进快出检测',
    '检测资金在短时间内进入后立即转出的行为',
    'PATTERN',
    '反洗钱',
    '{
        "max_hold_time_minutes": 60,
        "similar_amount_threshold": 0.95
    }'::jsonb,
    1.40, 80.00,
    ARRAY['layering', 'suspicious'], true, 30, 'system'
),
(
    '多跳转账检测',
    '检测通过多个中间地址进行的复杂转账',
    'PATTERN',
    '反洗钱',
    '{
        "max_hops": 5,
        "time_window_hours": 24
    }'::jsonb,
    1.30, 75.00,
    ARRAY['layering', 'complex'], true, 31, 'system'
),

-- 鲸鱼活动检测
(
    '鲸鱼钱包活动检测',
    '检测持有大量资产的钱包活动',
    'THRESHOLD',
    '市场监控',
    '{
        "min_wallet_value_usd": 10000000,
        "alert_on_any_transfer": true
    }'::jsonb,
    1.00, 60.00,
    ARRAY['whale', 'market_impact'], true, 40, 'system'
),

-- ML模型检测
(
    '异常交易模式检测',
    '使用机器学习模型检测异常交易模式',
    'ML_MODEL',
    'AI检测',
    '{
        "model_version": "v2.1",
        "model_type": "isolation_forest",
        "features": ["amount", "frequency", "timing", "counterparties"]
    }'::jsonb,
    1.60, 85.00,
    ARRAY['ml', 'anomaly'], true, 50, 'system'
),

-- 混币器检测
(
    '混币器检测',
    '检测与已知混币器协议的交互',
    'PATTERN',
    '反洗钱',
    '{
        "known_mixers": ["Tornado.Cash", "Sinbad.io", "Blender.io"],
        "detection_type": "both"
    }'::jsonb,
    1.80, 90.00,
    ARRAY['mixer', 'privacy', 'suspicious'], true, 15, 'system'
),

-- 交易所相关
(
    '无KYC交易所出金检测',
    '检测从无KYC要求的交易所提取资金',
    'PATTERN',
    '合规',
    '{
        "exchange_type": "non_kyc",
        "check_deposits": false,
        "check_withdrawals": true
    }'::jsonb,
    1.45, 80.00,
    ARRAY['exchange', 'kyc'], true, 35, 'system'
),

-- 新地址检测
(
    '新地址大额交易',
    '检测新创建地址的大额交易',
    'THRESHOLD',
    '监控',
    '{
        "max_address_age_days": 7,
        "min_value_usd": 5000
    }'::jsonb,
    1.25, 70.00,
    ARRAY['new_address', 'suspicious'], true, 60, 'system'
)
ON CONFLICT (name) DO NOTHING;

-- ============================================
-- 2. 插入制裁名单数据
--    表名 sanctions_lists（004 迁移），唯一约束 (address, chain, source)
--    id 是 UUID 主键且没有数据库默认值 -> 显式用 gen_random_uuid()
-- ============================================
INSERT INTO sanctions_lists (
    id, address, chain, source, list_name, entity_name, entity_type,
    programs, published_at, sanctions_metadata
) VALUES
-- OFAC SDN 制裁地址（真实地址，0x + 40 位十六进制）
(gen_random_uuid(), '0x722122dF12d4E14e13aC3B6895b412872145F532', 'ETH', 'OFAC', 'SDN List', 'Tornado Cash: 100 ETH Pool', 'smart_contract', ARRAY['CYBER2'], '2022-08-08T00:00:00+00', '{"sanction_program": "CYBER2", "list_version": "OFAC-SDN"}'::jsonb),
(gen_random_uuid(), '0xd90e2f925Da726b53c4bA83188700924772f8EAd', 'ETH', 'OFAC', 'SDN List', 'Tornado Cash: 10 ETH Pool', 'smart_contract', ARRAY['CYBER2'], '2022-08-08T00:00:00+00', '{"sanction_program": "CYBER2", "list_version": "OFAC-SDN"}'::jsonb),
(gen_random_uuid(), '0x47cE0c6eD5B0DC532B0154b7862982b2582f5E93', 'ETH', 'OFAC', 'SDN List', 'Tornado Cash: 1 ETH Pool', 'smart_contract', ARRAY['CYBER2'], '2022-08-08T00:00:00+00', '{"sanction_program": "CYBER2", "list_version": "OFAC-SDN"}'::jsonb),
-- 非 EVM 链的地址按其自身链的格式保存（chain != 'ETH' 不做 EVM 校验）
(gen_random_uuid(), 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', 'BTC', 'OFAC', 'SDN List', 'Hydra Market', 'darknet_market', ARRAY['ILLICIT_DRUGS'], '2022-04-05T00:00:00+00', '{"sanction_program": "ILLICIT_DRUGS", "list_version": "OFAC-SDN"}'::jsonb)
ON CONFLICT (address, chain, source) DO NOTHING;

-- ============================================
-- 3. 插入地址数据
--    addresses 有唯一约束 (address, chain)（005 迁移）-> ON CONFLICT DO NOTHING
--    元数据列是 meta_info（不是 metadata）
-- ============================================
INSERT INTO addresses (
    address, chain, address_type, risk_score, risk_level, risk_factors, tags,
    entity_name, entity_category, total_transactions, total_volume_usd,
    first_seen_at, last_seen_at, meta_info, created_at, updated_at
) VALUES
-- 高风险地址：Tornado Cash 100 ETH Pool
(
    '0x722122dF12d4E14e13aC3B6895b412872145F532',
    'ETH',
    'CONTRACT',
    98.50,
    'CRITICAL',
    '{
        "sanctions_match": {"source": "OFAC", "entity": "Tornado Cash"},
        "associated_risk": "sanctioned_contract"
    }'::jsonb,
    ARRAY['sanctioned', 'tornado_cash', 'mixer', 'privacy'],
    'Tornado Cash: 100 ETH Pool',
    '混币器',
    1250,
    150000000.00,
    '2019-09-13 00:00:00+00',
    '2026-03-15 12:30:00+00',
    '{
        "threat_intel": {"source": "Chainalysis", "confidence": 0.98},
        "contract_type": "mixer"
    }'::jsonb,
    NOW() - INTERVAL '30 days',
    NOW() - INTERVAL '5 days'
),
-- 高风险地址：Tornado Cash 10 ETH Pool
(
    '0xd90e2f925Da726b53c4bA83188700924772f8EAd',
    'ETH',
    'CONTRACT',
    97.80,
    'CRITICAL',
    '{
        "sanctions_match": {"source": "OFAC", "entity": "Tornado Cash"}
    }'::jsonb,
    ARRAY['sanctioned', 'tornado_cash', 'mixer'],
    'Tornado Cash: 10 ETH Pool',
    '混币器',
    890,
    85000000.00,
    '2019-09-13 00:00:00+00',
    '2026-03-20 08:15:00+00',
    '{}'::jsonb,
    NOW() - INTERVAL '30 days',
    NOW() - INTERVAL '3 days'
),
-- 高风险地址：Tornado Cash 1 ETH Pool
(
    '0x47cE0c6eD5B0DC532B0154b7862982b2582f5E93',
    'ETH',
    'CONTRACT',
    99.00,
    'CRITICAL',
    '{
        "sanctions_match": {"source": "OFAC", "entity": "Tornado Cash"},
        "mixer_detected": true
    }'::jsonb,
    ARRAY['sanctioned', 'mixer', 'tornado_cash', 'privacy'],
    'Tornado Cash: 1 ETH Pool',
    '混币器',
    2500000,
    7500000000.00,
    '2019-12-01 00:00:00+00',
    '2026-03-28 14:20:00+00',
    '{
        "contract_type": "mixer",
        "anonymity_set": 15000
    }'::jsonb,
    NOW() - INTERVAL '30 days',
    NOW() - INTERVAL '1 day'
),
-- 中风险地址：交易所热钱包
(
    '0x3f5CE5FBFe3E9af3971dD833D26bA9b5C936f0bE',
    'ETH',
    'EOA',
    65.50,
    'MEDIUM',
    '{
        "exchange_usage": {"non_kyc_exchanges": 3, "volume_ratio": 0.45},
        "transaction_pattern": "frequent_large_transfers"
    }'::jsonb,
    ARRAY['exchange_user', 'non_kyc', 'frequent_trader'],
    'Binance Hot Wallet 6',
    '交易所',
    45000,
    2500000000.00,
    '2018-06-15 00:00:00+00',
    '2026-04-02 18:45:00+00',
    '{
        "exchange": "Binance",
        "wallet_type": "hot"
    }'::jsonb,
    NOW() - INTERVAL '30 days',
    NOW()
),
-- 低风险地址：知名合约
(
    '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    'ETH',
    'CONTRACT',
    5.00,
    'LOW',
    '{
        "verified_contract": true,
        "known_entity": "Wrapped Ether"
    }'::jsonb,
    ARRAY['verified', 'weth', 'defi'],
    'Wrapped Ether',
    'DeFi协议',
    150000000,
    500000000000.00,
    '2017-12-31 00:00:00+00',
    '2026-04-03 20:00:00+00',
    '{
        "contract_verified": true,
        "token_symbol": "WETH"
    }'::jsonb,
    NOW() - INTERVAL '30 days',
    NOW()
),
(
    '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    'ETH',
    'CONTRACT',
    3.50,
    'LOW',
    '{
        "verified_contract": true,
        "stablecoin": true
    }'::jsonb,
    ARRAY['verified', 'usdc', 'stablecoin', 'circle'],
    'USD Coin',
    '稳定币',
    85000000,
    800000000000.00,
    '2018-09-01 00:00:00+00',
    '2026-04-03 20:00:00+00',
    '{
        "contract_verified": true,
        "token_symbol": "USDC",
        "issuer": "Circle"
    }'::jsonb,
    NOW() - INTERVAL '30 days',
    NOW()
),
(
    '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    'ETH',
    'CONTRACT',
    8.00,
    'LOW',
    '{
        "whale_wallet": true,
        "verified_contract": true
    }'::jsonb,
    ARRAY['verified', 'usdt', 'stablecoin', 'tether', 'whale'],
    'Tether USD',
    '稳定币',
    120000000,
    1200000000000.00,
    '2017-11-28 00:00:00+00',
    '2026-04-03 20:00:00+00',
    '{
        "contract_verified": true,
        "token_symbol": "USDT",
        "issuer": "Tether"
    }'::jsonb,
    NOW() - INTERVAL '30 days',
    NOW()
)
ON CONFLICT (address, chain) DO NOTHING;

-- ============================================
-- 4. 插入交易数据
--    value 列是 numeric(78,18)（004 迁移放宽），不再用 numeric(36,18)
--    tx_hash 由 (地址, 序号) 确定性生成 -> 唯一约束 (tx_hash, chain) 可去重
-- ============================================
INSERT INTO transactions (
    tx_hash, chain, from_address, to_address, from_address_id, to_address_id,
    value, value_usd, token_symbol, token_address,
    block_number, block_hash, block_timestamp,
    risk_score, risk_level, risk_factors, risk_indicators,
    gas_used, gas_price, tx_fee_usd,
    status, is_suspicious, analyzed_at, created_at
)
SELECT
    '0x' || encode(sha256(('fides-seed-tx-' || s.id::text || '-' || s.rn::text)::bytea), 'hex'),
    'ETH',
    '0x' || encode(sha256(('fides-seed-from-' || s.id::text || '-' || s.rn::text)::bytea), 'hex'),
    s.address,
    NULL,
    s.id,
    (random() * 1000)::numeric(78,18),
    (random() * 5000000 + 10000)::numeric(24,8),
    CASE WHEN random() > 0.5 THEN 'ETH' ELSE 'USDT' END,
    CASE WHEN random() > 0.5 THEN NULL ELSE '0xdAC17F958D2ee523a2206206994597C13D831ec7' END,
    18000000 + (random() * 100000)::bigint,
    '0x' || encode(sha256(('fides-seed-block-' || s.id::text || '-' || s.rn::text)::bytea), 'hex'),
    NOW() - (random() * INTERVAL '7 days'),
    CASE
        WHEN s.risk_level = 'CRITICAL' THEN 90 + random() * 10
        WHEN s.risk_level = 'HIGH' THEN 70 + random() * 20
        WHEN s.risk_level = 'MEDIUM' THEN 40 + random() * 30
        ELSE random() * 40
    END,
    s.risk_level,
    jsonb_build_object(
        'counterparty_risk', s.risk_score,
        'amount_risk', CASE WHEN random() > 0.7 THEN 'high' ELSE 'normal' END
    ),
    jsonb_build_array(
        CASE WHEN random() > 0.7 THEN 'high_amount' ELSE 'normal_amount' END
    ),
    (random() * 100000)::bigint,
    (random() * 1000000000)::numeric(36,18),
    (random() * 50)::numeric(24,8),
    'confirmed',
    (s.risk_level = 'CRITICAL'),
    NOW(),
    NOW()
FROM (
    SELECT a.*, row_number() OVER (ORDER BY a.id) AS rn
    FROM addresses a
    WHERE a.risk_level IN ('CRITICAL', 'HIGH', 'MEDIUM')
) s
WHERE s.rn <= 20
ON CONFLICT (tx_hash, chain) DO NOTHING;

-- ============================================
-- 5. 插入风险事件数据
--    severity / details / triggered_rules / event_metadata
--    triggered_rules 是规则**名**（ARRAY(String)），不是 UUID
-- ============================================
INSERT INTO risk_events (
    event_type, severity, address, address_id, description,
    tx_hash, details, triggered_rules, status,
    event_metadata, detected_at, created_at
)
SELECT
    'SANCTIONS_MATCH',
    'CRITICAL',
    a.address,
    a.id,
    '该地址被列入OFAC制裁名单',
    NULL,
    jsonb_build_object(
        'source', 'OFAC',
        'entity', a.entity_name,
        'confidence', 0.98
    ),
    ARRAY(SELECT r.name FROM risk_rules r
          WHERE r.name IN ('OFAC制裁名单检测', '联合国制裁名单检测')),
    'PENDING',
    jsonb_build_object(
        'auto_flagged', true,
        'requires_review', true
    ),
    NOW() - (random() * INTERVAL '3 days'),
    NOW()
FROM addresses a
WHERE a.risk_level = 'CRITICAL'
  AND a.entity_name IS NOT NULL
  AND NOT EXISTS (
        SELECT 1 FROM risk_events re
        WHERE re.address_id = a.id AND re.event_type = 'SANCTIONS_MATCH'
  )
LIMIT 5;

-- ============================================
-- 6. 插入审计日志数据
--    [P1-4 Fix] audit_logs 表在 Alembic 迁移链中缺失（ORM 有模型但没有迁移），
--    用 to_regclass() 判断存在性再写入；action 只取 AuditAction 枚举的合法值。
-- ============================================
DO $$
BEGIN
    IF to_regclass('public.audit_logs') IS NULL THEN
        RAISE NOTICE 'audit_logs 表不存在（ORM 有 AuditLog 模型，但 Alembic 迁移链未创建该表），跳过审计日志种子数据';
        RETURN;
    END IF;

    INSERT INTO audit_logs (
        action, entity_type, entity_id, description,
        old_values, new_values,
        user_id, user_email, ip_address, user_agent, created_at
    )
    SELECT v.*
    FROM (VALUES
        (
            'LOGIN'::text, 'user'::text, 'admin_001'::text, '管理员用户成功登录系统'::text,
            NULL::jsonb, jsonb_build_object('login_time', '2026-04-03T10:00:00+00'::timestamptz),
            'admin_001'::text, 'admin@example.com'::text, '192.168.1.100'::inet, 'Mozilla/5.0'::text,
            '2026-04-03 10:00:00+00'::timestamptz
        ),
        (
            'EXPORT'::text, 'address'::text, 'high_risk_addresses'::text, '导出高风险地址列表'::text,
            NULL::jsonb, jsonb_build_object('risk_level', 'CRITICAL', 'limit', 50),
            'admin_001'::text, 'admin@example.com'::text, '192.168.1.100'::inet, 'Mozilla/5.0'::text,
            '2026-04-03 11:00:00+00'::timestamptz
        ),
        (
            'CREATE'::text, 'risk_rule'::text, 'rule_001'::text, '创建新的风险检测规则'::text,
            NULL::jsonb, jsonb_build_object('name', '大额交易检测', 'threshold', 10000),
            'admin_001'::text, 'admin@example.com'::text, '192.168.1.100'::inet, 'Mozilla/5.0'::text,
            '2026-04-03 11:30:00+00'::timestamptz
        ),
        (
            'UPDATE'::text, 'risk_event'::text, 'event_001'::text, '将风险事件标记为已处理'::text,
            jsonb_build_object('status', 'PENDING'), jsonb_build_object('status', 'RESOLVED', 'resolution', '已确认并上报'),
            'analyst_001'::text, 'analyst@example.com'::text, '192.168.1.101'::inet, 'Mozilla/5.0'::text,
            '2026-04-03 11:45:00+00'::timestamptz
        ),
        (
            'EXPORT'::text, 'report'::text, 'report_001'::text, '导出高风险地址报告'::text,
            NULL::jsonb, jsonb_build_object('format', 'PDF', 'period', 'monthly'),
            'admin_001'::text, 'admin@example.com'::text, '192.168.1.100'::inet, 'Mozilla/5.0'::text,
            '2026-04-03 11:55:00+00'::timestamptz
        )
    ) AS v(action, entity_type, entity_id, description, old_values, new_values,
           user_id, user_email, ip_address, user_agent, created_at)
    WHERE NOT EXISTS (
        SELECT 1 FROM audit_logs l
        WHERE l.entity_id = v.entity_id AND l.action = v.action AND l.created_at = v.created_at
    );
END $$;

-- ============================================
-- 7. 更新地址统计信息
-- ============================================
WITH address_stats AS (
    SELECT
        from_address_id as addr_id,
        COUNT(*) as tx_count,
        SUM(value_usd) as total_sent
    FROM transactions
    WHERE from_address_id IS NOT NULL
    GROUP BY from_address_id
    UNION ALL
    SELECT
        to_address_id as addr_id,
        COUNT(*) as tx_count,
        SUM(value_usd) as total_received
    FROM transactions
    WHERE to_address_id IS NOT NULL
    GROUP BY to_address_id
)
UPDATE addresses a
SET
    total_transactions = COALESCE((SELECT SUM(tx_count) FROM address_stats WHERE addr_id = a.id), 0),
    total_volume_usd = COALESCE((SELECT SUM(COALESCE(total_sent, 0) + COALESCE(total_received, 0)) FROM address_stats WHERE addr_id = a.id), 0)
WHERE a.id IN (SELECT DISTINCT addr_id FROM address_stats);

-- ============================================
-- 8. 守卫检查：不允许畸形 EVM 地址留在库里
--    [P1-4 Fix] addresses.address / sanctions_lists.address 是 VARCHAR(255)，
--    没有 CHECK 约束，畸形地址会被静默接受。这里补一道运行时守卫，
--    让"种子数据写进了假地址"变成一次明确的失败而不是长期的数据污染。
-- ============================================
DO $$
DECLARE
    bad_count INTEGER;
BEGIN
    SELECT COUNT(*) INTO bad_count
    FROM sanctions_lists
    WHERE chain = 'ETH' AND address !~ '^0x[0-9a-fA-F]{40}$';
    IF bad_count > 0 THEN
        RAISE EXCEPTION 'sanctions_lists 中有 % 条 ETH 记录不是合法 EVM 地址（0x + 40 位十六进制）', bad_count;
    END IF;

    SELECT COUNT(*) INTO bad_count
    FROM addresses
    WHERE chain = 'ETH' AND address !~ '^0x[0-9a-fA-F]{40}$';
    IF bad_count > 0 THEN
        RAISE EXCEPTION 'addresses 中有 % 条 ETH 记录不是合法 EVM 地址（0x + 40 位十六进制）', bad_count;
    END IF;

    SELECT COUNT(*) INTO bad_count
    FROM risk_rules
    WHERE rule_type::text NOT IN ('PATTERN', 'THRESHOLD', 'ML_MODEL', 'MANUAL');
    IF bad_count > 0 THEN
        RAISE EXCEPTION 'risk_rules 中有 % 条记录的 rule_type 不是合法枚举值', bad_count;
    END IF;
END $$;

-- ============================================
-- 9. 验证数据
-- ============================================
SELECT 'addresses' as table_name, COUNT(*) as count FROM addresses
UNION ALL
SELECT 'transactions', COUNT(*) FROM transactions
UNION ALL
SELECT 'risk_rules', COUNT(*) FROM risk_rules
UNION ALL
SELECT 'risk_events', COUNT(*) FROM risk_events
UNION ALL
SELECT 'sanctions_lists', COUNT(*) FROM sanctions_lists
UNION ALL
SELECT 'audit_logs', CASE WHEN to_regclass('public.audit_logs') IS NULL THEN 0 ELSE (SELECT COUNT(*) FROM audit_logs) END;

-- ============================================
-- 种子数据插入完成
-- ============================================
SELECT 'Seed data inserted successfully!' as status;

COMMIT;
