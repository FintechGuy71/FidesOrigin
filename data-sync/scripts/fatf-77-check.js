'use strict';

// Temporary guards for the December 16 Sepolia release. The primary review was
// performed on the rendered FATF index. Secondary sources only cross-check it.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { keccak256, isHexString, ZeroHash } = require('ethers');
const { OWNER, RISK } = require('../src/sepoliaPermissions');
const { checkInput, plan, batches, digest } = require('../src/weeklyFatf');
const { prepare } = require('./weekly-fatf');

const primary = {
  url: 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html',
  asOf: '2026-10-30',
  reviewedAt: '2026-12-16T14:46:17.668Z',
  blacklist: ['KP', 'IR', 'MM'],
  greylist: [
    'AO',
    'BO',
    'BA',
    'CM',
    'HT',
    'IQ',
    'KE',
    'KW',
    'LA',
    'LB',
    'NP',
    'PG',
    'SS',
    'SY',
    'VE',
    'VN',
    'VG',
    'YE',
  ],
};
const prior = '920ca07e04d0f90033686580957ab235242cf9f5';
const repo = 'FintechGuy71/FidesOrigin';
const start = 3995;
const limits = [6904295n, 7733555n, 7457140n, 6681058n];
const hashes = [
  '0x2f07e5de3fe07545c65120fb67675dc8d2be83ae8da1b9afbdbbaf61c4b17d35',
  '0x9cb4224b7300ffc148830c720952833b365f5aaaf160832088deca5c52f78de5',
  '0x91e84a46d3526a78d1acd3ef547d6c96defcbbb78dbeb35558e8a74def34558d',
  '0xd98c14df4a07c62fa77e04b718dfce346dd3bc628c617d6770f48bcd4f8258f4',
];
const maxFeePerGas = 100000000n;
const maximum = limits.reduce((sum, gas) => sum + gas * maxFeePerGas, 0n);
const sha = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex');

function fresh(now) {
  const age = now - Date.parse(primary.reviewedAt);
  assert(age >= 0 && age < 1800000, 'primary review expired');
}

function context(env, now = Date.now()) {
  fresh(now);
  assert(
    env.GITHUB_REPOSITORY === repo &&
      env.GITHUB_EVENT_NAME === 'push' &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_ACTOR === 'FintechGuy71' &&
      env.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/sepolia-fatf-77.yml@refs/heads/main' &&
      env.GITHUB_RUN_ATTEMPT === '1' &&
      env.PRIOR_MAIN === prior,
    'outside the reviewed push'
  );
}

function reviewedRows(input, now = Date.now()) {
  fresh(now);
  checkInput(input, now);
  assert.equal(input.verification.asOf, primary.asOf);
  assert.equal(input.ofac.version, '20261216141856-ntk');
  assert.equal(input.ofac.checksum, '0f92f5c6ae442f7957d358e2e5fbfce22c5fb5d1');
  assert.equal(input.ofac.bytes, 55453150);
  assert.equal(
    input.ofac.sha256,
    '831d50f8c7ac6be80570bf5e3fe6ca3cfb2e2ebd20e9a7e6dfd8d29e43c3b40b'
  );
  const rows = input.rows.map(({ address, iso2 }) => ({
    address,
    iso2,
    level: primary.blacklist.includes(iso2)
      ? 'blacklist'
      : primary.greylist.includes(iso2)
        ? 'greylist'
        : 'none',
  }));
  assert.deepEqual(rows, input.rows, 'independent FATF classification mismatch');
  assert.equal(sha(rows), 'ae047f57ced0183742698291f4b3b78eece919aa58d1c3e56c371b685ae16933');
  return rows;
}

function initial(before) {
  assert.equal(before.length, 127);
  const ordered = before.map(
    ({ address, score, updated, tier, confidence, sanctioned, exists, tags }) => ({
      address,
      score,
      updated,
      tier,
      confidence,
      sanctioned,
      exists,
      tags,
    })
  );
  assert.equal(
    sha(ordered),
    '58cb5454b921ab5dc09aac0947d57de1a6d3087aad9bf980437110a15ad52b79',
    'initial state changed'
  );
}

function txFor(i, data) {
  assert(Number.isInteger(i) && i >= 0 && i < 4);
  assert.equal(keccak256(data), hashes[i], 'unapproved calldata');
  assert.equal(RISK, '0x953f985f38f94d6159c0600d1f15D543895cE896');
  assert.equal(OWNER, '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374');
  assert(maximum <= 3000000000000000n);
  return {
    type: 2,
    chainId: 11155111,
    to: RISK,
    value: 0n,
    data,
    nonce: start + i,
    gasLimit: limits[i],
    maxFeePerGas,
    maxPriorityFeePerGas: 10000000n,
    accessList: [],
  };
}

function submitted(row, i) {
  assert(Number.isInteger(i) && i >= 0 && i < 4);
  assert(isHexString(row.hash, 32) && row.hash !== ZeroHash);
  assert.equal(row.kind, 'profiles');
  assert.equal(row.nonce, start + i);
  assert.equal(row.dataHash, hashes[i]);
  assert.equal(row.maximumWei, String(limits[i] * maxFeePerGas));
}

function release(input, before, timestamp) {
  const rows = reviewedRows(input);
  initial(before);
  const sets = batches(plan(rows, before, timestamp));
  assert.deepEqual(
    sets.map((s) => s.rows.length),
    [20, 20, 20, 17]
  );
  assert.equal(digest(sets), '0x0f96197d78ed279863a3fb99c8ad438de3d8e3e95cb8cbbf7e82d088a3ac5099');
  return sets.map(({ rows, data }, i) => ({ rows, tx: txFor(i, data) }));
}

async function preflight(input) {
  reviewedRows(input);
  const { report, before } = await prepare(input);
  const calls = release(input, before, Math.floor(Date.now() / 1000));
  assert.equal(report.nonce, start);
  assert.equal(report.maximumWei, String(maximum));
  assert.deepEqual(
    report.batches,
    calls.map(({ rows, tx }) => ({
      count: rows.length,
      dataHash: keccak256(tx.data),
      gasLimit: String(tx.gasLimit),
      maximumWei: String(tx.gasLimit * tx.maxFeePerGas),
    }))
  );
  return { before, report };
}

if (require.main === module) {
  const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  if (/^\d{14}-[a-z0-9]{3}$/.test(input.ofac?.version)) {
    console.log('Collected public OFAC export', input.ofac.version);
  }
  preflight(input)
    .then(({ before, report }) => {
      fs.mkdirSync('logs', { recursive: true });
      fs.writeFileSync(process.argv[3], JSON.stringify(before), { flag: 'wx', mode: 0o600 });
      fs.writeFileSync('logs/fatf-77-review.json', JSON.stringify({ primary, report }, null, 2), {
        flag: 'wx',
      });
      console.log('Reviewed', report.inputs, report.changed, report.digest, report.maximumWei);
    })
    .catch(() => {
      console.error('Public input, state or batch preflight failed');
      process.exitCode = 1;
    });
}
module.exports = {
  start,
  context,
  primary,
  initial,
  reviewedRows,
  release,
  submitted,
  txFor,
  preflight,
};
