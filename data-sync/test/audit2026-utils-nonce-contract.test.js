'use strict';

/**
 * Audit 2026-12-07 · data-sync 工具层 —— NonceManager 契约 / 回退 / 锁超时
 *   P0：NonceManager 接口失配（getNonce/confirmNonce/syncNonce 在实现中不存在）
 *   P1：syncFromChain 只允许前移 → 交易被丢弃后链上发布永久停滞
 *   P2：nonce 互斥锁无超时 → 一次挂起的 RPC 永久阻塞所有 nonce 操作
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { NonceManager } = require('../src/utils/nonceManager');
const chainSyncer = require('../src/chainSyncer');

const ADDRESS = '0x' + '11'.repeat(20);
const CURRENT_ROOT = '0x' + '00'.repeat(32);
const NEW_ROOT = '0x' + 'ab'.repeat(32);
const TX_HASH = '0x' + 'cd'.repeat(32);

/**
 * 桩 NonceManager：只实现 NonceManager 的真实 API。
 * 若 chainSyncer 调用了不存在的 getNonce()/confirmNonce()/syncNonce()，
 * 这里会直接抛 TypeError —— 这正是 P0 的线上表现。
 */
class StubNonceManager {
  constructor() {
    this.calls = [];
    this.next = 7;
  }
  async getNextNonce() { this.calls.push(['getNextNonce']); return this.next++; }
  markSubmitted(txHash, nonce) { this.calls.push(['markSubmitted', txHash, nonce]); }
  markCompleted(txHash, success) { this.calls.push(['markCompleted', txHash, success]); }
  async syncFromChain() { this.calls.push(['syncFromChain']); return this.next; }
}

function buildStubs() {
  const seen = { populated: [], signed: [], broadcast: [] };
  const contract = {
    merkleRoot: async () => CURRENT_ROOT,
    updateMerkleRootFromOracle: {
      populateTransaction: async (root) => {
        seen.populated.push(root);
        return { to: '0x' + '22'.repeat(20), data: '0xdeadbeef', value: 0n };
      },
    },
  };
  const provider = {
    estimateGas: async () => 21000n,
    getFeeData: async () => ({
      maxFeePerGas: 2000000000n,
      maxPriorityFeePerGas: 1000000000n,
      gasPrice: null,
    }),
    broadcastTransaction: async (signedTx) => {
      seen.broadcast.push(signedTx);
      return {
        hash: TX_HASH,
        wait: async () => ({ status: 1, blockNumber: 42, gasUsed: 21000n }),
      };
    },
  };
  const signer = {
    address: ADDRESS,
    chainId: 11155111,
    signTransaction: async (tx) => {
      seen.signed.push(tx);
      return '0xdeadbeef';
    },
  };
  return { contract, provider, signer, seen };
}

function resetChainSyncer() {
  chainSyncer.__setBlockchainForTest({
    contract: null, provider: null, signer: null, nonceManager: null,
  });
}

test('P0 契约：syncMerkleRootToChain 只使用 NonceManager 真实 API，不抛 TypeError', async () => {
  const stubs = buildStubs();
  const nonceManager = new StubNonceManager();
  chainSyncer.__setBlockchainForTest({
    contract: stubs.contract,
    provider: stubs.provider,
    signer: stubs.signer,
    nonceManager,
  });

  try {
    const result = await chainSyncer.syncMerkleRootToChain(NEW_ROOT, 42, { log: () => {} });

    assert.equal(result.skipped, false, 'Merkle Root 变化时不应跳过链上更新');
    assert.equal(result.txHash, TX_HASH);
    assert.deepEqual(
      nonceManager.calls.map((c) => c[0]),
      ['getNextNonce', 'markSubmitted', 'markCompleted'],
      '必须走 getNextNonce → markSubmitted → markCompleted'
    );
    assert.equal(nonceManager.calls[1][1], TX_HASH);
    assert.equal(nonceManager.calls[1][2], 7);
    assert.equal(nonceManager.calls[2][2], true);
    assert.equal(stubs.seen.populated[0], NEW_ROOT, 'Merkle Root 必须被写入合约');
    assert.equal(stubs.seen.signed[0].nonce, 7);
  } finally {
    resetChainSyncer();
  }
});

test('P0 契约：交易回滚时走 syncFromChain，而不是不存在的 confirmNonce', async () => {
  const stubs = buildStubs();
  stubs.provider.broadcastTransaction = async () => ({
    hash: TX_HASH,
    wait: async () => ({ status: 0, blockNumber: 42, gasUsed: 21000n }),
  });
  const nonceManager = new StubNonceManager();
  chainSyncer.__setBlockchainForTest({
    contract: stubs.contract, provider: stubs.provider, signer: stubs.signer, nonceManager,
  });

  try {
    await assert.rejects(
      () => chainSyncer.syncMerkleRootToChain(NEW_ROOT, 42, { log: () => {} }),
      /交易回滚/
    );
    assert.deepEqual(
      nonceManager.calls.map((c) => c[0]),
      ['getNextNonce', 'markSubmitted', 'syncFromChain']
    );
  } finally {
    resetChainSyncer();
  }
});

test('P1：链上 nonce 更低且无 pending 时，本地 nonce 回退', async () => {
  const provider = { getTransactionCount: async () => 5 };
  const manager = new NonceManager(provider, ADDRESS);

  assert.equal(await manager.getNextNonce(), 5);
  assert.equal(await manager.getNextNonce(), 6);
  assert.equal(await manager.getNextNonce(), 7);
  assert.equal(manager.getStatus().localNonce, 8);

  await manager.syncFromChain();
  assert.equal(manager.getStatus().localNonce, 5, '本地 nonce 必须回退到链上 pending nonce');
});

test('P1：超时未确认的 pending 交易释放其 nonce，允许回退', async () => {
  const provider = { getTransactionCount: async () => 5 };
  const manager = new NonceManager(provider, ADDRESS, { stalePendingMs: 0 });

  await manager.getNextNonce(); // 5
  manager.markSubmitted('0x' + 'ee'.repeat(32), 5);
  assert.equal(manager.getStatus().localNonce, 6);

  await manager.syncFromChain();
  assert.equal(manager.getStatus().localNonce, 5, '被丢弃的交易释放 nonce 后必须回退');
});

test('P1：回退后不会复用仍被在途交易占用的 nonce', async () => {
  const provider = { getTransactionCount: async () => 5 };
  const manager = new NonceManager(provider, ADDRESS);

  await manager.getNextNonce(); // 5
  await manager.getNextNonce(); // 6
  manager.markSubmitted('0x' + 'ee'.repeat(32), 6);

  await manager.syncFromChain();

  assert.equal(await manager.getNextNonce(), 5, '回退后应先填补空洞 5');
  assert.equal(await manager.getNextNonce(), 7, '必须跳过在途交易占用的 nonce 6');
});

test('P2：nonce 互斥锁有超时，挂起的调用不会永久阻塞后续操作', async () => {
  const provider = { getTransactionCount: async () => new Promise(() => {}) };
  const manager = new NonceManager(provider, ADDRESS, { lockTimeoutMs: 80 });

  const hanging = manager.getNextNonce(); // 内部 RPC 永久挂起并持有锁
  hanging.catch(() => {});

  // [findings/16 附带修复] _acquireLock 的超时计时器是 unref() 的（nonceManager.js:207）——
  // 锁超时不该拖住进程退出，这是有意设计。但本用例单独运行时事件循环里没有别的 ref'd
  // 句柄，Node 会在 80ms 超时触发前判定「事件循环已空」并把用例标成 cancelled。
  // 此前能通过，是因为同文件用例 1 的 syncMerkleRootToChain 遗留了一个 300s ref'd 计时器
  // （chainSyncer 的 Promise.race 未 clearTimeout —— 该泄漏已由 findings/16 P2-9 修复）。
  // 这里挂一个 keep-alive 句柄把事件循环撑住，测的仍然是「锁必须超时返回」。
  // 与 test/audit2026-utils-healthcheck-errors.test.js:20-28 的既有做法一致。
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await new Promise((r) => setTimeout(r, 20));
    await assert.rejects(() => manager.syncFromChain(), /锁获取超时/);
  } finally {
    clearInterval(keepAlive);
  }
});
