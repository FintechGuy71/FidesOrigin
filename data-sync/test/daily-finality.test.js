'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { id } = require('ethers');
const { verifyAll, verifyTransaction } = require('../scripts/verify-daily-finality');
const row = {
  hash: id('public fixture'),
  dataHash: id('call'),
  kind: 'profiles',
  maximumWei: '990000',
};

test('zero submissions need no RPC, duplicate journal entries are rejected', async () => {
  const unexpected = () => {
    throw Error('unexpected read');
  };
  assert.deepEqual(await verifyAll([], unexpected), []);
  await assert.rejects(verifyAll([row, row], unexpected), /journal/);
});

test('confirmation requires two distinct nodes, identical receipts and a finalized canonical block', async () => {
  let calls = 0;
  const read = async (url, method) => {
    calls++;
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_getTransactionReceipt')
      return {
        status: '0x1',
        blockNumber: '0x10',
        blockHash: id('block'),
        transactionHash: row.hash,
      };
    if (method === 'eth_getBlockByNumber')
      return { number: url.includes('tenderly') ? '0xf' : '0x10' };
    throw Error('unexpected read');
  };
  await assert.rejects(verifyAll([row], read, { timeout: 0 }), /not finalized/);
  assert.ok(calls >= 6);
  await assert.rejects(
    verifyAll([row], async () => '0x1'),
    /chain/
  );
  await assert.rejects(
    verifyAll([row], async (_, method) =>
      method === 'eth_chainId' ? '0xaa36a7' : { status: '0x0' }
    ),
    /receipt/
  );
  assert.throws(() => verifyTransaction(row, { value: '0x1' }, {}, {}));
});

const { submissions } = require('../scripts/verify-daily-finality');
test('a lost RPC response cannot produce empty successful evidence', () => {
  const intent = { ...row, phase: 'intent', nonce: 4, attemptedAt: '2026-12-15T00:00:00Z' };
  delete intent.hash;
  const sent = { ...intent, phase: 'submitted', hash: row.hash };
  assert.deepEqual(submissions([intent, sent]), [sent]);
  assert.throws(() => submissions([intent]), /outcome unknown/);
  assert.throws(() => submissions([intent, { ...sent, nonce: 5 }]), /journal/);
});

test('offline oracle update requires the signed zero-value call, matching event and fee', async () => {
  const { Wallet, Transaction, Interface, keccak256 } = require('ethers');
  const { MERKLE } = require('../src/sepoliaPermissions');
  const iface = new Interface([
    'function updateMerkleRootFromOracle(bytes32)',
    'event MerkleRootUpdated(bytes32 indexed oldRoot,bytes32 indexed newRoot,uint256 timestamp,string version)',
  ]);
  const root = id('root'),
    wallet = Wallet.createRandom();
  const data = iface.encodeFunctionData('updateMerkleRootFromOracle', [root]);
  const signed = Transaction.from(
    await wallet.signTransaction({
      to: MERKLE,
      chainId: 11155111,
      type: 2,
      nonce: 1,
      gasLimit: 100000n,
      maxFeePerGas: 10n,
      maxPriorityFeePerGas: 1n,
      data,
      value: 0n,
    })
  );
  const hash = signed.hash;
  const entry = {
    kind: 'merkle',
    hash,
    dataHash: keccak256(data),
    maximumWei: '1000000',
    nonce: 1,
  };
  const block = { hash: id('test'), number: '0x1', transactions: [hash], baseFeePerGas: '0x2' };
  const shared = {
    blockNumber: block.number,
    blockHash: block.hash,
    transactionIndex: '0x0',
    from: wallet.address,
    to: MERKLE,
  };
  const tx = {
    ...shared,
    hash,
    chainId: '0xaa36a7',
    type: '0x2',
    value: '0x0',
    input: data,
    nonce: '0x1',
    gas: '0x186a0',
    maxFeePerGas: '0xa',
    maxPriorityFeePerGas: '0x1',
    accessList: [],
    r: signed.signature.r,
    s: signed.signature.s,
    yParity: signed.signature.yParity,
  };
  const event = iface.encodeEventLog(iface.getEvent('MerkleRootUpdated'), [
    id('old'),
    root,
    1,
    '1',
  ]);
  const receipt = {
    ...shared,
    transactionHash: hash,
    status: '0x1',
    gasUsed: '0x5208',
    effectiveGasPrice: '0x3',
    logs: [{ address: MERKLE, ...event }],
  };
  assert.equal(verifyTransaction(entry, tx, receipt, block, wallet.address).feeWei, '63000');
  assert.throws(() => verifyTransaction(entry, tx, receipt, block), /operator/);
  assert.throws(
    () => verifyTransaction(entry, { ...tx, value: '0x1' }, receipt, block, wallet.address),
    /operation/
  );
  assert.throws(
    () => verifyTransaction(entry, tx, { ...receipt, logs: [] }, block, wallet.address),
    /event/
  );
  assert.throws(
    () =>
      verifyTransaction(entry, tx, { ...receipt, effectiveGasPrice: '0x4' }, block, wallet.address),
    /fee/
  );
  assert.throws(
    () => verifyTransaction(entry, tx, receipt, { ...block, hash: id('fork') }, wallet.address),
    /canonical/
  );
});

test('the original signed hash can be reconciled after a missing RPC reply, never a replacement', () => {
  const intent = { phase: 'intent', nonce: 4, attemptedAt: '2026-12-15T00:00:00Z',
    kind: row.kind, dataHash: row.dataHash, maximumWei: row.maximumWei };
  const signed = { ...intent, phase: 'signed', hash: row.hash };
  const sent = { ...signed, phase: 'submitted' };
  assert.deepEqual(submissions([intent, signed]), [signed]);
  assert.deepEqual(submissions([intent, signed, sent]), [sent]);
  assert.throws(() => submissions([intent, signed, { ...sent, hash: id('other') }]), /journal/);
  assert.throws(() => submissions([intent, signed, { ...sent, nonce: 5 }]), /journal/);
  assert.throws(() => submissions([intent, signed, intent, signed]), /journal/);
});
