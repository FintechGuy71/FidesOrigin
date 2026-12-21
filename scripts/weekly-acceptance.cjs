'use strict';

// The collector authenticates the original Actions run and artifact digests.
// Reconcile the public evidence using the producer's clock, even on later closes.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { checkedLists, checkOfacVersion, verifyContinuity } = require('../data-sync/src/weeklyIssue');

// Mirror weeklyRelease.rebuild and weeklyFatf.batches. The sparse collector
// needs neither ethers nor the publisher's signing context.
const OPERATOR = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
const REGISTRY = '0x953f985f38f94d6159c0600d1f15D543895cE896';
const READERS = ['ethereum-sepolia-rpc.publicnode.com', 'sepolia.gateway.tenderly.co', 'sepolia.drpc.org'];
const BATCH_SIZE = 20;
const MAX_CHANGES = 77;
const FEE_PER_GAS = 100_000_000n;
const MAX_WEEKLY_WEI = 3_000_000_000_000_000n;
const positive = n => Number.isSafeInteger(n) && n > 0;
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s) && !/^0+$/.test(s);
const hash = s => typeof s === 'string' && /^0x[a-fA-F0-9]{64}$/.test(s) && !/^0x0+$/.test(s);
const runId = s => typeof s === 'string' && /^[1-9]\d*$/.test(s) && positive(Number(s));
const commit = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s) && !/^0+$/.test(s);

function uint(s) {
  assert.ok(typeof s === 'string' && /^(?:0|[1-9]\d{0,77})$/.test(s));
  return BigInt(s);
}

function readers(pair) {
  assert.ok(Array.isArray(pair) && pair.length === 2 && pair[0].host !== pair[1].host);
  for (const row of pair) assert.ok(READERS.includes(row.host) && positive(row.block));
}

function verifySources(checkpoint, preview) {
  const { verification, ofac } = preview;
  const at = Date.parse(preview.checkedAt);
  const checked = Date.parse(verification.checkedAt);
  const week = Date.parse(checkpoint.week);
  assert.ok(runId(checkpoint.runId) && commit(checkpoint.sha) && hex(checkpoint.plan) &&
    new Date(week).getUTCDay() === 1 && at >= Date.parse(checkpoint.week + 'T03:17:00Z') &&
    at < week + 7 * 86400000 && at >= checked && at - checked < 1800000);
  assert.ok(isDeepStrictEqual(checkpoint.verification, verification));
  checkedLists(verification, at);
  const prior = checkpoint.previous;
  if (prior === null) verifyContinuity(null, verification);
  else assert.ok(runId(prior.runId) && prior.runId !== checkpoint.runId && commit(prior.sha));
  for (const doc of verification.documents) {
    const age = checked - Date.parse(doc.date);
    assert.ok(hex(doc.sha256) && age >= -300000 && age <= 900000);
  }
  const age = at - Date.parse(ofac.checkedAt);
  assert.ok(age >= 0 && age < 1800000 && positive(ofac.bytes) && ofac.bytes <= 100 * 1024 * 1024 &&
    typeof ofac.checksum === 'string' && /^[a-f0-9]{40}$/.test(ofac.checksum) && hex(ofac.sha256));
  checkOfacVersion(ofac, at);
}

function verifyPreview(preview) {
  const { inputs, changed, unresolved, batches } = preview;
  assert.ok(preview.mode === 'simulation' && preview.chainId === 11155111 &&
    preview.operator === OPERATOR && preview.registry === REGISTRY && hex(preview.inputSha256) &&
    Number.isSafeInteger(preview.nonce) && preview.nonce >= 0 && preview.nonce <= Number.MAX_SAFE_INTEGER - 4);
  assert.ok(positive(inputs) && Number.isSafeInteger(unresolved) && unresolved >= 0 && unresolved < inputs &&
    Number.isSafeInteger(changed) && changed >= 0 && changed <= Math.min(inputs - unresolved, MAX_CHANGES) &&
    Array.isArray(batches) && batches.length === Math.ceil(changed / BATCH_SIZE));
  readers(preview.readers);
  const [a,b] = preview.readers;
  assert.ok(hash(a.hash) && hash(b.hash) && (a.block !== b.block || a.hash === b.hash));
  // Node 24. Hash the ordered 32-byte commitments, including empty input for no changes.
  const digest = createHash('keccak-256');
  let maximum = 0n;
  for (const [i, batch] of batches.entries()) {
    const gas = uint(batch.gasLimit);
    assert.ok(batch.count === Math.min(BATCH_SIZE, changed - i * BATCH_SIZE) && hash(batch.dataHash) &&
      gas >= 21000n && gas <= 16000000n && gas * FEE_PER_GAS === uint(batch.maximumWei));
    digest.update(batch.dataHash.slice(2), 'hex');
    maximum += gas * FEE_PER_GAS;
  }
  assert.equal(preview.digest, '0x' + digest.digest('hex'));
  assert.ok(maximum <= MAX_WEEKLY_WEI && maximum === uint(preview.maximumWei));
}

function verifyFinality({ batches, inputs, changed }, final) {
  const { verified, indexChecks, checks } = final;
  assert.ok(final.chainId === 11155111 && final.complete === true && final.remaining === 0 &&
    final.indexed === changed && Array.isArray(final.errors) && final.errors.length === 0 &&
    Number.isSafeInteger(final.recovered) && final.recovered >= 0 && final.recovered <= batches.length &&
    Array.isArray(verified) && verified.length === batches.length &&
    Array.isArray(indexChecks) && indexChecks.length === batches.length);
  const hashes = new Set();
  let paid = 0n;
  for (const [i, receipt] of verified.entries()) {
    const batch = batches[i], index = indexChecks[i];
    const fee = uint(receipt.feeWei);
    assert.ok(receipt.kind === 'profiles' && receipt.finalized === true && hash(receipt.hash) &&
      receipt.hash === receipt.hash.toLowerCase() && !hashes.has(receipt.hash) && hash(receipt.blockHash) &&
      positive(receipt.block) && receipt.block > (verified[i - 1]?.block ?? 0) &&
      positive(receipt.timestamp) && receipt.timestamp > (verified[i - 1]?.timestamp ?? 0) &&
      positive(receipt.gasUsed) && BigInt(receipt.gasUsed) <= uint(batch.gasLimit) &&
      fee > 0n && fee <= uint(batch.maximumWei));
    hashes.add(receipt.hash);
    paid += fee;
    assert.ok(index.hash === receipt.hash && index.block === receipt.block && index.signatureVerified === true &&
      positive(index.finalized) && index.finalized >= receipt.block &&
      positive(index.indexHeight) && index.indexHeight >= receipt.block &&
      index.updated === batch.count && index.indexed === batch.count);
  }
  assert.ok(paid === uint(final.feeWei));
  readers(checks);
  const last = verified.at(-1);
  for (const row of checks) {
    assert.ok(positive(row.finalized) && row.finalized >= last.block && row.profiles === inputs && row.remaining === 0 &&
      row.beforeBlock === verified[0].block - 1 && hash(row.beforeHash) && row.beforeHash === checks[0].beforeHash &&
      row.block === last.block && row.blockHash === last.blockHash && uint(row.balanceWei) === uint(checks[0].balanceWei) &&
      isDeepStrictEqual(row.timestamps, verified.map(v => v.timestamp)));
  }
}

function validateWeeklyReport(checkpoint, preview, final) {
  verifySources(checkpoint, preview);
  verifyPreview(preview);
  const { inputs, changed, unresolved, batches } = preview;
  if (changed) verifyFinality(preview, final);
  else assert.ok(final == null);
  return { inputs, changed, unresolved, batches: batches.length, status: changed ? 'finalized' : 'no-change' };
}

module.exports = { validateWeeklyReport };
