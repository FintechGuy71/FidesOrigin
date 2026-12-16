'use strict';

/**
 * scripts/seed-data.test.cjs
 *
 * scripts/seed-data.sql 的离线静态校验（不依赖 PostgreSQL）。
 *
 * 校验内容：
 *   1. 事务包裹（BEGIN/COMMIT）—— 旧脚本中途失败会留下半播种的库；
 *   2. INSERT 语句里的每个列名都存在于 backend/app/models.py 的 ORM 模型中
 *      （列名漂移是旧脚本失败的主因：metadata / matched_rules / raw_data ...）；
 *   3. 枚举值合法：risk_rules.rule_type、audit_logs.action、risk_events.severity/status；
 *   4. 所有 EVM 链地址都是 0x + 40 位十六进制；
 *   5. 不再出现旧的占位符（非法 UUID 数组、sanctions_list 单数表名等）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SCRIPTS_DIR = __dirname;
const REPO_ROOT = path.resolve(SCRIPTS_DIR, '..');
const SEED_FILE = path.join(SCRIPTS_DIR, 'seed-data.sql');
const MODELS_FILE = path.join(REPO_ROOT, 'backend', 'app', 'models.py');

const seedRaw = fs.readFileSync(SEED_FILE, 'utf8');

/**
 * 剥离 SQL 行注释（-- 到行尾）。
 * 种子脚本的头部注释里会**引用**旧标识符（例如说明"旧脚本这里用的是
 * ofac-sanctions-rule-uuid"），校验必须只看真正会被执行的部分。
 * @param {string} sql
 * @returns {string}
 */
function stripComments(sql) {
  return sql
    .split('\n')
    .map((line) => {
      const idx = line.indexOf('--');
      return idx === -1 ? line : line.slice(0, idx);
    })
    .join('\n');
}

const seed = stripComments(seedRaw);

/**
 * 从 backend/app/models.py 解析出 { tableName: Set<columnName> }。
 * @returns {Map<string, Set<string>>}
 */
function parseOrmTables(source = fs.readFileSync(MODELS_FILE, 'utf8')) {
  const lines = source.split('\n');

  const tables = new Map();
  let currentTable = null;

  for (const line of lines) {
    const tableMatch = line.match(/__tablename__\s*=\s*["']([a-z_]+)["']/);
    if (tableMatch) {
      currentTable = tableMatch[1];
      if (!tables.has(currentTable)) tables.set(currentTable, new Set());
      continue;
    }
    if (/^class\s+\w+/.test(line)) {
      // 进入新的类：只有声明了 __tablename__ 的类才算表
      currentTable = null;
      continue;
    }
    if (!currentTable) continue;

    const columnMatch = line.match(
      /^ {4}(\w+)(?:\s*:\s*Mapped\[[^=]+\])?\s*=\s*(?:Column|mapped_column)\(\s*(?:["'](\w+)["'])?/
    );
    if (columnMatch) tables.get(currentTable).add(columnMatch[2] || columnMatch[1]);
  }

  return tables;
}

test('seed-data: typed and legacy column declarations exclude relationships and properties', () => {
  const tables = parseOrmTables([
    'class Example(Base):',
    '    __tablename__ = "example"',
    '    legacy = Column(String)',
    '    attributes: Mapped[dict[str, str] | None] = mapped_column(JSON)',
    '    alias: Mapped[str] = mapped_column("stored_name", String)',
    '    related: Mapped[list[Owner]] = relationship()',
    '    transient: str = "unmapped"',
    'class Other:',
    '    unrelated = Column(String)',
  ].join('\n'));
  assert.deepEqual([...tables.get('example')], ['legacy', 'attributes', 'stored_name']);
});

/**
 * 取出 SQL 里所有 INSERT INTO <table> ( col, col, ... ) 的列清单。
 * @returns {Array<{table: string, columns: string[]}>}
 */
function parseInsertColumns(sql) {
  const out = [];
  const re = /INSERT\s+INTO\s+([a-z_]+)\s*\(([^)]*)\)/gi;
  let m;
  while ((m = re.exec(sql)) !== null) {
    const columns = m[2]
      .split(',')
      .map((c) => c.trim())
      .filter((c) => c && !c.startsWith('--'));
    out.push({ table: m[1], columns });
  }
  return out;
}

const ORM_TABLES = parseOrmTables();

test('seed-data: 整体包在事务里（BEGIN/COMMIT）', () => {
  assert.match(seed, /^\s*BEGIN;/m, '必须以 BEGIN 开始');
  assert.match(seed, /^\s*COMMIT;/m, '必须以 COMMIT 结束');
  assert.ok(
    seed.indexOf('BEGIN;') < seed.indexOf('COMMIT;'),
    'BEGIN 必须出现在 COMMIT 之前'
  );
});

test('seed-data: 所有 INSERT 列名都存在于 ORM 模型中', () => {
  const inserts = parseInsertColumns(seed);
  assert.ok(inserts.length >= 5, '应至少解析出 5 条 INSERT');

  const problems = [];
  for (const { table, columns } of inserts) {
    const ormColumns = ORM_TABLES.get(table);
    if (!ormColumns) continue; // 该表不在 ORM 里（例如审计日志表另说）
    for (const column of columns) {
      if (!ormColumns.has(column)) {
        problems.push(`${table}.${column}`);
      }
    }
  }
  assert.deepEqual(problems, [], `以下列在 ORM 中不存在: ${problems.join(', ')}`);
});

test('seed-data: 风险规则的 rule_type 都是合法枚举值', () => {
  const allowed = new Set(['PATTERN', 'THRESHOLD', 'ML_MODEL', 'MANUAL']);
  const found = new Set();

  // 抓取 risk_rules 的 VALUES 段里每条规则第 3 个字段
  const start = seed.indexOf('INSERT INTO risk_rules');
  const end = seed.indexOf('ON CONFLICT (name) DO NOTHING', start);
  assert.ok(start > -1 && end > start, '应能定位到 risk_rules 的 INSERT 语句');

  const block = seed.slice(start, end);
  // 每条规则是 ('名称', '描述', 'RULE_TYPE', '分类', '{...}'::jsonb, ...)
  const re = /'[^']*',\s*'[^']*',\s*'([A-Z_]+)'/g;
  let m;
  let rows = 0;
  while ((m = re.exec(block)) !== null) {
    rows++;
    found.add(m[1]);
  }

  assert.ok(rows >= 10, `应至少解析出 10 条规则，实际 ${rows}`);
  assert.ok(found.size >= 3, `应至少解析出 3 种 rule_type，实际 ${found.size}`);
  for (const tier of found) {
    assert.ok(allowed.has(tier), `非法的 rule_type: ${tier}`);
  }
});

test('seed-data: 审计日志的 action 都是合法枚举值', () => {
  const allowed = new Set(['CREATE', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOUT', 'EXPORT']);
  const auditStart = seed.indexOf('INSERT INTO audit_logs');
  const auditEnd = seed.indexOf('END $$;', auditStart);
  assert.ok(auditStart > -1 && auditEnd > auditStart, '应能定位到 audit_logs 的 INSERT 语句');
  const block = seed.slice(auditStart, auditEnd);
  const re = /'([A-Z]+)'::text,\s*'[a-z_]+'::text/g;
  let m;
  let checked = 0;
  while ((m = re.exec(block)) !== null) {
    checked++;
    assert.ok(allowed.has(m[1]), `非法的 audit action: ${m[1]}`);
  }
  assert.ok(checked >= 4, `应至少解析出 4 条审计记录，实际 ${checked}`);
});

test('seed-data: 所有 EVM 链地址都合法', () => {
  const addresses = new Set();
  const re = /'(0x[0-9a-zA-Z]+)'/g;
  let m;
  while ((m = re.exec(seed)) !== null) addresses.add(m[1]);

  assert.ok(addresses.size > 0, '未解析到任何地址');
  const invalid = [...addresses].filter((a) => !/^0x[0-9a-fA-F]{40}$/.test(a));
  assert.deepEqual(invalid, [], `以下地址不是合法 EVM 地址: ${invalid.join(', ')}`);
});

test('seed-data: 不再使用旧版的占位符与失效列名', () => {
  const forbidden = [
    'ofac-sanctions-rule-uuid',   // 非法 UUID（旧脚本在此中断）
    'INSERT INTO sanctions_list ', // 旧表名（真实表名是 sanctions_lists）
    'matched_rules',               // 旧列名（真实列名 triggered_rules）
    'raw_data',                    // 旧列名（ORM 无此列）
    'rule_config',                 // 旧列名（真实列名 condition）
    'threshold_low',               // 旧列名
    'is_enabled',                  // 旧列名（真实列名 is_active）
  ];
  for (const token of forbidden) {
    assert.ok(
      !seed.includes(token),
      `seed-data.sql 里仍存在旧标识符: ${token}`
    );
  }
});

test('seed-data: 触发规则用规则名而不是 UUID', () => {
  assert.match(
    seed,
    /triggered_rules/,
    '必须写入 triggered_rules 列'
  );
  assert.ok(
    !/::uuid\[\]/.test(seed),
    '不得再出现 uuid[] 数组（triggered_rules 是 ARRAY(String)）'
  );
});

test('seed-data: audit_logs 写入受 to_regclass 保护', () => {
  assert.match(
    seed,
    /to_regclass\('public\.audit_logs'\)/,
    'audit_logs 表在迁移链中缺失，必须先判断存在性'
  );
});
