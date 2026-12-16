'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { context, txFor, initial, submitted, primary } = require('../scripts/fatf-77-check');
const { ZeroHash } = require('ethers');

const repo = 'FintechGuy71/FidesOrigin';
const env = {
  GITHUB_REPOSITORY: repo,
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: repo + '/.github/workflows/sepolia-fatf-77.yml@refs/heads/main',
  PRIOR_MAIN: '1d93515fb439f60424f1e929808d23fc89efa268',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_ACTOR: 'FintechGuy71',
};

test('only the first owner push from this parent within the primary review window', () => {
  const start = Date.parse(primary.reviewedAt);
  assert.doesNotThrow(() => context(env, start));
  for (const key of Object.keys(env))
    assert.throws(() => context({ ...env, [key]: 'other' }, start));
  for (const time of [start - 1, start + 1800000]) assert.throws(() => context(env, time));
});

test('reject any unapproved calldata, out of sequence nonce or changed envelope', () => {
  for (const n of [-1, 0, 1, 2, 3, 4]) {
    assert.throws(() => txFor(n, '0xff7cc7f6' + '0'.repeat(64)));
  }
  const mined = {
    nonce: 3995,
    hash: '0x' + '7'.repeat(64),
    kind: 'profiles',
    dataHash: '0x2f07e5de3fe07545c65120fb67675dc8d2be83ae8da1b9afbdbbaf61c4b17d35',
    maximumWei: '690429500000000',
  };
  submitted(mined, 0);
  for (const bad of [
    { hash: '0x' },
    { nonce: 3996 },
    { kind: 'merkle' },
    { maximumWei: '690429500000001' },
    { dataHash: ZeroHash },
  ]) {
    assert.throws(() => submitted({ ...mined, ...bad }, 0));
  }
  assert.throws(() => submitted(mined, 1));
});

test('partial and substituted initial states cannot authorize any of the 127 records', () => {
  assert.throws(() => initial([]));
  assert.throws(() => initial(Array(127).fill({ score: 100, tags: [] })));
});

const { nextState, caughtUp } = require('../scripts/fatf-77-once');
test('both tips must include the previous batch before comparing the next state', () => {
  const tip = { number: '0x20', hash: 'h' };
  assert(caughtUp(tip, tip, []));
  assert(caughtUp(tip, tip, [{ block: 32 }]));
  assert(!caughtUp(tip, tip, [{ block: 33 }]));
  assert(!caughtUp(tip, { ...tip, number: '0x1f' }, []));
  assert.throws(() => caughtUp(tip, { ...tip, hash: 'other' }, []));
});

test('an uncertain POST is reconciled by hash without resubmission', async () => {
  const { reconcile } = require('../scripts/fatf-77-final');
  const signed = [{ hash: 'first' }, { hash: 'second' }];
  const known = [{ hash: 'first', timestamp: 100 }];
  const recovered = await reconcile(signed, known, async (row) => {
    assert.equal(row.hash, 'second');
    return { hash: row.hash, timestamp: 120 };
  });
  assert.equal(recovered[1].timestamp, 120);
  assert.equal(known.length, 1);
  await assert.rejects(
    reconcile(signed, known, async () => {
      throw Error('timeout');
    }),
    /timeout/
  );
});
test('a receipt only advances the intended profiles and cannot remove a tag or change a score', () => {
  const p = { address: 'A', score: 100, updated: 3, tags: ['OFAC_SDN'] };
  const q = { ...p, address: 'B' };
  const change = { ...p, tags: ['OFAC_SDN', 'country:US'] };
  assert.deepEqual(nextState([p, q], [change], 8), [{ ...change, updated: 8 }, q]);
  for (const bad of [
    [{ ...change, score: 99 }],
    [{ ...change, tags: ['country:US'] }],
    [{ ...change, address: 'C' }],
    [change, change],
  ]) {
    assert.throws(() => nextState([p, q], bad, 8));
  }
  assert.throws(() => nextState([p, q], [change], 3));
});
