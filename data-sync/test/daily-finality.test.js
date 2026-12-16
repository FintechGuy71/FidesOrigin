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

test('a pre-finality reorg invalidates the observed receipt even if the new height is finalized', async () => {
  let reads = 0;
  await assert.rejects(verifyAll([row], async (_, method) => {
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_getTransactionReceipt') return {
      status: '0x1', blockNumber: '0x10', transactionHash: row.hash,
      blockHash: id(++reads <= 2 ? 'initial' : 'fork'),
    };
    if (method === 'eth_getBlockByNumber') return { number: '0x10' };
    return {};
  }), /receipt moved/);
});

const { verifySnapshot } = require('../scripts/verify-daily-finality');
const { Interface, encodeBytes32String } = require('ethers');
const { digest } = require('../src/dailyRelease');
const state = new Interface([
  'function getRiskProfile(address) returns(uint8,uint8,bytes32[],uint256,bool)',
  'function getSanctionedAddresses() returns(address[])',
  'function merkleRoot() returns(bytes32)',
]);
const active = '0x' + '1'.repeat(40);
const removed = '0x' + '2'.repeat(40);
const tags = [encodeBytes32String('sanctioned')];
const manifest = {
  root: id('root'),
  members: { [active]: { score: 100, tier: 4, tag_digest: digest(tags) } },
  pending_removals: [], removed: [removed],
};

function snapshotReader(fault = '') {
  return async (url, method, params) => {
    const second = url.includes('tenderly');
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_getBlockByNumber') {
      return {
        number: params[0] === 'finalized' && second ? '0x12' : '0x10',
        hash: id(second && fault === 'fork' ? 'fork' : 'block'),
      };
    }
    assert.equal(method, 'eth_call');
    assert.equal(params[1], '0x10');
    const call = state.parseTransaction(params[0]);
    let result;
    if (call.name === 'merkleRoot') result = [fault === 'root' ? id('wrong') : manifest.root];
    if (call.name === 'getSanctionedAddresses') result = [fault === 'membership' ? [removed] : [active]];
    if (call.name === 'getRiskProfile') result = call.args[0] === active
      ? [100, 4, fault === 'tags' ? [] : tags, 12, true]
      : [0, 0, [], 12, fault === 'removal'];
    return state.encodeFunctionResult(call.name, result);
  };
}

test('even a no-op checks both nodes at one finalized block and reconciles every listed and removed address', async () => {
  const result = await verifySnapshot(manifest, [], snapshotReader());
  assert.equal(result.block_number, 16);
  assert.equal(result.block_hash, id('block'));
  assert.equal(result.readers.length, 2);
  assert.equal(result.verified_profiles, 2);
  for (const fault of ['fork', 'membership', 'root', 'tags', 'removal']) {
    await assert.rejects(verifySnapshot(manifest, [], snapshotReader(fault)), /Sepolia verification failed/);
  }
});

test('a missing reply waits for the same hash only and times out without any broadcast', async () => {
  const seen = [];
  await assert.rejects(verifyAll([row], async (_, method, params, options) => {
    if (method === 'eth_chainId') return '0xaa36a7';
    assert.equal(method, 'eth_getTransactionReceipt');
    assert.equal(options.pendingReceipt, true);
    seen.push(params[0]);
    return null;
  }, { timeout: 0 }), /pending receipt/);
  assert.deepEqual(seen, [row.hash, row.hash]);
});

test('only recovery can account for finalized cooldown skips, with exact calls and matching historical state', async t => {
  const { Wallet, Transaction, keccak256 } = require('ethers');
  const { RISK, OWNER } = require('../src/sepoliaPermissions');
  const { verifyRecovery } = require('../scripts/verify-daily-finality');
  const iface = new Interface([
    'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
    'event RiskProfileUpdated(address indexed account,uint256 score,uint8 tier,bool sanctioned)',
    'event BatchUpdateCompleted(uint256 count,uint256 gasUsed)',
    'event BatchUpdateSkipped(uint256 indexed index,address addr,string reason)',
  ]);
  const input = iface.encodeFunctionData('batchUpdateRiskProfiles', [
    [active, removed], [100, 100], [4, 4], [true, true], [tags, tags],
  ]);
  const signed = Transaction.from(await Wallet.createRandom().signTransaction({
    to: RISK, chainId: 11155111, type: 2, nonce: 8, gasLimit: 100000n,
    maxFeePerGas: 10n, maxPriorityFeePerGas: 1n, data: input, value: 0n,
  }));
  t.mock.getter(Transaction.prototype, 'from', () => OWNER);
  const { hash, signature } = signed;
  const call = { kind: 'profiles', hash, nonce: 8, maximumWei: '1000000', dataHash: keccak256(input) };
  const block = { number: '0x10', hash: id('final'), transactions: [hash], baseFeePerGas: '0x2', timestamp: '0x2710' };
  const common = { blockNumber: block.number, blockHash: block.hash, from: OWNER, to: RISK, transactionIndex: '0x0' };
  const tx = {
    ...common, hash, input, nonce: '0x8', chainId: '0xaa36a7', type: '0x2', value: '0x0', gas: '0x186a0',
    maxFeePerGas: '0xa', maxPriorityFeePerGas: '0x1', accessList: [],
    r: signature.r, s: signature.s, yParity: signature.yParity,
  };
  const log = (name, values) => ({ ...iface.encodeEventLog(iface.getEvent(name), values), address: RISK });
  const seen = [];
  const reader = fault => async (url, method, params) => {
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_getBlockByNumber') return block;
    if (method === 'eth_getTransactionByHash') { assert.equal(params[0], hash); return tx; }
    if (method === 'eth_getTransactionReceipt') {
      assert.equal(params[0], hash);
      return {
        ...common, transactionHash: hash, status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x3',
        logs: [
          log('RiskProfileUpdated', [active, 100, 4, true]),
          log('BatchUpdateSkipped', [fault === 'index' ? 0 : 1, removed,
            fault === 'reason' ? 'Invalid address' : 'Update too frequent']),
          log('BatchUpdateCompleted', [fault === 'count' ? 2 : 1, 5000]),
        ],
      };
    }
    assert.equal(method, 'eth_call');
    assert.equal(params[1], block.number);
    const address = state.parseTransaction(params[0]).args[0];
    seen.push(address);
    const result = address === active
      ? [100, 4, fault === 'tags' ? [] : tags, 10000, true]
      : [50, 2, [], fault === 'time' ? 6400 : 9999, fault === 'fork' && url.includes('tenderly')];
    return state.encodeFunctionResult('getRiskProfile', result);
  };
  await assert.rejects(verifyAll([call], reader(), { timeout: 0 }), /profile events/);
  const [confirmed] = await verifyRecovery([call], reader());
  assert.equal(confirmed.hash, hash);
  assert.equal(confirmed.finalized, true);
  assert.equal(confirmed.recovery_only, true);
  assert.equal(confirmed.skipped, 1);
  assert.equal(confirmed.applied, 1);
  assert.deepEqual(seen.sort(), [active, active, removed, removed]);
  for (const fault of ['index', 'reason', 'count', 'tags', 'time', 'fork']) {
    await assert.rejects(verifyRecovery([call], reader(fault)), /Sepolia verification failed/);
  }
});
