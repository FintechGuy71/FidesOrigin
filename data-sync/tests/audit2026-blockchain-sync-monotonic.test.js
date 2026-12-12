'use strict';

/**
 * 回归测试：data-sync 链上同步路径的 5 个已确认安全缺陷（2026-12-08 P0/P1）
 *
 * 覆盖：
 *   P0-1 同步路径无条件发 tags:[] → 合约 delete profile.tags 清空链上标签
 *   P0-2 非 BLACKLIST 分类一律发 sanctioned:false → 把链上已制裁地址移出制裁名单
 *   P0-3 DB 的 riskScore / tag 从未上链（riskGrading 的分级与标签词表形同虚设）
 *   P1-4 合约跳过的地址被永久误标为「已同步」（只看了 tx.status）
 *   P1-5 markAsFailedPermanently 不存在 → 停机丢失重试队列、死信从不落库
 *   P1-6 getUnsyncedAddresses 单页上限 100 且无外层循环 → 第 101 条起永远不同步
 *
 * 全部使用 mock 合约 / mock prisma，不发起任何网络请求。
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');

const { BlockchainSyncService, CONTRACT_ABI } = require('../src/services/blockchainService');
const { DatabaseService } = require('../src/services/databaseService');
const { grade } = require('../src/riskGrading');

const ADDR_A = '0x' + 'a'.repeat(40);
const ADDR_B = '0x' + 'b'.repeat(40);

const iface = new ethers.Interface(CONTRACT_ABI);

/** 编码一条合约事件日志 */
function encodeEvent(name, args) {
  const log = iface.encodeEventLog(iface.getEvent(name), args);
  return { topics: log.topics, data: log.data };
}

/**
 * mock 合约：getRiskProfile 返回链上现状，batchUpdateRiskProfiles 记录入参并回放回执
 */
function makeContract({ profiles = {}, logs = [], capture = {} } = {}) {
  const fn = async (accounts, riskScores, tiers, sanctioned, tags, overrides) => {
    capture.call = { accounts, riskScores, tiers, sanctioned, tags, overrides };
    return {
      hash: '0x' + 'ab'.repeat(32),
      wait: async () => ({
        status: 1,
        gasUsed: 21000n,
        logs,
        transactionHash: '0x' + 'ab'.repeat(32),
      }),
    };
  };
  fn.estimateGas = async (...args) => {
    capture.estimate = args;
    return 100000n;
  };
  return {
    interface: iface,
    getRiskProfile: async (address) => {
      capture.read = (capture.read || []).concat(address);
      const p = profiles[String(address).toLowerCase()];
      if (!p) return [0, 0, [], 0, false];
      return [p.riskScore || 0, p.tier || 0, p.tags || [], p.lastUpdated || 0, p.sanctioned === true];
    },
    batchUpdateRiskProfiles: fn,
  };
}

/** 造一个不带构造副作用的服务实例（与既有测试风格一致） */
function makeService(overrides = {}) {
  const svc = Object.create(BlockchainSyncService.prototype);
  svc.db = { markAsSynced: async () => {}, markAsFailedPermanently: async () => ({ recorded: 0, errors: [] }) };
  svc.wallet = { address: '0x' + 'c'.repeat(40) };
  svc.contractAddress = ADDR_A;
  svc.rpcUrl = 'http://mock.invalid';
  svc.isShuttingDown = false;
  svc.isSyncing = false;
  svc.retryQueue = [];
  svc.isProcessingRetryQueue = false;
  return Object.assign(svc, overrides);
}

// ============ P0-1 链上已有标签不得被清空 ============

test('P0-1: 链上已有标签必须保留，DB 标签合并写入（不得再发空标签数组）', async () => {
  const capture = {};
  const chainTag = ethers.encodeBytes32String('OFAC_SDN');
  const contract = makeContract({
    capture,
    profiles: {
      [ADDR_A]: { riskScore: 90, tier: 3, tags: [chainTag], lastUpdated: 1000, sanctioned: true },
    },
  });

  const svc = makeService();
  await svc._sendBatchWithGasLimit(contract, [{
    address: ADDR_A,
    riskScore: 95,
    category: 'BLACKLIST',
    tags: '["HMT_OFSI"]',
    sources: '["HMT_OFSI"]',
  }]);

  const sent = capture.call.tags[0];
  assert.ok(Array.isArray(sent), 'tags 必须是 bytes32[][]');
  assert.notStrictEqual(sent.length, 0, '链上已有标签时不得发送空标签数组');
  const lower = sent.map((t) => String(t).toLowerCase());
  assert.ok(lower.includes(chainTag.toLowerCase()), '链上已有标签必须保留');
  assert.ok(
    lower.includes(ethers.encodeBytes32String('HMT_OFSI').toLowerCase()),
    'DB 标签必须合并写入链上'
  );
});

test('P0-1b: 链上无标签且 DB 无标签时允许空数组（不制造无谓写入）', async () => {
  const capture = {};
  const contract = makeContract({
    capture,
    profiles: { [ADDR_A]: { riskScore: 10, tier: 0, tags: [], lastUpdated: 1000, sanctioned: false } },
  });
  const svc = makeService();
  await svc._sendBatchWithGasLimit(contract, [{
    address: ADDR_A, riskScore: 10, category: 'UNKNOWN', tags: '[]', sources: '[]',
  }]);
  assert.deepStrictEqual(capture.call.tags[0], []);
});

// ============ P0-2 已制裁地址不得被解除制裁 ============

test('P0-2: 链上已制裁的地址绝不发送 sanctioned=false（不得被移出链上制裁名单）', async () => {
  for (const category of ['GRAYLIST', 'WHITELIST', 'UNKNOWN']) {
    const capture = {};
    const contract = makeContract({
      capture,
      profiles: {
        [ADDR_A]: { riskScore: 95, tier: 4, tags: [], lastUpdated: 1000, sanctioned: true },
      },
    });
    const svc = makeService();
    await svc._sendBatchWithGasLimit(contract, [{
      address: ADDR_A, riskScore: 10, category, tags: '[]', sources: '[]',
    }]);
    assert.strictEqual(
      capture.call.sanctioned[0], true,
      `category=${category} 的行也不得解除链上已有制裁`
    );
  }
});

test('P0-2b: DB 的 BLACKLIST 行仍然写入 sanctioned=true', async () => {
  const capture = {};
  const contract = makeContract({ capture, profiles: {} });
  const svc = makeService();
  await svc._sendBatchWithGasLimit(contract, [{
    address: ADDR_A, riskScore: 100, category: 'BLACKLIST', tags: '[]', sources: '[]',
  }]);
  assert.strictEqual(capture.call.sanctioned[0], true);
});

// ============ P0-3 分数只升不降 + tier 用 riskGrading 边界 ============

test('P0-3: 不得把链上已有的 riskScore 拉低（只升不降）', async () => {
  const capture = {};
  const contract = makeContract({
    capture,
    profiles: {
      [ADDR_A]: { riskScore: 90, tier: 3, tags: [], lastUpdated: 1000, sanctioned: false },
    },
  });
  const svc = makeService();
  await svc._sendBatchWithGasLimit(contract, [{
    address: ADDR_A, riskScore: 10, category: 'GRAYLIST', tags: '[]', sources: '[]',
  }]);
  assert.strictEqual(capture.call.riskScores[0], 90, '链上分数更高时必须保留链上分数');
});

test('P0-3b: DB 分数更高时以 DB 为准', async () => {
  const capture = {};
  const contract = makeContract({
    capture,
    profiles: {
      [ADDR_A]: { riskScore: 20, tier: 0, tags: [], lastUpdated: 1000, sanctioned: false },
    },
  });
  const svc = makeService();
  await svc._sendBatchWithGasLimit(contract, [{
    address: ADDR_A, riskScore: 95, category: 'BLACKLIST', tags: '[]', sources: '[]',
  }]);
  assert.strictEqual(capture.call.riskScores[0], 95);
});

test('P0-3c: tier 必须按 riskGrading 阈值（30/50/80/95）推导，而不是 category 常量', async () => {
  const cases = [[0, 0], [29, 0], [30, 1], [49, 1], [50, 2], [79, 2], [80, 3], [94, 3], [95, 4], [100, 4]];
  for (const [score, expectedTier] of cases) {
    const capture = {};
    const contract = makeContract({
      capture,
      profiles: { [ADDR_A]: { riskScore: 0, tier: 0, tags: [], lastUpdated: 0, sanctioned: false } },
    });
    const svc = makeService();
    await svc._sendBatchWithGasLimit(contract, [{
      address: ADDR_A, riskScore: score, category: 'UNKNOWN', tags: '[]', sources: '[]',
    }]);
    assert.strictEqual(capture.call.riskScores[0], score, `score=${score} 的分数必须原样上链`);
    assert.strictEqual(capture.call.tiers[0], expectedTier, `score=${score} → tier=${expectedTier}`);
    assert.strictEqual(
      capture.call.tiers[0], grade(score).tier,
      'tier 必须与 riskGrading.grade() 一致（单一事实源）'
    );
  }
});

test('P0-3d: 旧的 default 分支（score=30 / tier=0）已被纠正为 tier=1', async () => {
  const capture = {};
  const contract = makeContract({
    capture,
    profiles: { [ADDR_A]: { riskScore: 0, tier: 0, tags: [], lastUpdated: 0, sanctioned: false } },
  });
  const svc = makeService();
  await svc._sendBatchWithGasLimit(contract, [{
    address: ADDR_A, riskScore: 30, category: 'UNKNOWN', tags: '[]', sources: '[]',
  }]);
  assert.strictEqual(capture.call.tiers[0], 1, 'score=30 属于 LOW(1)，不是 UNKNOWN(0)');
});

// ============ P1-4 被合约跳过的地址不得标记已同步 ============

test('P1-4: 合约跳过的地址不得计入 syncedAddresses（必须保持未同步待重试）', async () => {
  const capture = {};
  const logs = [
    encodeEvent('RiskProfileUpdated', [ADDR_A, 95, 4, true]),
    encodeEvent('BatchUpdateSkipped', [1, ADDR_B, 'Update too frequent']),
    encodeEvent('BatchUpdateCompleted', [1, 21000]),
  ];
  const contract = makeContract({
    capture,
    logs,
    profiles: {
      [ADDR_A]: { riskScore: 95, tier: 4, tags: [], lastUpdated: 1000, sanctioned: true },
      [ADDR_B]: { riskScore: 95, tier: 4, tags: [], lastUpdated: 1000, sanctioned: true },
    },
  });

  const svc = makeService();
  const tx = await svc._sendBatchWithGasLimit(contract, [
    { address: ADDR_A, riskScore: 95, category: 'BLACKLIST', tags: '[]', sources: '[]' },
    { address: ADDR_B, riskScore: 95, category: 'BLACKLIST', tags: '[]', sources: '[]' },
  ]);

  assert.strictEqual(tx.syncedAddresses.length, 1, '只有真正落链的地址才算同步成功');
  assert.strictEqual(tx.syncedAddresses[0].address, ADDR_A);
  assert.strictEqual(tx.skippedAddresses.length, 1);
  // 合约事件里的地址是 EIP-55 checksum 形式，比较时统一小写
  assert.strictEqual(tx.skippedAddresses[0].address.toLowerCase(), ADDR_B);
  assert.match(tx.skippedAddresses[0].reason, /too frequent/i, '必须带上合约给出的跳过原因');
});

test('P1-4b: 只有 BatchUpdateSkipped（无 RiskProfileUpdated）时也必须排除被跳过的地址', async () => {
  const capture = {};
  const logs = [
    encodeEvent('BatchUpdateSkipped', [0, ADDR_A, 'Update too frequent']),
    encodeEvent('BatchUpdateCompleted', [1, 21000]),
  ];
  const contract = makeContract({
    capture,
    logs,
    profiles: {
      [ADDR_A]: { riskScore: 95, tier: 4, tags: [], lastUpdated: 1000, sanctioned: true },
      [ADDR_B]: { riskScore: 95, tier: 4, tags: [], lastUpdated: 1000, sanctioned: true },
    },
  });

  const svc = makeService();
  const tx = await svc._sendBatchWithGasLimit(contract, [
    { address: ADDR_A, riskScore: 95, category: 'BLACKLIST', tags: '[]', sources: '[]' },
    { address: ADDR_B, riskScore: 95, category: 'BLACKLIST', tags: '[]', sources: '[]' },
  ]);
  assert.strictEqual(tx.syncedAddresses.length, 1);
  assert.strictEqual(tx.syncedAddresses[0].address, ADDR_B);
  assert.strictEqual(tx.skippedAddresses[0].address.toLowerCase(), ADDR_A);
});

test('P1-4c: syncToChain 只把真正落链的地址标记为已同步', async () => {
  const marked = [];
  const dbCalls = [];
  const capture = {};
  const logs = [
    encodeEvent('RiskProfileUpdated', [ADDR_A, 95, 4, true]),
    encodeEvent('BatchUpdateSkipped', [1, ADDR_B, 'Update too frequent']),
    encodeEvent('BatchUpdateCompleted', [1, 21000]),
  ];
  const contract = makeContract({
    capture,
    logs,
    profiles: {
      [ADDR_A]: { riskScore: 95, tier: 4, tags: [], lastUpdated: 1000, sanctioned: true },
      [ADDR_B]: { riskScore: 95, tier: 4, tags: [], lastUpdated: 1000, sanctioned: true },
    },
  });

  const db = {
    getAllUnsyncedAddresses: async () => {
      dbCalls.push('getAllUnsyncedAddresses');
      return [
        { address: ADDR_A, riskScore: 95, category: 'BLACKLIST', tags: '[]', sources: '[]' },
        { address: ADDR_B, riskScore: 95, category: 'BLACKLIST', tags: '[]', sources: '[]' },
      ];
    },
    getUnsyncedAddresses: async () => { dbCalls.push('getUnsyncedAddresses'); return []; },
    markAsSynced: async (addrs) => { marked.push(...addrs); },
    markAsFailedPermanently: async () => ({ recorded: 0, errors: [] }),
  };

  const svc = makeService({ db });
  svc._createContract = () => contract;

  const result = await svc.syncToChain();

  assert.ok(dbCalls.includes('getAllUnsyncedAddresses'), '必须使用分页接口取全部未同步地址');
  assert.ok(!dbCalls.includes('getUnsyncedAddresses'), '不得再使用单页上限 100 的接口');
  assert.strictEqual(marked.length, 1, '被跳过的地址不得标记为已同步');
  assert.strictEqual(marked[0].address, ADDR_A);
  assert.strictEqual(result.successCount, 1);
});

// ============ P1-5 markAsFailedPermanently 必须真正落库 ============

test('P1-5: markAsFailedPermanently 必须真正写入死信记录（此前方法不存在 → TypeError 被吞掉）', async () => {
  const created = [];
  const db = Object.create(DatabaseService.prototype);
  db.prisma = {
    syncFailure: {
      // Prisma 的 upsert 需要唯一键 where：此处模拟真实 Prisma 的行为（抛错 → DLQ 走 fallback）
      upsert: async () => { throw new Error('Argument where needs at least one of id arguments'); },
      findFirst: async () => null,
      create: async ({ data }) => { created.push(data); return { id: 'f1', ...data }; },
      update: async () => { throw new Error('update should not be called'); },
    },
  };

  const res = await db.markAsFailedPermanently([{ address: ADDR_A }], new Error('boom'));

  assert.strictEqual(res.recorded, 1, '必须真的写进死信表');
  assert.strictEqual(created.length, 1);
  assert.strictEqual(created[0].recordId, ADDR_A);
  assert.strictEqual(created[0].status, 'permanent_failure');
  assert.strictEqual(created[0].retryCount, 3);
  assert.strictEqual(created[0].error, 'boom');
});

test('P1-5b: 停机保存用 pending 状态（待重试），不是 permanent_failure', async () => {
  const created = [];
  const db = Object.create(DatabaseService.prototype);
  db.prisma = {
    syncFailure: {
      upsert: async () => { throw new Error('nope'); },
      findFirst: async () => null,
      create: async ({ data }) => { created.push(data); return { id: 'f1', ...data }; },
      update: async () => ({ id: 'f1' }),
    },
  };

  const res = await db.markAsFailedPermanently(
    [{ address: ADDR_A }],
    new Error('Service shutdown - saved for retry'),
    { status: 'pending', source: 'blockchain_sync_shutdown' }
  );

  assert.strictEqual(res.recorded, 1);
  assert.strictEqual(created[0].status, 'pending');
  assert.strictEqual(created[0].source, 'blockchain_sync_shutdown');
  assert.strictEqual(created[0].retryCount, 0);
});

test('P1-5c: 死信写入目标是 schema 中真实存在的 SyncFailure 模型', () => {
  const schema = fs.readFileSync(path.join(__dirname, '../prisma/schema.prisma'), 'utf8');
  assert.match(schema, /model SyncFailure/, 'SyncFailure 模型必须存在于 prisma/schema.prisma');
  assert.match(schema, /@@map\("sync_failures"\)/, 'SyncFailure 必须映射到 sync_failures 表');
  assert.match(schema, /status\s+String/, 'SyncFailure 必须有 status 列');
  assert.match(schema, /recordId\s+String/, 'SyncFailure 必须有 recordId 列');
});

// ============ P1-6 分页必须取尽未同步集合 ============

test('P1-6: 未同步地址必须分页取尽（不能只取前 100 条），且顺序确定', async () => {
  const calls = [];
  const rows = Array.from({ length: 250 }, (_, i) => ({
    id: 'id' + String(i).padStart(4, '0'),
    address: '0x' + String(i).padStart(40, '0'),
    riskScore: 50,
    category: 'BLACKLIST',
    tags: '[]',
    sources: '[]',
    syncedToChain: false,
  }));

  const db = Object.create(DatabaseService.prototype);
  db.prisma = {
    riskAddress: {
      findMany: async (args) => {
        calls.push(args);
        const gt = args.where && args.where.id ? Number(args.where.id.gt.slice(2)) : -1;
        return rows.slice(gt + 1, gt + 1 + args.take);
      },
    },
  };

  const all = await db.getAllUnsyncedAddresses();
  assert.strictEqual(all.length, 250, '必须取尽全部未同步地址（旧实现只取 100 条）');
  assert.deepStrictEqual(calls[0].orderBy, { id: 'asc' }, '必须按主键确定性排序');
  assert.strictEqual(all[0].id, rows[0].id);
  assert.strictEqual(all[all.length - 1].id, rows[rows.length - 1].id);

  // 强制分页：单页 100 条时必须多次查询，且仍然取尽 250 条
  calls.length = 0;
  const paged = await db.getAllUnsyncedAddresses({ pageSize: 100 });
  assert.strictEqual(paged.length, 250, '分页后仍必须取尽');
  assert.strictEqual(calls.length, 3, '250 条 / 每页 100 条 = 3 次查询');
  assert.deepStrictEqual(calls[0].orderBy, { id: 'asc' });
  assert.strictEqual(calls[1].where.id.gt, rows[99].id, '必须用主键游标推进');
  assert.strictEqual(paged[249].id, rows[249].id);
});

test('P1-6b: 单页接口也必须有确定性排序', async () => {
  const calls = [];
  const db = Object.create(DatabaseService.prototype);
  db.prisma = {
    riskAddress: {
      findMany: async (args) => { calls.push(args); return []; },
    },
  };
  await db.getUnsyncedAddresses();
  assert.deepStrictEqual(calls[0].orderBy, { id: 'asc' });
  assert.strictEqual(calls[0].take, 100);
});
