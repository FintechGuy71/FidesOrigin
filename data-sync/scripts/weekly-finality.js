'use strict';

// Reconcile only the original weekly hashes. No signer or submission path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { isDeepStrictEqual } = require('node:util');
const { isHexString, keccak256, ZeroHash, toQuantity } = require('ethers');
const { OWNER } = require('../src/sepoliaPermissions');
const { checkInput, plan } = require('../src/weeklyFatf');
const { rebuild, BUDGET } = require('../src/weeklyRelease');
const { readOnly, readPair, Unavailable } = require('../src/sepoliaRead');
const { verifyAll } = require('./verify-daily-finality');
const { verifyBatch } = require('../../scripts/verify-sepolia-batch.cjs');
const { profiles: loadProfiles } = require('./weekly-fatf');
const { nextState } = require('./weekly-state');

const TIMEOUT = 30 * 60_000;

function evidence() {
  return {
    chainId: 11155111,
    complete: false,
    verified: [],
    indexed: 0,
    indexChecks: [],
    checks: [],
    feeWei: '0',
    recovered: 0,
    remaining: null,
    errors: [],
  };
}

async function archives({ input, before, calls, verified, read, profiles, feeWei, nonce }) {
  const beforeBlock = verified[0].block - 1;
  const last = verified.at(-1);
  const checks = await readPair(async (url) => {
    async function header(height) {
      const block = await read(url, 'eth_getBlockByNumber', [height, false]);
      assert(isHexString(block.hash, 32) && block.hash !== ZeroHash);
      if (height !== 'finalized') assert.equal(block.number, height);
      return block;
    }
    assert.equal(Number(await read(url, 'eth_chainId', [])), 11155111);
    const finalized = Number((await header('finalized')).number);
    assert(finalized >= last.block);
    let expected = before;
    const timestamps = [];
    let parent;
    for (const [i, v] of verified.entries()) {
      const block = await header(toQuantity(v.block));
      assert.equal(block.hash, v.blockHash);
      if (!i) parent = block.parentHash;
      const updated = Number(block.timestamp);
      assert(Number.isSafeInteger(updated) && updated > (timestamps.at(-1) ?? 0));
      timestamps.push(updated);
      expected = nextState(expected, calls[i].rows, updated);
    }
    // Read every input, including unresolved and unchanged accounts, at both boundaries.
    async function snapshot(block, hash, count) {
      const height = toQuantity(block);
      assert.equal((await header(height)).hash, hash);
      assert.equal(Number(await read(url, 'eth_getTransactionCount', [OWNER, height])), count);
      const balance = BigInt(await read(url, 'eth_getBalance', [OWNER, height]));
      const actual = await profiles(url, input.rows, height);
      assert.equal((await header(height)).hash, hash);
      return { actual, balance };
    }
    const start = await snapshot(beforeBlock, parent, nonce);
    assert.deepEqual(start.actual, before);
    const { actual, balance } = await snapshot(last.block, last.blockHash, nonce + verified.length);
    assert.equal(start.balance - balance, BigInt(feeWei));
    assert.deepEqual(actual, expected);
    const remaining = plan(input.rows, actual, timestamps.at(-1)).length;
    assert.equal(remaining, calls.slice(verified.length).flatMap((c) => c.rows).length);
    return {
      host: new URL(url).hostname,
      finalized,
      beforeBlock,
      beforeHash: parent,
      balanceWei: String(balance),
      block: last.block,
      blockHash: last.blockHash,
      timestamps,
      profiles: actual.length,
      remaining,
    };
  });
  assert.deepEqual(checks[0].timestamps, checks[1].timestamps);
  assert.equal(checks[0].beforeHash, checks[1].beforeHash);
  assert.equal(checks[0].balanceWei, checks[1].balanceWei);
  return checks;
}

// A lost response can precede inclusion. Poll a null receipt only for the
// recorded hash, never replace the signed transaction or resume submission.
function weeklyRead(read, tx, pending, pause, deadline) {
  const includeBy = Math.min(Date.now() + 180_000, deadline);
  let first;
  return async (url, method, params) => {
    if (method === 'eth_getTransactionByHash') {
      const signed = await read(url, method, params);
      assert.equal(BigInt(signed.gas), tx.gasLimit);
      assert.equal(BigInt(signed.maxFeePerGas), tx.maxFeePerGas);
      assert.equal(BigInt(signed.maxPriorityFeePerGas), tx.maxPriorityFeePerGas);
      return signed;
    }
    if (method !== 'eth_getTransactionReceipt') return read(url, method, params);
    for (let attempt = 1; ; attempt++) {
      const receipt = await read(url, method, params, { pendingReceipt: pending });
      if (receipt !== null) {
        const { blockHash, blockNumber, gasUsed, effectiveGasPrice } = receipt;
        const inclusion = { blockHash, blockNumber, gasUsed, effectiveGasPrice };
        first ??= inclusion;
        assert.deepEqual(inclusion, first);
        return receipt;
      }
      assert(pending);
      if (attempt >= 36 || Date.now() + 5_000 >= includeBy)
        throw new Unavailable('pending receipt');
      await pause(5_000);
    }
  };
}

async function waitForIndex(hash, index, pause, deadline) {
  for (let attempt = 1; ; attempt++) {
    try {
      assert(Date.now() < deadline);
      const result = await index(hash);
      assert(Date.now() < deadline);
      return result;
    } catch (error) {
      // Do not mask an unhealthy index or a disagreement with the receipt.
      const transient =
        error instanceof Unavailable ||
        error.name === 'TimeoutError' ||
        /^(Subgraph behind receipt|fetch failed|Read failed \(HTTP (408|429|5\d\d)\))$/.test(
          error.message
        );
      if (!transient || attempt >= 10 || Date.now() + 15_000 >= deadline) throw error;
      await pause(15_000);
    }
  }
}

async function verifyWeekly(
  { input, before, report, signed, mined },
  {
    finalize = verifyAll,
    read = readOnly,
    profiles = loadProfiles,
    index = verifyBatch,
    pause = sleep,
    timeoutMs = TIMEOUT,
    checkpoint = () => {},
  } = {}
) {
  const result = evidence();
  const deadline = Date.now() + timeoutMs;
  const finalizeBy = Math.min(deadline, Date.now() + 25 * 60_000);
  if (!Array.isArray(signed) || !signed.length) {
    result.errors.push('signed journal');
    return result;
  }
  let calls;
  try {
    calls = rebuild({ input, before, report }, Date.parse(report.checkedAt));
    assert(calls.length && calls.length <= 4 && BigInt(report.maximumWei) <= BUDGET);
  } catch {
    result.errors.push('preview');
    return result;
  }
  // Preserve original positions even when a lookup fails. Only a contiguous
  // prefix can explain an entire snapshot or an operator balance change.
  const byBatch = new Map();
  const prefix = [];
  let previousAttempt = Date.parse(report.checkedAt);
  for (const [i, row] of signed.entries()) {
    try {
      const { tx } = calls[i];
      assert(row.kind === 'profiles' && row.nonce === tx.nonce);
      const attempted = Date.parse(row.attemptedAt);
      assert(attempted >= previousAttempt);
      checkInput(input, attempted);
      assert(/^0x[a-f0-9]{64}$/.test(row.hash) && row.hash !== ZeroHash);
      assert(!result.verified.some((v) => row.hash === v.hash));
      assert.equal(row.dataHash, keccak256(tx.data));
      assert.equal(row.maximumWei, String(tx.gasLimit * tx.maxFeePerGas));
      const rpc = weeklyRead(read, tx, !mined?.[i], pause, finalizeBy);
      const [v] = await finalize([row], rpc, { timeout: Math.max(0, finalizeBy - Date.now()) });
      assert(v.finalized && v.hash === row.hash && v.block > (result.verified.at(-1)?.block ?? 0));
      assert(BigInt(v.feeWei) > 0n && BigInt(v.feeWei) <= BigInt(row.maximumWei));
      previousAttempt = attempted;
      byBatch.set(i, result.verified.length);
      if (i === prefix.length) prefix.push(v);
      result.verified.push(v);
      result.feeWei = String(BigInt(result.feeWei) + BigInt(v.feeWei));
    } catch {
      result.errors.push('finality ' + (i + 1));
    }
    checkpoint(result);
  }
  if (result.verified.length !== calls.length) result.errors.push('incomplete submission');
  if (!Array.isArray(mined) || mined.length > signed.length) result.errors.push('mined journal');
  if (!result.verified.length) return result;
  if (prefix.length) {
    try {
      result.checks = await archives({
        input,
        before,
        calls,
        verified: prefix,
        read,
        profiles,
        feeWei: String(prefix.reduce((sum, v) => sum + BigInt(v.feeWei), 0n)),
        nonce: report.nonce,
      });
      result.remaining = result.checks[0].remaining;
    } catch {
      result.errors.push('archive');
    }
  }
  checkpoint(result);
  for (const [i, position] of byBatch) {
    const v = result.verified[position];
    try {
      const { hash, block, blockHash, gasUsed, feeWei } = v;
      let timestamp = result.checks[0]?.timestamps[i];
      if (timestamp === undefined) {
        // Beyond a gap we can still verify each original inclusion independently.
        const [a, b] = await readPair(async (url) => {
          const header = await read(url, 'eth_getBlockByNumber', [toQuantity(block), false]);
          assert.equal(header.hash, blockHash);
          assert.equal(Number(header.number), block);
          return Number(header.timestamp);
        });
        assert(Number.isSafeInteger(a) && a > 0 && a === b);
        timestamp = a;
      }
      result.verified[position] = { ...v, timestamp };
      if (i >= mined?.length) {
        result.recovered++;
      } else if (
        !isDeepStrictEqual(mined?.[i], { hash, block, blockHash, timestamp, gasUsed, feeWei })
      ) {
        result.errors.push('inclusion ' + (i + 1));
      }
    } catch {
      result.errors.push('inclusion ' + (i + 1));
    }
    try {
      const check = await waitForIndex(v.hash, index, pause, deadline);
      assert(check.signatureVerified && check.hash === v.hash && check.block === v.block);
      assert(check.finalized >= v.block && check.indexHeight >= v.block);
      assert(check.updated === calls[i].rows.length && check.indexed === check.updated);
      result.indexChecks.push(check);
      result.indexed += check.indexed;
    } catch {
      result.errors.push('index ' + (i + 1));
    }
    checkpoint(result);
  }
  result.complete =
    !result.errors.length && result.remaining === 0 && result.indexed === report.changed;
  return result;
}

module.exports = { verifyWeekly };

// Preserve a valid prefix even when a runner stopped mid-append. A malformed
// line is evidence of an error, never equivalent to an absent trailing receipt.
function journal(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    });
}

async function main() {
  const read = (name) => JSON.parse(fs.readFileSync(name, 'utf8'));
  fs.mkdirSync('logs', { recursive: true });
  let latest = evidence();
  function checkpoint(result) {
    latest = result;
    fs.writeFileSync('logs/weekly-finality.json', JSON.stringify(result, null, 2), { flush: true });
  }
  const timer = setTimeout(() => {
    latest.errors.push('time limit');
    checkpoint(latest);
    process.exit(1);
  }, TIMEOUT);
  try {
    const temp = process.env.RUNNER_TEMP;
    const result = await verifyWeekly(
      {
        input: read(path.join(temp, 'weekly-input.json')),
        before: read(path.join(temp, 'weekly-before.json')),
        report: read('logs/weekly-preview.json'),
        signed: journal('logs/weekly-signed.jsonl'),
        mined: journal('logs/weekly-mined.jsonl'),
      },
      { checkpoint }
    );
    checkpoint(result);
    console.log(JSON.stringify(result));
    if (!result.complete) process.exitCode = 1;
  } catch {
    latest.complete = false;
    latest.errors.push('evidence files');
    checkpoint(latest);
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
  }
}

if (require.main === module)
  main().catch(() => {
    console.error('Weekly finality failed. Check the original hashes only.');
    process.exitCode = 1;
  });
