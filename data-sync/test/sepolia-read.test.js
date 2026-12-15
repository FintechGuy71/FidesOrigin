'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readPair, readOnly, Unavailable } = require('../src/sepoliaRead');

test('a pruned archive is replaced by a different node, never by the surviving one', async () => {
  const seen = [];
  const result = await readPair(async (url) => {
    seen.push(url);
    if (url.includes('publicnode')) throw new Unavailable('pruned');
    return 'confirmed';
  });
  assert.deepEqual(result, ['confirmed', 'confirmed']);
  assert.equal(new Set(seen).size, 3);
  await assert.rejects(
    readPair(async (url) => {
      if (!url.includes('tenderly')) throw new Unavailable('pruned');
      return 'confirmed';
    }),
    /pruned/
  );
});

test('invalid responses are fatal and cannot be discarded for a more convenient result', async () => {
  let calls = 0;
  await assert.rejects(
    readPair(async (url) => {
      calls++;
      if (url.includes('publicnode')) throw Error('wrong signature');
      return 'ok';
    }),
    /wrong signature/
  );
  assert.equal(calls, 2);
  await assert.rejects(readOnly('https://localhost', 'eth_sendRawTransaction', []), /read-only/);
});
