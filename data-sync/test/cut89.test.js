'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { keccak256 } = require('ethers');
const { diamond, proposals } = require('../../apps/contracts/scripts/lib/sepolia-overlap.cjs');
const {
  calls,
  validateStorage,
  validateFacets,
  validateEvents,
  validateNonce,
  stages,
  abi,
} = require('../scripts/verify-cut-89');
test('the two calls are immutable and target exactly the recorded hashes in order', () => {
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.to, diamond);
    assert.equal(c.value, '0x0');
  }
  assert.equal(abi.parseTransaction(calls[0]).name, 'cancelDiamondCutProposal');
  assert.equal(abi.parseTransaction(calls[0]).args[0], proposals[0].hash);
  assert.equal(abi.parseTransaction(calls[1]).name, 'diamondCut');
  assert.equal(keccak256('0x' + calls[1].data.slice(10)), proposals[1].hash);
  const [cuts, init, bytes] = abi.parseTransaction(calls[1]).args;
  assert.equal(BigInt(init), 0n);
  assert.equal(bytes, '0x');
  assert.deepEqual(
    [...cuts].map((x) => [Number(x.action), x.functionSelectors.length]),
    [
      [1, 5],
      [1, 14],
      [1, 8],
      [1, 8],
      [1, 39],
      [0, 1],
    ]
  );
  assert.deepEqual(Array.from(cuts.at(-1).functionSelectors), ['0xae27c441']);
  assert.ok(calls.reduce((v, c) => v + BigInt(c.gas) * 1000000000n, 0n) <= 10000000000000000n);
});
test('an empty getter cannot substitute for a cancellation or completed execution', () => {
  assert.throws(() => validateStorage(0, [0n, 0n, 0n, 0n], []));
  assert.throws(() => validateStorage(1, stages[0], [0n]));
  assert.throws(() => validateStorage(2, stages[1], [0n]));
  assert.throws(() => validateStorage(0, stages[0], [0n, 1n]));
  assert.throws(() => validateStorage(3, stages[0], [0n]));
  for (let i = 0; i < 3; i++) validateStorage(i, stages[i], [0n, 0n]);
});
test('missing selectors, mismatched events and a busy address cannot advance the sequence', () => {
  assert.throws(() => validateFacets([], 0));
  assert.throws(() => validateEvents(1, []));
  const wrong = abi.encodeEventLog('DiamondCutExecuted', [proposals[0].hash]);
  const right = abi.encodeEventLog('DiamondCutExecuted', [proposals[1].hash]);
  const cut = {
    address: diamond,
    ...abi.encodeEventLog('DiamondCut', abi.parseTransaction(calls[1]).args),
  };
  validateEvents(1, [{ address: diamond, ...right }, cut]);
  assert.throws(() => validateEvents(1, [{ address: diamond, ...wrong }, cut]));
  validateEvents(0, []);
  assert.throws(() => validateNonce(0, 3991, 3992));
  assert.throws(() => validateNonce(1, 3991, 3991));
  assert.throws(() => validateNonce(2, 3993, 3993));
  assert.equal(validateNonce(0, 3991, 3991), 3991);
});
