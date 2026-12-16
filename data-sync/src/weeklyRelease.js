'use strict';

// Rebuild every byte independently at the signing boundary and during finality.
// The weekly preview has wider limits and cannot authorize a transaction.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { keccak256, isHexString } = require('ethers');
const { RISK, OWNER } = require('./sepoliaPermissions');
const { checkSchedule } = require('./weeklySchedule');
const { checkInput, plan, batches, digest, MAX_FEE, TIP } = require('./weeklyFatf');

const BUDGET = 3_000_000_000_000_000n;
const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function rebuild({ input, before, report }, now = Date.now()) {
  checkInput(input, now);
  const at = Date.parse(report.checkedAt);
  assert(at <= now && now - at < 1800000, 'stale plan');
  checkInput(input, at);
  assert.equal(report.mode, 'simulation');
  assert.equal(report.chainId, 11155111);
  assert.equal(report.registry, RISK);
  assert.equal(report.operator, OWNER);
  assert.deepEqual(report.verification, input.verification);
  assert.deepEqual(report.ofac, input.ofac);
  assert.equal(report.inputSha256, sha(input.rows));
  assert.equal(report.inputs, input.rows.length);
  assert.equal(report.unresolved, input.rows.filter((row) => row.iso2 === null).length);
  assert.equal(report.readers.length, 2);
  const [a, b] = report.readers;
  assert.notEqual(a.host, b.host);
  for (const reader of report.readers) {
    assert(
      [
        'ethereum-sepolia-rpc.publicnode.com',
        'sepolia.gateway.tenderly.co',
        'sepolia.drpc.org',
      ].includes(reader.host)
    );
    assert(isHexString(reader.hash, 32) && Number.isSafeInteger(reader.block) && reader.block > 0);
  }
  if (a.block === b.block) assert.equal(a.hash, b.hash);
  assert(
    Number.isSafeInteger(report.nonce) &&
      report.nonce >= 0 &&
      report.nonce <= Number.MAX_SAFE_INTEGER - 4
  );
  const updates = plan(input.rows, before, Math.floor(at / 1000));
  assert(updates.length <= 77, 'weekly profile ceiling');
  assert.equal(report.changed, updates.length);
  const sets = batches(updates);
  assert(sets.length <= 4, 'weekly transaction ceiling');
  assert.equal(report.digest, digest(sets));
  assert.equal(sets.length, report.batches.length);
  const calls = sets.map(({ rows, data }, i) => {
    const batch = report.batches[i];
    assert.equal(batch.count, rows.length);
    assert.equal(batch.dataHash, keccak256(data));
    assert(data.startsWith('0xff7cc7f6'));
    const gasLimit = BigInt(batch.gasLimit);
    assert(gasLimit >= 21000n && gasLimit <= 16_000_000n);
    assert.equal(batch.maximumWei, String(gasLimit * MAX_FEE));
    return {
      rows,
      tx: {
        type: 2,
        chainId: 11155111,
        to: RISK,
        value: 0n,
        data,
        gasLimit,
        nonce: report.nonce + i,
        maxFeePerGas: MAX_FEE,
        maxPriorityFeePerGas: TIP,
        accessList: [],
      },
    };
  });
  const maximum = calls.reduce((total, c) => total + c.tx.gasLimit * c.tx.maxFeePerGas, 0n);
  assert(
    MAX_FEE === 100_000_000n && TIP === 10_000_000n && maximum <= BUDGET,
    'weekly fee ceiling'
  );
  assert.equal(report.maximumWei, String(maximum));
  return calls;
}

function commitment({ input, before, report }, permit) {
  return sha({ input, before, report, permit });
}

// A second collector invocation may see new HTTP dates or dynamic markup.
// The issue, entire verified OFAC export and normalized addresses must match.
function seal(snapshot, second, permit, now = Date.now()) {
  const calls = rebuild(snapshot, now);
  assert(calls.length > 0, 'nothing to sign');
  checkInput(second, now);
  const { input, report } = snapshot;
  assert(Date.parse(permit.checkedAt) >= Date.parse(report.checkedAt));
  for (const key of ['ofac', 'verification']) {
    assert(Date.parse(second[key].checkedAt) >= Date.parse(input[key].checkedAt));
  }
  for (const key of ['version', 'bytes', 'checksum', 'sha256'])
    assert.equal(second.ofac[key], input.ofac[key]);
  for (const key of ['source', 'asOf', 'validUntil', 'issue'])
    assert.deepEqual(second.verification[key], input.verification[key]);
  assert.deepEqual(second.rows, input.rows);
  return { permit, commitment: commitment(snapshot, permit), secondInput: sha(second) };
}

function authorizeCalls(snapshot, approval, env, now = Date.now()) {
  checkSchedule(env, approval.permit, now);
  assert.equal(
    commitment(snapshot, approval.permit),
    approval.commitment,
    'weekly handoff changed'
  );
  const calls = rebuild(snapshot, now);
  assert(calls.length > 0);
  return calls;
}

module.exports = { rebuild, BUDGET, sha, seal, authorizeCalls };
