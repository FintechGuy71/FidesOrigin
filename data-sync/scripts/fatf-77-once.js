'use strict';

// Only this short-lived step can sign. No dispatch inputs, retry or resume.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { Wallet, Transaction, keccak256, toQuantity } = require('ethers');
const { readOnly, readPair } = require('../src/sepoliaRead');
const { ChainWriteLock } = require('../src/services/chainWriteLock');
const { OWNER, RISK } = require('../src/sepoliaPermissions');
const { plan, abi } = require('../src/weeklyFatf');
const { account, authority, simulate } = require('./weekly-fatf');
const {
  start,
  primary,
  context,
  release,
  reviewedRows,
  submitted,
  txFor,
} = require('./fatf-77-check');
const { verifyTransaction } = require('./verify-daily-finality');

const rpc = 'https://ethereum-sepolia-rpc.publicnode.com';
const journal = 'logs/sepolia-submissions.jsonl';
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function checkpoint(record) {
  fs.appendFileSync(journal, JSON.stringify(record) + '\n', { flush: true });
  console.log(record.phase, record.nonce, record.hash);
}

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

const readers = [rpc, 'https://sepolia.drpc.org'];

function decode(state, expected) {
  assert.equal(state.calls.length, expected.length);
  return state.calls.map((call, i) => {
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

// Simulate the reads, the exact next call and its post-state against one
// canonical parent. Even a successful contract call can silently skip a row.
async function inspect(url, base, expected, next) {
  const reads = {
    calls: expected.map((p) => ({
      to: RISK,
      gas: toQuantity(110000),
      data: abi.encodeFunctionData('getProfile', [p.address]),
    })),
  };
  const blockStateCalls = [reads];
  if (next) {
    const { tx } = next;
    blockStateCalls.push(
      {
        calls: [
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
        ],
      },
      reads
    );
  }
  const result = await readOnly(url, 'eth_simulateV1', [
    { blockStateCalls, validation: false },
    base.number,
  ]);
  assert.equal(result.length, blockStateCalls.length);
  assert.equal(result[0].parentHash, base.hash);
  assert.deepEqual(decode(result[0], expected), expected, 'profile drift');
  if (!next) return;
  const call = result[1].calls[0];
  assert.equal(call.status, '0x1');
  assert(BigInt(call.gasUsed) <= next.tx.gasLimit);
  assert.deepEqual(
    decode(result[2], expected),
    nextState(expected, next.rows, Number(result[1].timestamp)),
    'simulated skip or mismatch'
  );
}

function caughtUp(a, b, mined) {
  if (a.number !== b.number) return false;
  assert.equal(a.hash, b.hash, 'different heads');
  return Number(a.number) >= (mined.at(-1)?.block ?? 0);
}

async function checkStage(input, expected, calls, mined) {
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
    if (next) reviewedRows(input);
    else assert.equal(plan(input.rows, expected, Number(a.timestamp)).length, 0);
    return {
      block: Number(a.number),
      hash: a.hash,
      readers: readers.map((url) => new URL(url).hostname),
    };
  }
  throw Error('no common fresh head');
}

async function sendOnce(wallet, index, tx, input, lock) {
  context(process.env);
  reviewedRows(input);
  assert.deepEqual(tx, txFor(index, tx.data));
  const intent = {
    kind: 'profiles',
    dataHash: keccak256(tx.data),
    nonce: tx.nonce,
    attemptedAt: new Date().toISOString(),
    maximumWei: String(tx.gasLimit * tx.maxFeePerGas),
  };
  await lock.assertHeld();
  checkpoint({ ...intent, phase: 'intent' });
  const bytes = await wallet.signTransaction(tx);
  const signed = Transaction.from(bytes);
  assert.equal(signed.from, OWNER);
  assert.equal(signed.unsignedHash, Transaction.from(tx).unsignedHash);
  const record = { ...intent, hash: signed.hash, phase: 'submitted' };
  submitted(record, index);
  fs.appendFileSync(
    'logs/fatf-77-hashes.jsonl',
    JSON.stringify({ ...record, phase: 'signed' }) + '\n',
    { flush: true }
  );
  console.log('Reconcile only this hash if delivery is uncertain', signed.hash);
  await lock.assertHeld();
  context(process.env);
  const response = await fetch(rpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'eth_sendRawTransaction',
      params: [bytes],
    }),
    signal: AbortSignal.timeout(20000),
  });
  assert(response.ok);
  const body = await response.json();
  assert(body.id === 1 && !body.error && body.result === signed.hash);
  checkpoint(record);
  return record;
}

async function inclusion(record) {
  const deadline = Date.now() + 180000;
  const [a, b] = await readPair(async (url) => {
    let receipt;
    do {
      assert(Date.now() < deadline, 'inclusion timeout');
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

async function submit(lock) {
  context(process.env);
  const wallet = new Wallet(process.env.SEPOLIA_SIGNER);
  delete process.env.SEPOLIA_SIGNER;
  assert.equal(wallet.address, OWNER);
  const input = read(process.env.RUNNER_TEMP + '/weekly-input.json');
  let expected = read(process.env.RUNNER_TEMP + '/weekly-before.json');
  const calls = release(input, expected, Math.floor(Date.now() / 1000));
  fs.writeFileSync(journal, '', { flag: 'wx' });
  fs.writeFileSync('logs/fatf-77-hashes.jsonl', '', { flag: 'wx' });
  const mined = [];
  for (const [index, { tx, rows }] of calls.entries()) {
    console.log('Verifying state for batch', index + 1);
    const head = await checkStage(input, expected, calls, mined);
    if (!index) {
      // Leave the entire bounded submission step inside all three evidence windows.
      for (const date of [primary.reviewedAt, input.ofac.checkedAt, input.verification.checkedAt]) {
        assert(Date.now() - Date.parse(date) < 14 * 60000);
      }
    }
    console.log('Verified shared head', head.block, head.hash);
    const record = await sendOnce(wallet, index, tx, input, lock);
    const result = await inclusion(record);
    expected = nextState(expected, rows, result.timestamp);
    mined.push(result);
    fs.appendFileSync('logs/fatf-77-mined.jsonl', JSON.stringify(result) + '\n', { flush: true });
    console.log('Included and verified', result.hash, result.block, rows.length);
  }
  const readers = await checkStage(input, expected, calls, mined);
  fs.writeFileSync(
    'logs/fatf-77-inclusion.json',
    JSON.stringify({ mined, readers, remaining: 0 }),
    { flag: 'wx' }
  );
}

async function main() {
  context(process.env);
  const lock = new ChainWriteLock({ required: true, waitMs: 0 });
  await lock.runExclusive(() => submit(lock));
}

if (require.main === module) {
  main().catch(() => {
    console.error('Stopped. Reconcile by the logged hashes and nonces. Do not rerun.');
    process.exitCode = 1;
  });
}
module.exports = { checkStage, nextState, caughtUp, inclusion };
