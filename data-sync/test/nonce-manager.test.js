'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { NonceManager } = require('../src/utils/nonceManager');

function withDeadline(promise, ms = 250) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('nonce operation deadlocked')), ms)),
  ]);
}

test('first getNextNonce does not deadlock and allocates sequential values', async () => {
  const provider = { getTransactionCount: async () => 7 };
  const manager = new NonceManager(provider, '0x0000000000000000000000000000000000000001');
  assert.equal(await withDeadline(manager.getNextNonce()), 7);
  assert.equal(await withDeadline(manager.getNextNonce()), 8);
});

test('first allocateNonces does not deadlock and concurrent callers stay unique', async () => {
  const provider = { getTransactionCount: async () => 10 };
  const manager = new NonceManager(provider, '0x0000000000000000000000000000000000000001');
  const [first, second] = await withDeadline(Promise.all([
    manager.allocateNonces(3),
    manager.getNextNonce(),
  ]));
  assert.deepEqual(first, [10, 11, 12]);
  assert.equal(second, 13);
});
