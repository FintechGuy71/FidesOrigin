'use strict';

// Read two public RPCs at the same head. No signing or submission code.
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { toQuantity } = require('ethers');
const { readOnly, readPair, Unavailable } = require('../src/sepoliaRead');
const { OWNER, RISK } = require('../src/sepoliaPermissions');
const { plan, abi, checkInput } = require('../src/weeklyFatf');
const { account, authority, simulate } = require('./weekly-fatf');
const { verifyTransaction } = require('./verify-daily-finality');

function nextState(expected, rows, timestamp) {
  const changes = new Map(rows.map((p) => [p.address, p]));
  assert.equal(changes.size, rows.length);
  const after = expected.map((p) => {
    const change = changes.get(p.address);
    if (!change) return p;
    changes.delete(p.address);
    assert(timestamp > p.updated);
    assert.deepEqual({ ...change, tags: change.tags.slice(0, p.tags.length) }, p);
    return { ...change, updated: timestamp };
  });
  assert.equal(changes.size, 0);
  return after;
}

const readers = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'];

function decode(calls, expected) {
  assert.equal(calls.length, expected.length);
  return calls.map((call, i) => {
    assert.equal(call.status, '0x1');
    const [score, address, updated, tier, confidence, sanctioned, exists, tags] =
      abi.decodeFunctionResult('getProfile', call.returnData);
    assert.equal(address, expected[i].address);
    return {
      address,
      score: Number(score),
      updated: Number(updated),
      tier: Number(tier),
      confidence: Number(confidence),
      sanctioned,
      exists,
      tags: [...tags],
    };
  });
}

// Keep both sets of reads and the exact write in ONE simulated block. A node
// may reset state between simulated blocks even when the write returned 0x1.
async function inspect(url, base, expected, next) {
  const reads = expected.map((p) => ({
    to: RISK,
    gas: toQuantity(110000),
    data: abi.encodeFunctionData('getProfile', [p.address]),
  }));
  const calls = [...reads];
  if (next) {
    const { tx } = next;
    calls.push(
      {
        from: OWNER,
        to: tx.to,
        value: '0x0',
        data: tx.data,
        gas: toQuantity(tx.gasLimit),
        nonce: toQuantity(tx.nonce),
        maxFeePerGas: toQuantity(tx.maxFeePerGas),
        maxPriorityFeePerGas: toQuantity(tx.maxPriorityFeePerGas),
      },
      ...reads
    );
  }
  const result = await readOnly(url, 'eth_simulateV1', [
    { blockStateCalls: [{ calls }], validation: false },
    base.number,
  ]);
  assert.equal(result.length, 1);
  const [block] = result;
  assert.equal(block.parentHash, base.hash);
  assert.equal(block.calls.length, calls.length);
  const count = reads.length;
  assert.deepEqual(decode(block.calls.slice(0, count), expected), expected, 'profile drift');
  if (!next) return;
  const call = block.calls[count];
  assert.equal(call.status, '0x1');
  assert(BigInt(call.gasUsed) <= next.tx.gasLimit);
  assert.deepEqual(
    decode(block.calls.slice(count + 1), expected),
    nextState(expected, next.rows, Number(block.timestamp)),
    'simulated skip or mismatch'
  );
}

function caughtUp(a, b, mined) {
  if (a.number !== b.number) return false;
  assert.equal(a.hash, b.hash, 'different heads');
  return Number(a.number) >= (mined.at(-1)?.block ?? 0);
}

async function checkStage(input, expected, calls, mined) {
  const start = calls[0].tx.nonce;
  const index = mined.length;
  const next = calls[index];
  const remaining = calls.slice(index).reduce((n, { tx }) => n + tx.gasLimit * tx.maxFeePerGas, 0n);
  const each = (fn) => Promise.all(readers.map(fn));
  const blockAt = (url, height) => readOnly(url, 'eth_getBlockByNumber', [height, false]);
  for (let attempt = 0; attempt < 8; attempt++) {
    const [a, b] = await each((url) => blockAt(url, 'latest'));
    if (!caughtUp(a, b, mined)) {
      await sleep(1500);
      continue;
    }
    await each(async (url) => {
      await Promise.all([authority(url), inspect(url, a, expected, next)]);
      for (const prior of mined) {
        assert.equal((await blockAt(url, toQuantity(prior.block))).hash, prior.blockHash);
      }
      if (!index) {
        assert.equal(
          Number(await readOnly(url, 'eth_getTransactionCount', [OWNER, 'finalized'])),
          start
        );
      }
      if (next) {
        const { tx } = next;
        assert(BigInt(a.baseFeePerGas) * 2n + tx.maxPriorityFeePerGas <= tx.maxFeePerGas);
        await simulate(url, tx.data, tx.gasLimit, a);
      }
    });
    const accounts = await each(account);
    for (const live of accounts) {
      assert.equal(live.nonce, start + index);
      assert(live.balance >= remaining);
      if (live.block.number === a.number) assert.equal(live.block.hash, a.hash);
    }
    // Only an advancing tip can restart a keyless read. Never retry a write.
    if (accounts.some((live) => live.block.number !== a.number)) continue;
    if (next) checkInput(input);
    else assert.equal(plan(input.rows, expected, Number(a.timestamp)).length, 0);
    return {
      block: Number(a.number),
      hash: a.hash,
      readers: readers.map((url) => new URL(url).hostname),
    };
  }
  throw Error('no common fresh head');
}

async function inclusion(record) {
  const deadline = Date.now() + 180000;
  const [a, b] = await readPair(async (url) => {
    let receipt;
    do {
      if (Date.now() >= deadline) throw new Unavailable('inclusion timeout');
      receipt = await readOnly(url, 'eth_getTransactionReceipt', [record.hash], {
        pendingReceipt: true,
      });
      if (!receipt) await sleep(5000);
    } while (!receipt);
    const tx = await readOnly(url, 'eth_getTransactionByHash', [record.hash]);
    const block = await readOnly(url, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
    const { hash, blockHash, feeWei, gasUsed } = verifyTransaction(record, tx, receipt, block);
    return {
      hash,
      blockHash,
      block: Number(block.number),
      timestamp: Number(block.timestamp),
      gasUsed,
      feeWei,
    };
  });
  assert.deepEqual(a, b);
  return a;
}

module.exports = { checkStage, nextState, inclusion, caughtUp, inspect };
