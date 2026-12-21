'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
// Cross-check the dependency-free collector with the producer's ethers implementation.
const { concat, keccak256 } = require('node:module').createRequire(require.resolve('../data-sync/package.json'))('ethers');
const { validateWeeklyReport } = require('./weekly-acceptance.cjs');

// Same wire shapes as weekly-checkpoint and weekly-finality. Only synthetic
// commitments leave the fixture. No signing, RPC or publisher dependencies.
function weeklyFixture(changed = 0, { runId = '42', sha = 'a'.repeat(40), inputs = 127, unresolved = 50 } = {}) {
  const checkedAt = '2026-12-21T03:24:00.000Z';
  const hash = i => '0x' + i.toString(16).padStart(64, '0');
  const verification = {
    source: 'fatf-index', asOf: '2026-10-30', validUntil: '2027-02-22T00:00:00.000Z', checkedAt,
    documents: [{ url: 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html',
      date: 'Mon, 21 Dec 2026 03:23:12 GMT', sha256: 'b'.repeat(64) }],
  };
  const checkpoint = { runId, sha, week: '2026-12-21', previous: null, plan: 'c'.repeat(64), verification };
  const readers = ['ethereum-sepolia-rpc.publicnode.com', 'sepolia.gateway.tenderly.co']
    .map(host => ({ host, block: 98, hash: hash(98) }));
  const batches = Array.from({ length: Math.ceil(changed / 20) }, (_, i) => ({
    count: Math.min(changed - i * 20, 20), dataHash: hash(300 + i), gasLimit: '6000000',
    maximumWei: '600000000000000',
  }));
  const preview = {
    mode: 'simulation', chainId: 11155111, checkedAt, verification: structuredClone(verification),
    operator: '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374', registry: '0x953f985f38f94d6159c0600d1f15D543895cE896',
    ofac: { checkedAt, version: '20261221021143-dcp', bytes: 55488241, checksum: '2'.repeat(40), sha256: '3'.repeat(64) },
    digest: keccak256(concat(batches.map(batch => batch.dataHash))),
    inputSha256: 'd'.repeat(64), nonce: 7, inputs, changed, unresolved, readers, batches,
    maximumWei: String(600000000000000n * BigInt(batches.length)),
  };
  if (!changed) return { checkpoint, preview };
  const verified = batches.map((_, i) => ({
    kind: 'profiles', hash: hash(200 + i), block: 100 + i, blockHash: hash(100 + i), finalized: true,
    timestamp: Date.parse(checkedAt) / 1000 + 24 + i * 12, gasUsed: 5000000, feeWei: '55000000000000',
  }));
  const last = verified.at(-1);
  const final = {
    chainId: 11155111, complete: true, recovered: 0, errors: [], remaining: 0, indexed: changed, verified,
    feeWei: String(55000000000000n * BigInt(batches.length)),
    checks: readers.map(({ host }) => ({
      host, beforeBlock: 99, beforeHash: hash(99), finalized: 110, block: last.block, blockHash: last.blockHash,
      timestamps: verified.map(v => v.timestamp), profiles: inputs, remaining: 0, balanceWei: '10000000000000',
    })),
    indexChecks: verified.map(({ hash, block }, i) => ({
      hash, block, finalized: 110, signatureVerified: true, indexHeight: 109,
      updated: batches[i].count, indexed: batches[i].count,
    })),
  };
  return { checkpoint, preview, final };
}

module.exports = { weeklyFixture };
const verify = ({ checkpoint, preview, final }) => validateWeeklyReport(checkpoint, preview, final);

if (require.main === module) {
  test('bootstrap and no-change preserve unresolved counts without requiring any finality file', () => {
    const sample = weeklyFixture(0, { inputs: 202, unresolved: 22 });
    assert.deepEqual(verify(sample), { status: 'no-change', inputs: 202, unresolved: 22, changed: 0, batches: 0 });
    sample.checkpoint.previous = { runId: '41', sha: 'a'.repeat(40) };
    assert.equal(verify(sample).status, 'no-change');
    assert.throws(() => verify({ ...sample, final: weeklyFixture(1).final }));
  });

  test('a green summary cannot replace current and matching FATF, OFAC and reader evidence', () => {
    for (const mutate of [
      x => { x.preview.chainId = 1; }, x => { x.preview.mode = 'live'; }, x => { x.preview.registry = x.preview.operator; },
      x => { x.checkpoint.verification = {}; }, x => { x.preview.verification = null; },
      x => { delete x.checkpoint.previous; }, x => { x.checkpoint.previous = { runId: x.checkpoint.runId, sha: x.checkpoint.sha }; },
      x => { x.preview.unresolved = x.preview.inputs; }, x => { x.preview.checkedAt = '2026-12-22T03:24:00Z'; },
      x => { x.preview.ofac.version = '20261201021143-dcp'; }, x => { delete x.preview.inputSha256; },
      x => { x.preview.readers.pop(); }, x => { x.preview.readers[1].host = x.preview.readers[0].host; },
      x => { x.preview.readers[1].hash = '0x' + '1'.repeat(64); }, x => { x.preview.maximumWei = '1'; },
      x => { x.preview.batches.push({}); }, x => { x.preview.digest = weeklyFixture(1).preview.digest; },
    ]) {
      const sample = weeklyFixture();
      mutate(sample);
      assert.throws(() => verify(sample), String(mutate));
    }
  });

  test('one through four fully reconciled batches pass, including a recovered last receipt', () => {
    for (const count of [1, 20, 21, 60, 77]) {
      const sample = weeklyFixture(count, { inputs: 1000, unresolved: 240 });
      sample.final.recovered = 1;
      assert.deepEqual(verify(sample), { status: 'finalized', inputs: 1000, unresolved: 240,
        changed: count, batches: Math.ceil(count / 20) });
    }
    assert.throws(() => verify(weeklyFixture(78, { inputs: 100, unresolved: 0 })));
  });

  test('receipt, aggregate fee, index and both archival readers must explain each batch', () => {
    for (const mutate of [
      x => { x.preview.batches = [{}, {}]; }, x => { x.preview.batches[0].count = 19; },
      x => { x.preview.unresolved = x.preview.inputs - 20; }, x => { x.preview.batches[1].dataHash = 'bad'; },
      x => { x.preview.batches[1].dataHash = x.preview.batches[0].dataHash; },
      x => { x.preview.digest = weeklyFixture(1).preview.digest; },
      x => { x.preview.batches[0].maximumWei = '1'; }, x => { x.preview.batches[1].gasLimit = '1'; },
      x => { x.final.verified = [{}, {}]; }, x => { x.final.verified[0].finalized = false; },
      x => { x.final.errors = ''; }, x => { x.final.indexed = 20; }, x => { x.final.remaining = 1; },
      x => { x.final.verified[1].hash = x.final.verified[0].hash; }, x => { x.final.verified[1].block = 100; },
      x => {
        const upper = '0x' + x.final.verified[0].hash.slice(2).toUpperCase();
        x.final.verified[1].hash = upper;
        x.final.indexChecks[1].hash = upper;
      },
      x => { x.final.verified[1].feeWei = '0'; }, x => { x.final.feeWei = '1'; },
      x => { x.final.indexChecks = []; }, x => { x.final.indexChecks[0].signatureVerified = false; },
      x => { x.final.indexChecks[1].hash = x.final.verified[0].hash; }, x => { x.final.indexChecks[1].block = 100; },
      x => { x.final.indexChecks[0].indexHeight = 99; }, x => { x.final.indexChecks[0].updated = 1; },
      x => { x.final.indexChecks[0].indexed--; x.final.indexChecks[1].indexed++; },
      x => { x.final.checks = []; }, x => { x.final.checks[1].host = x.final.checks[0].host; },
      x => { x.final.checks[1].profiles = 21; }, x => { x.final.checks[1].finalized = 100; },
      x => { x.final.checks[1].timestamps.reverse(); }, x => { x.final.checks[0].balanceWei = '0'; },
      x => { x.final.checks[1].remaining = 1; }, x => { x.final.checks[0].beforeHash = 'bad'; },
      x => { delete x.final; },
    ]) {
      const sample = weeklyFixture(21);
      mutate(sample);
      assert.throws(() => verify(sample), String(mutate));
    }
  });
}
