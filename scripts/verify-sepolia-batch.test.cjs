'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Interface, Wallet, Transaction, ZeroAddress, id } = require('./lib/deps').requireDep('ethers');
const { registryAddresses } = require('../apps/contracts/scripts/lib/registry-addresses.cjs');
const { verifyReceipt, verifyIndex, verifyBatch } = require('./verify-sepolia-batch.cjs');
const current = require('../packages/config/deployments.json').networks.sepolia.current;

test('registry metadata is not an address, but a malformed deployment still fails', () => {
  const addresses = registryAddresses(current);
  assert.equal(addresses.length, Object.keys(current).length - 1);
  assert.ok(addresses.some(([name]) => name === 'RiskRegistry'));
  assert.throws(() => registryAddresses({ $comment: 'only metadata' }), /No current/);
  for (const value of [ZeroAddress, 'invalid', null]) {
    assert.throws(() => registryAddresses({ ...current, RiskRegistry: value }), /RiskRegistry/);
  }
});

// An offline, disposable signer and fabricated logs. No public RPC is used here.
async function fixture() {
  const abi = new Interface([
    'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
    'event RiskProfileUpdated(address indexed addr,uint256 score,uint8 tier,bool sanctioned)',
    'event BatchUpdateCompleted(uint256 count,uint256 gasUsed)',
  ]);
  const wallet = Wallet.createRandom();
  const account = wallet.address;
  const input = abi.encodeFunctionData('batchUpdateRiskProfiles', [[account], [100], [4], [true], [[]]]);
  const to = current.RiskRegistry;
  const raw = await wallet.signTransaction({ type: 2, chainId: 11155111, gasLimit: 500000,
    maxFeePerGas: 2, maxPriorityFeePerGas: 1, to, data: input, nonce: 0 });
  const { hash, signature } = Transaction.from(raw);
  const block = { number: '0x10', hash: id('sample block'), transactions: [hash] };
  const common = { to, from: wallet.address, blockHash: block.hash, blockNumber: block.number };
  const tx = { ...common, type: '0x2', hash, chainId: '0xaa36a7', nonce: '0x0', input,
    gas: '0x7a120', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', value: '0x0',
    accessList: [], r: signature.r, s: signature.s, yParity: signature.yParity };
  function event(name, args, logIndex) {
    return { ...abi.encodeEventLog(abi.getEvent(name), args), logIndex, address: to,
      transactionHash: hash, removed: false, blockHash: block.hash };
  }
  const receipt = { ...common, status: '0x1', transactionIndex: '0x0', transactionHash: hash, logs: [
    event('RiskProfileUpdated', [account, 100, 4, true], '0xa'),
    event('BatchUpdateCompleted', [1, 200000], '0xb'),
  ] };
  return { hash, tx, receipt, block, finalized: { number: '0x11' } };
}

test('a signed batch matches its exact finalized log IDs and subgraph rows', async () => {
  const { hash, tx, receipt, block, finalized } = await fixture();
  const read = async (method, args) => ({
    eth_chainId: tx.chainId, eth_getTransactionByHash: tx, eth_getTransactionReceipt: receipt,
    eth_getBlockByNumber: args[0] === 'finalized' ? finalized : block,
  })[method];
  const row = { id: hash + '-10', transactionHash: hash, account: tx.from.toLowerCase(),
    riskScore: '100', tier: 'CRITICAL', blockNumber: '16' };
  const data = { _meta: { block: { number: 17 }, hasIndexingErrors: false }, riskProfileUpdates: [row] };
  const result = await verifyBatch(hash, read, async ids => {
    assert.deepEqual(ids, [row.id]);
    return data;
  });
  assert.equal(result.indexed, 1);
  assert.equal(result.signatureVerified, true);
  assert.throws(() => verifyIndex([row], { ...data, riskProfileUpdates: [] }));
  assert.throws(() => verifyIndex([row], { ...data, riskProfileUpdates: [{ ...row, riskScore: '0' }] }));
  assert.throws(() => verifyIndex([row], { ...data, _meta: { ...data._meta, hasIndexingErrors: true } }));
  assert.throws(() => verifyIndex([row], { ...data, _meta: { ...data._meta, block: { number: 15 } } }));
});

test('rejects changed signatures, reverted, orphaned or incomplete batches and wrong networks', async () => {
  const { hash, tx, receipt, block, finalized } = await fixture();
  const check = (t = tx, r = receipt, b = block, f = finalized) => verifyReceipt(hash, t, r, b, f);
  assert.throws(() => check({ ...tx, from: ZeroAddress }), /Signature/);
  assert.throws(() => check({ ...tx, nonce: 1 }), /hash mismatch/);
  assert.throws(() => check(tx, { ...receipt, status: '0x0' }), /reverted/);
  assert.throws(() => check(tx, { ...receipt, logs: receipt.logs.slice(1) }));
  assert.throws(() => check(tx, receipt, { ...block, hash: id('reorg') }));
  assert.throws(() => check(tx, receipt, block, { number: '0xf' }), /finalized/);
  await assert.rejects(verifyBatch(hash, async () => '0x1'), /Sepolia/);
  await assert.rejects(verifyBatch('invalid', async () => assert.fail('unexpected read')), /hash/);
});
