'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeBytes32String: tag, getAddress, ZeroAddress } = require('ethers');
const { plan, batches, price, checkInput, verifyState, digest } = require('../src/weeklyFatf');
const { simulationRequest } = require('../scripts/weekly-fatf');

test('estimation and execution share an EIP-1559 envelope pinned to the profile read', () => {
  const head = { number: '0x12345', baseFeePerGas: '0x1' };
  const [request, block] = simulationRequest('0x1234', head, 34000n);
  assert.equal(block, head.number);
  assert.equal(request.gas, '0x84d0');
  assert.equal(BigInt(request.maxFeePerGas), 100000000n);
  assert.equal(BigInt(request.maxPriorityFeePerGas), 10000000n);
  const [estimation, at] = simulationRequest('0x1234', head);
  assert.equal(at, block);
  assert.deepEqual(request, { ...estimation, gas: request.gas });
  assert.throws(() => simulationRequest('0x1234', { ...head, baseFeePerGas: '0x5f5e101' }));
  assert.throws(() => simulationRequest('0x1234', { ...head, number: 'latest' }));
});

const address = getAddress('0x' + 'ab'.repeat(20));
const input = { address, iso2: 'IR', level: 'blacklist' };
const opaque = '0x' + 'ff'.repeat(32);
const previous = { address, score: 100, tier: 4, tags: [tag('OFAC_SDN_ADVANCED'), opaque],
  sanctioned: true, exists: true, confidence: 100, updated: 500 };
const build = (row = {}, profile = {}, time = 4100) =>
  plan([{ ...input, ...row }], [{ ...previous, ...profile }], time);
const [update] = build();

test('weekly enrichment preserves every byte, score, tier and listing, and is idempotent', () => {
  const expected = { ...previous, tags: [...previous.tags, tag('fatf-blacklist'),
    tag('fatf-call-for-action'), tag('country:IR')] };
  assert.deepEqual(build(), [expected]);
  assert.deepEqual(build({}, { ...expected, updated: 4100 }), []);
  assert.deepEqual(build({ iso2: null, level: 'none' }), []);
  assert.deepEqual(build({ iso2: 'US', level: 'none' })[0].tags, [...previous.tags, tag('country:US')]);
  assert.deepEqual(build({ iso2: 'AO', level: 'greylist' })[0].tags, [
    ...previous.tags, tag('fatf-greylist'), tag('fatf-increased-monitoring'), tag('country:AO')]);
});

test('reject stale classification, throttled updates, mismatched, missing or unconfirmed profiles', () => {
  for (const bad of [{ address: ZeroAddress }, { tier: 3 }, { score: 99 }, { updated: 0 },
    { updated: 501 }, { sanctioned: false }, { confidence: 99 }, { exists: false },
    { tags: [tag('OPEN_SANCTIONS')] },
    { tags: [...previous.tags, tag('country:US')] }, { tags: [...previous.tags, tag('fatf-greylist')] },
    { tags: [...previous.tags, ...Array(6).fill(0).map((_, i) => tag(String(i)))] }]) {
    assert.throws(() => build({}, bad));
  }
  assert.throws(() => build({ level: 'unknown' }));
  assert.throws(() => plan([input, input], [previous, previous], 9999));
  assert.throws(() => plan([input], [], 9999));
});

test('one batch per 20 unique changes, enforce size, fees and gas before submission', () => {
  const rows = Array.from({ length: 124 }, (_, n) => ({ ...update,
    address: getAddress('0x' + (n + 1).toString(16).padStart(40, '0')) }));
  const sets = batches(rows);
  assert.deepEqual(sets.map(b => b.rows.length), [20,20,20,20,20,20,4]);
  assert.throws(() => batches([...rows, update]));
  assert.deepEqual(batches([]), []);
  assert.equal(price([5000001n])[0].gasLimit, 6000002n);
  assert.throws(() => price([0n]));
  assert.throws(() => price([14000000n]));
  assert.throws(() => price(Array(7).fill(12500000n)));
  assert.notEqual(digest(sets), digest([...sets].reverse()));
  assert.notEqual(digest(sets), digest([{ ...sets[0], data: sets[0].data + '00' }, ...sets.slice(1)]));
});

test('all writes require exact block state including tags and a changed update timestamp', () => {
  verifyState([update], [{ ...update, updated: 4200 }], 4200);
  for (const rows of [[], [previous], [update], [{ ...update, updated: 4200, score: 0 }],
    [{ ...update, updated: 4200, tags: previous.tags }]]) {
    assert.throws(() => verifyState([update], rows, 4200));
  }
});

test('unverified, missing, future and expired evidence cannot reach the planner', () => {
  const now = Date.parse('2026-12-16T04:00Z');
  const verification = { source: 'hm-treasury+anguilla-fiu', asOf: '2026-10-30',
    checkedAt: new Date(now).toISOString(), validUntil: '2027-02-22T00:00:00.000Z',
    documents: ['www.gov.uk', 'www.fiu.gov.ai'].map(host => ({ url: 'https://' + host + '/',
      sha256: '2'.repeat(64), date: new Date(now).toUTCString() })) };
  const ofac = { version: '20261216021143-jsy', checkedAt: new Date(now).toISOString(), bytes: 55488241,
    checksum: '2'.repeat(40), sha256: '3'.repeat(64) };
  const item = { onlineVerified: true, verification, ofac, rows: [input] };
  checkInput(item, now);
  for (const bad of [{ onlineVerified: false }, { rows: [] }, { verification: {} }, { ofac: {} },
    { rows: [{ ...input, iso2: null, level: 'none' }] }, { ofac: { ...ofac, bytes: 0 } },
    { verification: { ...verification, source: 'cache' } },
    { verification: { ...verification, documents: verification.documents.slice(1) } },
    { rows: [{ ...input, iso2: 'IR', level: 'none' }] }]) {
    assert.throws(() => checkInput({ ...item, ...bad }, now));
  }
  for (const offset of [-900000, 3600000, 9999999999]) assert.throws(() => checkInput(item, now + offset));
});
