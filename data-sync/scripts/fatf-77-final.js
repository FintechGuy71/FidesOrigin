'use strict';

// Keyless reconciliation, including a partial run or an ambiguous last POST.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { toQuantity, keccak256 } = require('ethers');
const { readPair, readOnly } = require('../src/sepoliaRead');
const { submitted, initial } = require('./fatf-77-check');
const { plan, batches } = require('../src/weeklyFatf');
const { profiles } = require('./weekly-fatf');
const { verifyAll, submissions } = require('./verify-daily-finality');
const { inclusion } = require('./fatf-77-once');

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const lines = (file) =>
  fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)
    : [];

async function reconcile(hashes, recorded, lookup = inclusion) {
  const result = recorded.slice();
  assert(result.length <= hashes.length);
  for (const row of hashes.slice(result.length)) result.push(await lookup(row));
  return result;
}

async function main() {
  const hashes = lines('logs/fatf-77-hashes.jsonl');
  const recorded = lines('logs/fatf-77-mined.jsonl');
  assert(hashes.length > 0 && hashes.length <= 4);
  hashes.forEach(submitted);
  const receiptFile = 'logs/sepolia-finality.json';
  let verified, mined;
  try {
    mined = await reconcile(hashes, recorded);
    verified = await verifyAll(hashes);
  } catch (err) {
    // If the last hash was not mined, still finalize the known prefix.
    if (hashes.length > 1) {
      const prefix = await verifyAll(hashes.slice(0, -1));
      fs.writeFileSync(receiptFile, JSON.stringify({ verified: prefix, complete: false }));
    }
    throw err;
  }
  fs.writeFileSync(receiptFile, JSON.stringify({ verified, complete: false }));
  const input = read(process.env.RUNNER_TEMP + '/weekly-input.json');
  const before = read(process.env.RUNNER_TEMP + '/weekly-before.json');
  initial(before);
  const sets = batches(plan(input.rows, before, Math.floor(Date.now() / 1000)));
  const expected = new Map(before.map((p) => [p.address, p]));
  for (const [i, v] of verified.entries()) {
    assert.equal(v.hash, mined[i].hash);
    assert.equal(v.blockHash, mined[i].blockHash);
    assert.equal(v.block, mined[i].block);
    assert.equal(v.feeWei, mined[i].feeWei);
    assert.equal(keccak256(sets[i].data), hashes[i].dataHash);
    for (const row of sets[i].rows)
      expected.set(row.address, { ...row, updated: mined[i].timestamp });
  }
  const last = verified.at(-1);
  const height = toQuantity(last.block);
  const checks = await readPair(async (url) => {
    const blockAt = (h) => readOnly(url, 'eth_getBlockByNumber', [h, false]);
    const finalized = await blockAt('finalized');
    assert(Number(finalized.number) >= last.block);
    const block = await blockAt(height);
    assert.equal(block.hash, last.blockHash);
    const actual = await profiles(url, input.rows, height);
    assert.deepEqual(actual, [...expected.values()], 'finalized profiles differ');
    assert.equal((await blockAt(height)).hash, last.blockHash);
    const remaining = plan(input.rows, actual, Number(block.timestamp)).length;
    assert.equal(remaining, 77 - sets.slice(0, verified.length).flatMap((s) => s.rows).length);
    return {
      host: new URL(url).hostname,
      finalized: Number(finalized.number),
      profiles: actual.length,
      remaining,
    };
  });
  const recovered = mined.slice(recorded.length);
  fs.writeFileSync(receiptFile, JSON.stringify({ verified, checks, recovered, complete: false }));
  assert.equal(recovered.length, 0, 'Recovered a missing receipt. Review the original submission.');
  const confirmed = submissions(lines('logs/sepolia-submissions.jsonl'));
  assert.deepEqual(
    confirmed.map((r) => r.hash),
    verified.map((v) => v.hash)
  );
  assert.equal(verified.length, 4);
  assert.equal(mined.length, 4);
  const feeWei = String(verified.reduce((n, v) => n + BigInt(v.feeWei), 0n));
  assert(BigInt(feeWei) <= 3000000000000000n);
  const report = { chainId: 11155111, verified, checks, feeWei, complete: true };
  fs.writeFileSync(receiptFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}

module.exports = { reconcile };

if (require.main === module)
  main().catch((error) => {
    console.error(
      'Incomplete release. Reconcile the original hashes only.',
      error.message.slice(0, 100)
    );
    process.exitCode = 1;
  });
