'use strict';

/**
 * Audit 2026-12-07 · Chainlink 自动化
 *   P1：startCron 的重复启动守卫可被并发调用绕过（两个 interval、两套防重叠标志）
 *   P2：tx.wait() 无截止时间；链下源码从不解析 JSON；分数刻度与链上权威映射不一致
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ChainlinkFunctionsAutomation,
  FUNCTIONS_SOURCE_CODE,
  scoreToTier,
} = require('../chainlink-automation');

function buildAutomation(overrides = {}) {
  const automation = Object.create(ChainlinkFunctionsAutomation.prototype);
  automation.requestHistory = [];
  automation.maxHistorySize = 10;
  automation._ticking = false;
  automation.txConfirmTimeoutMs = 5000;
  Object.assign(automation, overrides);
  return automation;
}

test('P1：并发调用 startCron 只产生一个 timer', async () => {
  const automation = buildAutomation();
  let calls = 0;
  automation.requestSanctionsUpdate = async () => { calls++; };

  const timers = await Promise.all([
    automation.startCron(30),
    automation.startCron(30),
    automation.startCron(30),
  ]);

  try {
    assert.equal(new Set(timers).size, 1, '并发调用必须复用同一个 timer');
    assert.equal(timers[0], automation.cronTimer);

    await new Promise((r) => setTimeout(r, 120));
    assert.ok(calls >= 2, '定时器必须真的在跑，实际 ' + calls + ' 次');
    assert.ok(calls <= 6, '并发启动不得导致双倍链上请求，实际 ' + calls + ' 次');
  } finally {
    automation.stopCron();
  }
});

test('P1：防重叠标志是实例级，慢 tick 未结束前不会并发发链上请求', async () => {
  const automation = buildAutomation();
  let calls = 0;
  let release;
  automation.requestSanctionsUpdate = async () => {
    calls++;
    if (calls === 2) await new Promise((resolve) => { release = resolve; });
  };

  await automation.startCron(20);
  try {
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(calls, 2, '慢 tick 未结束前不得再发新请求');
  } finally {
    automation.stopCron();
    if (release) release();
  }
});

test('P2：链上分数刻度与 tier 阈值对齐（0-100 + 30/50/80/95）', () => {
  assert.equal(scoreToTier(0), 0);
  assert.equal(scoreToTier(29), 0);
  assert.equal(scoreToTier(30), 1);
  assert.equal(scoreToTier(50), 2);
  assert.equal(scoreToTier(80), 3);
  assert.equal(scoreToTier(95), 4);
  assert.equal(scoreToTier(100), 4);
});

test('P2：随包下发的链下源码使用 0-100 刻度与链上阈值', () => {
  assert.ok(FUNCTIONS_SOURCE_CODE.includes('let score = 50;'), '基础分必须是 50（0-100 刻度）');
  assert.ok(!FUNCTIONS_SOURCE_CODE.includes('let score = 5000;'));
  assert.ok(FUNCTIONS_SOURCE_CODE.includes('if (score >= 95) tier = 4;'));
  assert.ok(FUNCTIONS_SOURCE_CODE.includes('if (score >= 80) tier = 3;'));
  assert.ok(FUNCTIONS_SOURCE_CODE.includes('if (score >= 50) tier = 2;'));
  assert.ok(FUNCTIONS_SOURCE_CODE.includes('if (score >= 30) tier = 1;'));
  assert.ok(!FUNCTIONS_SOURCE_CODE.includes('score >= 8000'));
});

test('P2：链下源码真正解析 JSON（Chainalysis 源不再恒为 0 个地址）', () => {
  assert.ok(FUNCTIONS_SOURCE_CODE.includes('JSON.parse(data)'), '必须先 JSON.parse 再递归查找');
  assert.ok(!/searchObj\(data\);/.test(FUNCTIONS_SOURCE_CODE), '不能把原始字符串直接交给 searchObj');
});

test('P2：directRiskUpdate 拒绝旧的 0-10000 刻度分数', async () => {
  const automation = buildAutomation();
  automation.riskOracle = {
    updateRiskProfile: async () => { throw new Error('不应被调用'); },
  };
  await assert.rejects(
    () => automation.directRiskUpdate('0x' + '11'.repeat(20), 5000, 4, []),
    /Invalid score/
  );
});

test('P2：directRiskUpdate 的 tier 与分数不一致时明确报错', async () => {
  const automation = buildAutomation();
  automation.riskOracle = {
    updateRiskProfile: async () => { throw new Error('不应被调用'); },
  };
  await assert.rejects(
    () => automation.directRiskUpdate('0x' + '11'.repeat(20), 10, 4, []),
    /tier 与分数不一致/
  );
});

test('P2：directRiskUpdate 由分数推导 tier，并写出 0-100 的链上分数', async () => {
  const automation = buildAutomation();
  const seen = {};
  automation.riskOracle = {
    updateRiskProfile: async (...args) => {
      seen.args = args;
      return {
        hash: '0x' + 'ee'.repeat(32),
        wait: async () => ({ status: 1, blockNumber: 1 }),
      };
    },
  };
  await automation.directRiskUpdate('0x' + '11'.repeat(20), 85, undefined, ['mixer']);
  assert.equal(seen.args[1], 85);
  assert.equal(seen.args[2], 3); // 85 → HIGH
});
