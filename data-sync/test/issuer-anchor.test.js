'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getCreateAddress, Interface } = require('ethers');
const {
  OWNER,
  CONTRACT,
  admit,
  plan,
  checkPair,
  deployment,
  minedReference,
} = require('../scripts/issuer-anchor.cjs');

test('settlement receives only a successful bound public receipt reference', () => {
  const tx = '0x' + 'ab'.repeat(32);
  const hash = '0x' + 'cd'.repeat(32);
  const receipt = { transactionHash: tx, blockNumber: '0x88', blockHash: hash, status: '0x1', to: CONTRACT };
  assert.deepEqual(minedReference(tx, receipt), { tx, block: 136, hash });
  for (const bad of [{ blockNumber: null }, { blockHash: 'malformed' }, { status: '0x0' },
    { transactionHash: hash }, { to: OWNER }]) {
    assert.throws(() => minedReference(tx, { ...receipt, ...bad }));
  }
});
const repo = 'FintechGuy71/FidesOrigin';
const env = {
  GITHUB_REPOSITORY: repo,
  GITHUB_REF: 'refs/heads/main',
  GITHUB_EVENT_NAME: 'repository_dispatch',
  GITHUB_WORKFLOW_REF: repo + '/.github/workflows/intelligence.yml@refs/heads/main',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_JOB: 'issuer-anchor',
  GITHUB_RUN_ID: '1024',
  WAKE_ACTION: 'intelligence-wake',
};
const now = 1800000000;
const root = '0x' + '3a'.repeat(32);
const input = {
  root,
  count: 3391,
  block: 26714200,
  generated: now - 60,
  expires: now + 7200,
  run: '1024',
};
const node = {
  nonce: 4002,
  pending: 4002,
  finalized: 4002,
  chain: 11155111,
  amount: 10n ** 19n,
  price: 1000000000n,
  baseFee: 10000n,
  code: '0x',
  state: null,
};
test('only first main production runs may anchor the current release', () => {
  assert.doesNotThrow(() => admit(env, input, now));
  for (const [key, value] of Object.entries({
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_REPOSITORY: 'other/repo',
    GITHUB_RUN_ID: '999',
    GITHUB_JOB: 'release',
    GITHUB_REF: 'refs/heads/other',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    WAKE_ACTION: 'daily-wake',
  })) {
    assert.throws(() => admit({ ...env, [key]: value }, input, now));
  }
  for (const delta of [
    { root: 'not a root' },
    { count: -1 },
    { count: 0 },
    { block: '1' },
    { generated: now - 1900 },
    { expires: now },
    { run: '1' },
  ]) {
    assert.throws(() => admit(env, { ...input, ...delta }, now));
  }
});
test('only deploy once at the pinned address, without value and under a gas ceiling', () => {
  assert.equal(getCreateAddress({ from: OWNER, nonce: 4002 }).toLowerCase(), CONTRACT);
  const tx = plan(input, node);
  assert.equal(tx.to, null);
  assert.equal(tx.value, 0n);
  assert.equal(tx.chainId, 11155111);
  assert.equal(tx.data.slice(0, -256), deployment());
  assert.ok(tx.maxFeePerGas * tx.gasLimit <= 250000000000000n);
  for (const change of [
    { nonce: 4003, pending: 4003, finalized: 4003 },
    { code: '0xdead' },
    { pending: 4003 },
    { finalized: 4001 },
    { chain: 1 },
    { amount: 10000n },
    { baseFee: 10000000000n },
  ]) {
    assert.throws(() => plan(input, { ...node, ...change }));
  }
});
test('disagreement of two peers cannot become approval', () => {
  assert.throws(() => checkPair([node, { ...node, pending: 4004 }]));
  assert.throws(() => checkPair([node]));
  assert.equal(checkPair([node, { ...node }]).nonce, 4002);
});
test('updates only the separate registry, skips duplicates and stops on abnormal change', () => {
  // solc appends runtime to the 1051 byte initialization routine, and plan checks its digest.
  const live = {
    ...node,
    nonce: 4003,
    pending: 4003,
    finalized: 4003,
    code: '0x' + deployment().slice(2 + 1051 * 2),
    state: { root, block: input.block - 50, until: now + 72000, count: input.count },
  };
  assert.equal(plan(input, live), null);
  const update = { ...input, root: '0x' + 'f1'.repeat(32), count: input.count - 1 };
  const tx = plan(update, live);
  assert.equal(tx.to, CONTRACT);
  assert.equal(tx.value, 0n);
  assert.ok(tx.gasLimit * tx.maxFeePerGas <= 20000000000000n);
  const abi = new Interface(['function publish(bytes32,uint64,uint64,uint32)']);
  assert.deepEqual(
    [...abi.decodeFunctionData('publish', tx.data)],
    [update.root, BigInt(input.block), BigInt(input.generated + 35 * 3600), BigInt(update.count)]
  );
  assert.equal(plan(input, { ...live, state: { ...live.state, until: now + 1 } }).to, CONTRACT);
  assert.throws(() => plan({ ...update, count: 1 }, live));
  assert.throws(() => plan({ ...update, block: live.state.block }, live));
});
