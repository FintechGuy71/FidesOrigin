'use strict';

const assert = require('node:assert/strict');
const { Interface, getAddress, encodeBytes32String: tag, decodeBytes32String,
  ZeroAddress, keccak256, concat, isHexString } = require('ethers');

const abi = new Interface([
  'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
  'function getProfile(address) view returns(uint256,address,uint32,uint8,uint8,bool,bool,bytes32[])',
  'function MIN_UPDATE_INTERVAL() view returns(uint256)',
  'function ORACLE_ROLE() view returns(bytes32)',
  'function hasRole(bytes32,address) view returns(bool)',
]);
const labels = {
  blacklist: ['fatf-blacklist', 'fatf-call-for-action'],
  greylist: ['fatf-greylist', 'fatf-increased-monitoring'],
  none: [],
};

// Independent of the collector. Any change to the approved release requires review.
const highRisk = new Set(['IR', 'KP', 'MM']);
const monitored = new Set('AO BO BA CM HT IQ KE KW LA LB NP PG SS SY VE VN VG YE'.split(' '));
const MAX_BATCHES = 7;
const MAX_ROWS = 124;
const MAX_FEE = 100_000_000n;
const TIP = 10_000_000n;
const BUDGET = 10_000_000_000_000_000n;

function checkInput(input, now = Date.now()) {
  const v = input.verification;
  assert(input.onlineVerified === true && v?.asOf === '2026-10-30', 'unverified release');
  assert(v.validUntil === '2027-02-22T00:00:00.000Z' && now < Date.parse(v.validUntil)
    && now >= Date.parse(v.asOf), 'release expired');
  const checked = Date.parse(v.checkedAt);
  assert(checked <= now && now - checked < 30 * 60_000, 'stale verification');
  const hosts = v.source === 'fatf-index' ? ['www.fatf-gafi.org'] :
    v.source === 'hm-treasury+anguilla-fiu' ? ['www.gov.uk', 'www.fiu.gov.ai'] : [];
  assert(hosts.length && v.documents.length === hosts.length, 'missing online evidence');
  v.documents.forEach((doc, i) => {
    const url = new URL(doc.url);
    const age = checked - Date.parse(doc.date);
    assert(url.origin === 'https://' + hosts[i] && /^[a-f0-9]{64}$/.test(doc.sha256)
      && age >= -300_000 && age <= 900_000, 'invalid source or response time');
  });
  const o = input.ofac;
  const age = now - Date.parse(o?.checkedAt);
  assert(age >= 0 && age < 30 * 60_000 && /^[0-9]{14}-[a-z0-9]+$/.test(o.version)
    && /^[a-f0-9]{40}$/.test(o.checksum) && /^[a-f0-9]{64}$/.test(o.sha256)
    && Number.isSafeInteger(o.bytes) && o.bytes > 0 && o.bytes <= 100 * 1024 * 1024,
    'missing or invalid OFAC evidence');
  assert(Array.isArray(input.rows) && input.rows.some(r => r.iso2), 'empty or unresolved weekly input');
  for (const { address, iso2, level } of input.rows) {
    assert(address === getAddress(address) && address !== ZeroAddress, 'bad account');
    assert(iso2 === null || /^[A-Z]{2}$/.test(iso2), 'invalid jurisdiction');
    assert.equal(level, highRisk.has(iso2) ? 'blacklist' : monitored.has(iso2) ? 'greylist' : 'none',
      'classification changed');
  }
}

function plan(rows, profiles, now) {
  assert(rows.length === profiles.length && new Set(rows.map(r => getAddress(r.address))).size === rows.length,
    'incomplete or duplicate profiles');
  const updates = [];
  for (const [index, { address, iso2, level }] of rows.entries()) {
    const p = profiles[index];
    assert(getAddress(address) === p.address && p.address !== ZeroAddress, 'wrong address');
    assert(p.exists === true && p.confidence === 100 && p.score === 100 && p.tier === 4
      && p.sanctioned === true && p.updated > 0 && p.updated <= now,
      'not a current confirmed profile');
    assert(p.tags.every(t => isHexString(t, 32)) && p.tags.length <= 10 &&
      [tag('OFAC_SDN_ADVANCED'), tag('OFAC_SDN')].some(t => p.tags.includes(t)), 'no live OFAC tag');
    if (iso2 === null && level === 'none') continue;
    assert(/^[A-Z]{2}$/.test(iso2) && Object.hasOwn(labels, level), 'invalid enrichment');
    const proposed = [...labels[level], 'country:' + iso2].map(tag);
    for (const raw of p.tags) {
      let value;
      try { value = decodeBytes32String(raw); } catch { continue; }
      if (/^(country:|fatf-)/.test(value)) assert(proposed.includes(raw), 'conflicting classification');
    }
    const additions = proposed.filter(t => !p.tags.includes(t));
    if (!additions.length) continue;
    assert(now - p.updated >= 3600 && additions.length + p.tags.length <= 10, 'cooldown or tag limit');
    updates.push({ ...p, tags: [...p.tags, ...additions] });
  }
  return updates;
}

function batches(updates) {
  assert(updates.length <= MAX_ROWS, 'weekly update limit');
  const result = [];
  for (let i = 0; i < updates.length; i += 20) {
    const rows = updates.slice(i, i + 20);
    const data = abi.encodeFunctionData('batchUpdateRiskProfiles', [
      rows.map(p => p.address), rows.map(p => p.score), rows.map(p => p.tier),
      rows.map(p => p.sanctioned), rows.map(p => p.tags),
    ]);
    result.push({ rows, data });
  }
  return result;
}

function digest(sets) {
  return keccak256(concat(sets.map(b => keccak256(b.data))));
}

function price(estimates) {
  assert(estimates.length <= MAX_BATCHES, 'weekly batch limit');
  let total = 0n;
  return estimates.map(estimate => {
    const gasLimit = (estimate * 12n + 9n) / 10n;
    assert(estimate >= 21_000n && gasLimit <= 16_000_000n, 'gas limit');
    const maximumWei = gasLimit * MAX_FEE;
    total += maximumWei;
    assert(total <= BUDGET, 'weekly budget exceeded');
    return { gasLimit, maxFeePerGas: MAX_FEE, maxPriorityFeePerGas: TIP, maximumWei };
  });
}

function verifyState(expected, actual, timestamp) {
  assert(expected.length === actual.length && expected.length > 0, 'incomplete readback');
  for (const [i, p] of expected.entries()) {
    assert(timestamp > p.updated, 'stale update');
    assert.deepEqual(actual[i], { ...p, updated: timestamp }, 'weekly post-state mismatch');
  }
}

module.exports = { abi, checkInput, plan, batches, digest, price, verifyState, MAX_FEE, TIP };
