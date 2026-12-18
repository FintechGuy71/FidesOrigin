'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Contract, ZeroHash, id } = require('ethers');
const { MERKLE, RISK } = require('../src/sepoliaPermissions');
const { RISK_REGISTRY_ABI, syncMerkleRootToChain, __setBlockchainForTest } = require('../src/chainSyncer');

const root = id('synthetic daily tree');

// Use ethers to resolve the transaction destination and encode the actual ABI.
// Only the read result and write boundaries are synthetic. No keys or RPC.
function fixture(t, chainId, address, current = ZeroHash) {
  const offline = new Contract(address, RISK_REGISTRY_ABI);
  const contract = {
    merkleRoot: async () => current,
    updateMerkleRootFromOracle: offline.updateMerkleRootFromOracle,
  };
  const signer = { chainId, address: RISK, signTransaction: t.mock.fn(async () => 'mock') };
  const provider = {
    estimateGas: async () => 21000n, getFeeData: async () => ({ gasPrice: 1n }),
    broadcastTransaction: t.mock.fn(async () => ({
      hash: id('synthetic receipt'), wait: async () => ({ status: 1, blockNumber: 5, gasUsed: 21000n }),
    })),
  };
  const nonceManager = { getNextNonce: t.mock.fn(async () => 7), markSubmitted() {}, markCompleted() {} };
  __setBlockchainForTest({ provider, signer, contract, nonceManager });
  t.after(() => __setBlockchainForTest({ provider: null, signer: null, contract: null, nonceManager: null }));
  return {
    counts: () => [nonceManager.getNextNonce, signer.signTransaction, provider.broadcastTransaction]
      .map(fn => fn.mock.callCount()),
  };
}

test('the old scheduler refuses a changed root at the registered Sepolia destination before nonce allocation', async t => {
  for (const target of [MERKLE, MERKLE.toLowerCase()]) {
    const run = fixture(t, 11155111n, target);
    await assert.rejects(syncMerkleRootToChain(root, 2), /scheduled daily sync/);
    assert.deepEqual(run.counts(), [0, 0, 0]);
  }
});

test('a read-only comparison of an unchanged root stays available', async t => {
  const run = fixture(t, 11155111, MERKLE, root);
  assert.deepEqual(await syncMerkleRootToChain(root, 2), { skipped: true, txHash: null });
  assert.deepEqual(run.counts(), [0, 0, 0]);
});

test('setting preview mode cannot turn a simulated root into a live update', async t => {
  const previous = process.env.DRY_RUN;
  t.after(() => {
    if (previous === undefined) delete process.env.DRY_RUN;
    else process.env.DRY_RUN = previous;
  });
  process.env.DRY_RUN = 'true';
  const run = fixture(t, 11155111, MERKLE);
  await assert.rejects(syncMerkleRootToChain(root, 2), /scheduled daily sync/);
  assert.deepEqual(run.counts(), [0, 0, 0]);
});

test('an unrelated chain or destination retains the prior synthetic call path', async t => {
  for (const [chainId, target] of [[31337, MERKLE], [11155111, RISK]]) {
    const run = fixture(t, chainId, target);
    assert.equal((await syncMerkleRootToChain(root, 2)).skipped, false);
    assert.deepEqual(run.counts(), [1, 1, 1]);
  }
});
