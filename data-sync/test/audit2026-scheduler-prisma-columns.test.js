// Regression: scheduler.js used RiskAddress columns that do not exist in schema.prisma.
// Every prisma call failed client-side validation, so the whole DB write path wrote 0 rows
// and the internal-DB read always threw — while the mocked test suite stayed green.
//
// This test uses a fake prisma that validates payloads against the REAL Prisma DMMF,
// so any column-name drift fails here instead of in production.
'use strict';

const test_ = require('node:test');
const assert = require('node:assert');

const { Prisma } = require('C:/Users/wesleyyang/Documents/MiniMax/FidesOrigin/data-sync/node_modules/.prisma/client');
const { fetchFromInternalDB, syncToDatabase } = require('../src/scheduler');

const model = Prisma.dmmf.datamodel.models.find((m) => m.name === 'RiskAddress');
const SCALARS = new Set(
  model.fields.filter((f) => f.kind === 'scalar' || f.kind === 'enum').map((f) => f.name)
);

function assertKeys(obj, op) {
  for (const k of Object.keys(obj || {})) {
    if (!SCALARS.has(k)) {
      const err = new Error(
        'Invalid `prisma.riskAddress.' + op + '()` invocation: Unknown arg `' + k + '`'
      );
      err.name = 'PrismaClientValidationError';
      throw err;
    }
  }
}

function makePrisma() {
  const rows = new Map();
  return {
    rows,
    riskAddress: {
      async findUnique({ where }) {
        assertKeys(where, 'findUnique');
        const r = rows.get(where.address);
        return r ? { ...r } : null;
      },
      async findMany(args = {}) {
        assertKeys(args.select, 'findMany');
        assertKeys(args.where, 'findMany');
        return [...rows.values()].map((r) => ({ ...r }));
      },
      async create({ data }) {
        assertKeys(data, 'create');
        if (rows.has(data.address)) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const row = {
          id: 'id-' + rows.size,
          createdAt: new Date(),
          updatedAt: new Date(),
          syncedAt: null,
          ...data,
        };
        rows.set(data.address, row);
        return { ...row };
      },
      async update({ where, data }) {
        assertKeys(where, 'update');
        assertKeys(data, 'update');
        const r = rows.get(where.address);
        if (!r) throw new Error('record not found');
        const merged = { ...r, ...data };
        rows.set(where.address, merged);
        return { ...merged };
      },
    },
  };
}

const ADDR_A = '0x1111111111111111111111111111111111111111';
const ADDR_B = '0x2222222222222222222222222222222222222222';

test_('负向对照：旧实现的列名会被 DMMF 校验拦下（证明本测试有牙齿）', () => {
  assert.throws(
    () => assertKeys({ tag: 'HIGH', source: 'OFAC', description: 'x', status: 'ACTIVE' }, 'upsert'),
    /Unknown arg/,
  );
  for (const good of ['address', 'chain', 'category', 'label', 'riskScore', 'tags', 'sources', 'metadata', 'syncedToChain']) {
    assert.ok(SCALARS.has(good), good + ' 必须是 RiskAddress 的真实列');
  }
});

test_('syncToDatabase 用真实列写入，且 COMMUNITY 归一化为词表内的 Community', async () => {
  const prisma = makePrisma();
  const written = await syncToDatabase(
    [
      { address: ADDR_A, riskScore: 95, tag: 'SANCTIONS', category: 'BLACKLIST', source: 'OFAC_SDN', description: 'OFAC SDN: X' },
      { address: ADDR_B, riskScore: 50, tag: 'SCAM', category: 'BLACKLIST', source: 'COMMUNITY', description: 'community report' },
    ],
    prisma,
    null
  );

  assert.strictEqual(written, 2);
  assert.strictEqual(prisma.rows.size, 2);

  const a = prisma.rows.get(ADDR_A);
  assert.strictEqual(a.chain, 'ethereum');
  assert.strictEqual(a.label, 'CRITICAL');
  assert.strictEqual(a.syncedToChain, false);
  const aTags = JSON.parse(a.tags);
  const aSources = JSON.parse(a.sources);
  assert.deepStrictEqual(aSources, ['OFAC_SDN']);
  assert.ok(aTags.includes('sanctioned'), 'OFAC 来源必须带 sanctioned marker');

  const b = prisma.rows.get(ADDR_B);
  const bTags = JSON.parse(b.tags);
  const bSources = JSON.parse(b.sources);
  assert.deepStrictEqual(bSources, ['Community'], "'COMMUNITY' 必须归一化为词表内的 'Community'");
  assert.ok(!bTags.includes('sanctioned'), '社区风险情报绝不能被标成制裁');
  assert.ok(bTags.includes('scam'), '社区风险情报应带 scam marker');
  assert.strictEqual(JSON.parse(b.metadata).description, 'community report');
});

test_('syncToDatabase 更新时合并 tags / sources，不覆盖其它来源的积累', async () => {
  const prisma = makePrisma();
  await prisma.riskAddress.create({
    data: {
      address: ADDR_A,
      chain: 'ethereum',
      category: 'BLACKLIST',
      label: 'HIGH',
      riskScore: 90,
      tags: JSON.stringify(['sanctioned', 'STATIC_SNAPSHOT']),
      sources: JSON.stringify(['STATIC_SNAPSHOT']),
      metadata: JSON.stringify({ importedBy: 'importComprehensive' }),
      syncedToChain: false,
    },
  });

  await syncToDatabase(
    [{ address: ADDR_A, riskScore: 95, tag: 'SANCTIONS', category: 'BLACKLIST', source: 'OFAC_SDN', description: 'OFAC SDN: X' }],
    prisma,
    null
  );

  const row = prisma.rows.get(ADDR_A);
  const tags = JSON.parse(row.tags);
  const sources = JSON.parse(row.sources);
  const meta = JSON.parse(row.metadata);
  assert.ok(tags.includes('STATIC_SNAPSHOT'), '原有标签不能被覆盖掉');
  assert.ok(tags.includes('sanctioned'));
  assert.ok(sources.includes('STATIC_SNAPSHOT'), '原有来源不能被覆盖掉');
  assert.ok(sources.includes('OFAC_SDN'));
  assert.strictEqual(meta.importedBy, 'importComprehensive', '原有 metadata 键不能丢');
  assert.strictEqual(meta.description, 'OFAC SDN: X');
});

test_('fetchFromInternalDB 用真实列读取并映射回管道形状', async () => {
  const prisma = makePrisma();
  await prisma.riskAddress.create({
    data: {
      address: ADDR_A.toUpperCase().replace('0X', '0x'),
      chain: 'ethereum',
      category: 'BLACKLIST',
      label: 'CRITICAL',
      riskScore: 95,
      tags: JSON.stringify(['sanctioned']),
      sources: JSON.stringify(['OFAC_SDN']),
      metadata: JSON.stringify({ description: 'from db' }),
      syncedToChain: false,
    },
  });

  const rows = await fetchFromInternalDB(prisma);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].address, ADDR_A);
  assert.strictEqual(rows[0].riskScore, 95);
  assert.strictEqual(rows[0].category, 'BLACKLIST');
  assert.strictEqual(rows[0].source, 'OFAC_SDN');
  assert.strictEqual(rows[0].description, 'from db');
  assert.strictEqual(rows[0].tag, 'UNKNOWN');
});

test_('全部写入失败必须抛错，不能静默返回 0', async () => {
  const prisma = makePrisma();
  prisma.riskAddress.findUnique = async () => { throw new Error('db down'); };

  await assert.rejects(
    () => syncToDatabase(
      [{ address: ADDR_A, riskScore: 95, tag: 'SANCTIONS', category: 'BLACKLIST', source: 'OFAC_SDN', description: 'x' }],
      prisma,
      null
    ),
    /数据库写入全部失败/
  );
});
