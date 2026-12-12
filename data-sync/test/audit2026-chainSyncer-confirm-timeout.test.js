'use strict';

/**
 * Audit 2026-12-07 · findings/16 P2-9 —— chainSyncer 确认超时 / nonce 回收 / 告警
 *   P2-9：超时分支此前不调 syncFromChain() 也不告警 → nonce 落后链上，链上发布静默停滞
 *   P2-9：300000 与「5 minutes」硬编码，未由 MIN_CONFIRMATIONS 推导
 *   附带：setTimeout 未 clearTimeout → 每轮成功同步都在事件循环里留一个 5 分钟句柄
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');

// 必须先替换 alertManager.sendAlert，再 require chainSyncer ——
// chainSyncer.js:17 用解构 `const { sendAlert } = require('./alertManager')` 取引用，
// 之后再 mock 模块导出对已解构的引用无效。
const alertManager = require('../src/alertManager');
const alertCalls = [];
alertManager.sendAlert = async (message) => { alertCalls.push(message); };

const chainSyncer = require('../src/chainSyncer');

const ADDRESS = '0x' + '11'.repeat(20);
const CURRENT_ROOT = '0x' + '00'.repeat(32);
const NEW_ROOT = '0x' + 'ab'.repeat(32);
const TX_HASH = '0x' + 'cd'.repeat(32);

class StubNonceManager {
  constructor() { this.calls = []; this.next = 7; }
  async getNextNonce() { this.calls.push(['getNextNonce']); return this.next++; }
  markSubmitted(txHash, nonce) { this.calls.push(['markSubmitted', txHash, nonce]); }
  markCompleted(txHash, success) { this.calls.push(['markCompleted', txHash, success]); }
  async syncFromChain() { this.calls.push(['syncFromChain']); return this.next; }
}

function buildStubs() {
  const contract = {
    merkleRoot: async () => CURRENT_ROOT,
    updateMerkleRootFromOracle: {
      populateTransaction: async () => ({ to: '0x' + '22'.repeat(20), data: '0xdeadbeef', value: 0n }),
    },
  };
  const provider = {
    estimateGas: async () => 21000n,
    getFeeData: async () => ({
      maxFeePerGas: 2000000000n,
      maxPriorityFeePerGas: 1000000000n,
      gasPrice: null,
    }),
    broadcastTransaction: async () => ({
      hash: TX_HASH,
      wait: async () => ({ status: 1, blockNumber: 42, gasUsed: 21000n }),
    }),
  };
  const signer = {
    address: ADDRESS,
    chainId: 11155111,
    signTransaction: async () => '0xdeadbeef',
  };
  return { contract: contract, provider: provider, signer: signer };
}

function resetChainSyncer() {
  chainSyncer.__setBlockchainForTest({
    contract: null, provider: null, signer: null, nonceManager: null,
  });
}

test('P2-9：默认 MIN_CONFIRMATIONS=6 时确认超时仍为 300000ms（零行为变更）', () => {
  assert.equal(chainSyncer.CONFIRMATION_TIMEOUT_MS, 300000);
});

test('P2-9：tx.wait 先完成时必须 clearTimeout，不留 5 分钟句柄', async (t) => {
  const setSpy = t.mock.method(global, 'setTimeout');
  const clearSpy = t.mock.method(global, 'clearTimeout');

  const receipt = await chainSyncer.waitForConfirmations(
    { wait: async () => ({ status: 1, blockNumber: 42 }) },
    6
  );

  assert.equal(receipt.status, 1);
  assert.equal(setSpy.mock.callCount(), 1, '必须挂一个超时计时器');
  assert.equal(clearSpy.mock.callCount(), 1, 'tx.wait 先完成时必须 clearTimeout');
  assert.equal(
    clearSpy.mock.calls[0].arguments[0],
    setSpy.mock.calls[0].result,
    'clearTimeout 必须收到 setTimeout 返回的同一个句柄'
  );
});

test('P2-9：tx.wait 抛错（确认失败/超时）必须回收 nonce 并告警', async () => {
  const stubs = buildStubs();
  stubs.provider.broadcastTransaction = async () => ({
    hash: TX_HASH,
    wait: async () => { throw new Error('confirmation timeout after 300s'); },
  });
  const nonceManager = new StubNonceManager();
  chainSyncer.__setBlockchainForTest({
    contract: stubs.contract, provider: stubs.provider, signer: stubs.signer, nonceManager: nonceManager,
  });
  alertCalls.length = 0;

  try {
    await assert.rejects(
      () => chainSyncer.syncMerkleRootToChain(NEW_ROOT, 42, { log: () => {} }),
      /confirmation timeout after 300s/,
      '必须把原始错误抛出，不得被告警失败替换'
    );
    assert.deepEqual(
      nonceManager.calls.map((c) => c[0]),
      ['getNextNonce', 'markSubmitted', 'syncFromChain'],
      '确认失败必须走 syncFromChain 回收 nonce'
    );
    assert.equal(alertCalls.length, 1, '确认失败必须发一条告警');
    assert.ok(alertCalls[0].includes(TX_HASH), '告警必须带 txHash');
    assert.ok(alertCalls[0].includes('confirmation timeout'), '告警必须带原始错误消息');
  } finally {
    resetChainSyncer();
  }
});

test('P2-9：交易回滚必须回收 nonce 并告警', async () => {
  const stubs = buildStubs();
  stubs.provider.broadcastTransaction = async () => ({
    hash: TX_HASH,
    wait: async () => ({ status: 0, blockNumber: 42, gasUsed: 21000n }),
  });
  const nonceManager = new StubNonceManager();
  chainSyncer.__setBlockchainForTest({
    contract: stubs.contract, provider: stubs.provider, signer: stubs.signer, nonceManager: nonceManager,
  });
  alertCalls.length = 0;

  try {
    await assert.rejects(
      () => chainSyncer.syncMerkleRootToChain(NEW_ROOT, 42, { log: () => {} }),
      /交易回滚/
    );
    assert.deepEqual(
      nonceManager.calls.map((c) => c[0]),
      ['getNextNonce', 'markSubmitted', 'syncFromChain'],
      '回滚必须走 syncFromChain 回收 nonce'
    );
    assert.equal(alertCalls.length, 1, '回滚必须发一条告警');
    assert.ok(alertCalls[0].includes(TX_HASH), '告警必须带 txHash');
  } finally {
    resetChainSyncer();
  }
});

test('P2-9：成功路径不发告警、且不残留计时器', async (t) => {
  const stubs = buildStubs();
  const nonceManager = new StubNonceManager();
  chainSyncer.__setBlockchainForTest({
    contract: stubs.contract, provider: stubs.provider, signer: stubs.signer, nonceManager: nonceManager,
  });
  alertCalls.length = 0;
  const clearSpy = t.mock.method(global, 'clearTimeout');

  try {
    const result = await chainSyncer.syncMerkleRootToChain(NEW_ROOT, 42, { log: () => {} });
    assert.equal(result.skipped, false);
    assert.equal(result.txHash, TX_HASH);
    assert.equal(alertCalls.length, 0, '成功路径不应告警');
    assert.ok(clearSpy.mock.callCount() >= 1, '成功路径必须 clearTimeout');
    assert.deepEqual(
      nonceManager.calls.map((c) => c[0]),
      ['getNextNonce', 'markSubmitted', 'markCompleted'],
      '成功路径不得触发 syncFromChain'
    );
  } finally {
    resetChainSyncer();
  }
});

test('P2-9：非法 MIN_CONFIRMATIONS 不得让确认超时变成 NaN', () => {
  // MIN_CONFIRMATIONS=abc → parseInt 得 NaN → 若直接 Math.max(60000, NaN * 50000) 会得 NaN，
  // setTimeout(fn, NaN) 立即触发，每笔链上写入都会被判「确认超时」。
  const chainSyncerPath = require.resolve('../src/chainSyncer');
  const script = [
    'const cs = require(' + JSON.stringify(chainSyncerPath) + ');',
    'console.log("TIMEOUT_MS=" + cs.CONFIRMATION_TIMEOUT_MS);',
  ].join('\n');

  const out = execFileSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    timeout: 60000,
    cwd: require('path').join(__dirname, '..'),
    env: Object.assign({}, process.env, { MIN_CONFIRMATIONS: 'abc' }),
  });
  assert.ok(
    out.includes('TIMEOUT_MS=300000'),
    '非法 MIN_CONFIRMATIONS 必须回退到 300000，实际输出: ' + out
  );
});
