#!/usr/bin/env node
/**
 * [FIX 2026-12-08 P1] 迁移集 vs schema 一致性校验
 *
 * 为什么需要（审查 P1-2）：
 *   prisma/migrations/20260401074407_init 只建了 3 张表（risk_addresses / sync_logs /
 *   data_source_configs），而 schema.prisma 里有 7 个模型（外加隐式多对多连接表），
 *   于是 `prisma migrate deploy` 建出来的库缺 5/7 个模型 —— 死信队列、备份登记、
 *   变更审计三条路径在新部署的库里全是 P2021 table does not exist。
 *   迁移漂移必须【在 CI 里就红】，而不是等到生产库才发现。
 *
 * 本脚本做三类检查：
 *   1) 静态：PostgreSQL 副本 schema 与 canonical schema 的模型定义必须完全一致
 *      （仅 datasource 块不同）—— 两份 schema 漂移 = 两种 provider 建出不同的库；
 *   2) 静态：两套迁移 SQL 必须覆盖 schema 里的【每一个】模型表（含隐式多对多连接表）；
 *   3) 动态：SQLite 迁移集 vs schema 的真实漂移检查
 *      （prisma migrate diff --from-migrations --to-schema，用影子库重放迁移）；
 *      PostgreSQL 的同类检查需要一个可用的 PostgreSQL 影子库 —— 设置环境变量
 *      MIGRATION_SHADOW_DATABASE_URL 后一并执行，未设置时明确跳过（不静默通过）。
 *
 * 退出码：0 = 全部通过；1 = 存在漂移/缺失。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SQLITE_SCHEMA = path.join(ROOT, 'prisma', 'schema.prisma');
const SQLITE_MIGRATIONS = path.join(ROOT, 'prisma', 'migrations');
const PG_SCHEMA = path.join(ROOT, 'prisma', 'postgres', 'schema.prisma');
const PG_MIGRATIONS = path.join(ROOT, 'prisma', 'postgres', 'migrations');

const failures = [];

function prismaCli() {
  const cli = path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js');
  return fs.existsSync(cli) ? cli : null;
}

function runPrisma(args, env) {
  const cli = prismaCli();
  if (!cli) {
    failures.push('本地找不到 prisma CLI（node_modules/prisma/build/index.js）—— 请先 npm install');
    return { ok: false, stdout: '', stderr: '' };
  }
  const res = spawnSync(process.execPath, [cli].concat(args), {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return { ok: res.status === 0, stdout: res.stdout || '', stderr: res.stderr || '' };
}

/** 去掉注释行与 provider 声明后的 schema 主体（用于比对两份 schema 的模型定义） */
function normalizeSchema(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('//'))
    .filter((l) => !/^provider\s*=/.test(l))
    .join('\n');
}

/** 从 schema 文本里解析出该 schema 需要的物理表名（含隐式多对多连接表） */
function expectedTables(schemaText) {
  const tables = new Set();
  const models = [];
  const re = /model\s+(\w+)\s*\{([\s\S]*?)\n\}/g;
  let m;
  while ((m = re.exec(schemaText)) !== null) {
    models.push({ name: m[1], body: m[2] });
  }
  const modelNames = new Set(models.map((x) => x.name));
  // 字段行形如 `  name Type` / `  name Type[]` / `  name Type? @relation(...)`
  const fieldsOf = (model) => model.body.split(/\r?\n/).map((l) => {
    const fm = l.match(/^\s*(\w+)\s+([A-Z]\w*)(\[\]|\?)?(\s|$)/);
    return fm ? { name: fm[1], type: fm[2], isList: fm[3] === '[]' } : null;
  }).filter(Boolean);

  for (const model of models) {
    const mapMatch = model.body.match(/@@map\(\"([^\"]+)\"\)/);
    tables.add(mapMatch ? mapMatch[1] : model.name);

    // 关系字段：类型是另一个 model
    for (const f of fieldsOf(model)) {
      if (!modelNames.has(f.type)) continue;
      if (!f.isList) continue; // 单值关系 = 1-n（外键在对方表上），不产生连接表
      const other = models.find((x) => x.name === f.type);
      // 对方存在指向本 model 的【单值】关系字段 → 显式 1-n，无隐式连接表
      const hasScalarBack = fieldsOf(other).some((g) => g.type === model.name && !g.isList);
      if (hasScalarBack) continue;
      // 隐式多对多 → 连接表名按模型名排序：_AtoB
      const names = [model.name, f.type].sort();
      tables.add('_' + names[0] + 'To' + names[1]);
    }
  }
  return Array.from(tables).sort();
}

function migrationSqlText(dir) {
  if (!fs.existsSync(dir)) return '';
  return fs.readdirSync(dir)
    .filter((d) => fs.existsSync(path.join(dir, d, 'migration.sql')))
    .map((d) => fs.readFileSync(path.join(dir, d, 'migration.sql'), 'utf8'))
    .join('\n');
}

/** 检查 1：两份 schema 的模型定义一致 */
function checkSchemaTwins() {
  if (!fs.existsSync(PG_SCHEMA)) {
    failures.push('缺少 prisma/postgres/schema.prisma（生产 PostgreSQL schema 副本）');
    return;
  }
  const a = normalizeSchema(fs.readFileSync(SQLITE_SCHEMA, 'utf8'));
  const b = normalizeSchema(fs.readFileSync(PG_SCHEMA, 'utf8'));
  if (a !== b) {
    const al = a.split('\n');
    const bl = b.split('\n');
    const diffs = [];
    for (let i = 0; i < Math.max(al.length, bl.length); i++) {
      if (al[i] !== bl[i]) diffs.push('  line ' + (i + 1) + ': sqlite=' + JSON.stringify(al[i]) + ' postgres=' + JSON.stringify(bl[i]));
    }
    failures.push('prisma/schema.prisma 与 prisma/postgres/schema.prisma 的模型定义不一致：\n' + diffs.slice(0, 10).join('\n'));
    return;
  }
  console.log('✅ [1/4] SQLite / PostgreSQL 两份 schema 的模型定义一致');
}

/** 检查 2：两套迁移 SQL 覆盖 schema 的全部模型表 */
function checkTablesCovered() {
  const targets = [
    { name: 'sqlite', schema: SQLITE_SCHEMA, migrations: SQLITE_MIGRATIONS },
    { name: 'postgres', schema: PG_SCHEMA, migrations: PG_MIGRATIONS },
  ];
  for (const t of targets) {
    if (!fs.existsSync(t.schema)) {
      failures.push('缺少 schema：' + t.schema);
      continue;
    }
    const sql = migrationSqlText(t.migrations);
    if (!sql.trim()) {
      failures.push(t.name + ' 迁移集为空或缺失：' + t.migrations);
      continue;
    }
    const missing = expectedTables(fs.readFileSync(t.schema, 'utf8')).filter((tbl) => {
      return sql.indexOf('CREATE TABLE \"' + tbl + '\"') === -1 && sql.indexOf('CREATE TABLE ' + tbl) === -1;
    });
    if (missing.length) {
      failures.push(t.name + ' 迁移集缺少模型表：' + missing.join(', '));
    } else {
      console.log('✅ [2/4] ' + t.name + ' 迁移集覆盖全部模型表');
    }
  }
}

/** 检查 3：SQLite 迁移集 vs schema 的真实漂移（影子库重放） */
function checkSqliteDrift() {
  const res = runPrisma([
    'migrate', 'diff',
    '--from-migrations', SQLITE_MIGRATIONS,
    '--to-schema', SQLITE_SCHEMA,
    '--exit-code',
  ], { DATABASE_URL: 'file::memory:', MIGRATION_SHADOW_DATABASE_URL: '' });
  if (!res.ok) {
    failures.push('SQLite 迁移集与 schema.prisma 存在漂移（prisma migrate diff 报差异）');
    return;
  }
  console.log('✅ [3/4] SQLite 迁移集与 schema.prisma 无漂移');
}

/** 检查 4：PostgreSQL 迁移集 vs schema 的真实漂移（需要可用的影子库） */
function checkPostgresDrift() {
  const shadow = process.env.MIGRATION_SHADOW_DATABASE_URL;
  if (!shadow) {
    console.log('⏭️  [4/4] 未设置 MIGRATION_SHADOW_DATABASE_URL —— 跳过 PostgreSQL 影子库漂移检查');
    console.log('        （静态表覆盖检查已在 [2/4] 完成；要跑动态检查请提供 PostgreSQL 影子库 URL）');
    return;
  }
  if (!/^postgres(ql)?:\/\//.test(shadow) || shadow === process.env.DATABASE_URL) {
    failures.push('Use a separate, disposable PostgreSQL shadow database');
    return;
  }
  const res = runPrisma([
    'migrate', 'diff',
    '--from-migrations', PG_MIGRATIONS,
    '--to-schema', PG_SCHEMA,
    '--exit-code',
  ], { DATABASE_URL: 'postgresql://127.0.0.1:1/unused', MIGRATION_SHADOW_DATABASE_URL: shadow });
  if (!res.ok) {
    failures.push('PostgreSQL 迁移集与 prisma/postgres/schema.prisma 存在漂移');
    return;
  }
  console.log('✅ [4/4] PostgreSQL 迁移集与 schema 无漂移');
}

checkSchemaTwins();
checkTablesCovered();
checkSqliteDrift();
checkPostgresDrift();

if (failures.length) {
  console.error('');
  console.error('❌ 迁移一致性校验失败：');
  for (const f of failures) console.error('   - ' + f);
  process.exit(1);
}

console.log('');
console.log('✅ 迁移一致性校验全部通过');
