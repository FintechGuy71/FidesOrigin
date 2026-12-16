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
    documents: ['https://www.gov.uk/api/content/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2/money-laundering-advisory-notice-high-risk-third-countries--2',
      'https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates'].map(url => ({ url,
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

test('a later issue needs the correct plenary, three current official documents and both statements',()=>{
  const now=Date.parse('2027-03-01T04:00Z');
  const root='https://www.fatf-gafi.org/content/fatf-gafi/en/publications/High-risk-and-other-monitored-jurisdictions/';
  const item={onlineVerified:true,rows:[{address,iso2:'US',level:'greylist'}],
    ofac:{version:'20270301004102-dcp',checksum:'1'.repeat(40),bytes:444,sha256:'2'.repeat(64),checkedAt:new Date(now).toISOString()},
    verification:{source:'fatf-index+hm-treasury+anguilla-fiu',checkedAt:new Date(now).toISOString(),asOf:'2027-02-26',
      validUntil:'2027-06-21T00:00:00.000Z',issue:{blacklist:['IR','KP','MM'],greylist:'AO BA BO CM HT IQ KE KW LA LB NP PG SS SY US VE VG VN YE'.split(' '),
      statements:{blacklist:root+'call-for-action-february-2027.html',greylist:root+'increased-monitoring-february-2027.html'}},
      documents:['https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html',
      'https://www.gov.uk/api/content/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2/money-laundering-advisory-notice-high-risk-third-countries--2',
      'https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates'].map(url=>({url,date:new Date(now).toUTCString(),sha256:'a'.repeat(64)}))}};
  checkInput(item,now);
  for(const mutation of [v=>v.asOf='2027-02-18',v=>v.validUntil='2028-01-01T00:00:00.000Z',
      v=>v.documents.pop(),v=>v.documents[0].url+='?fake',v=>v.issue.statements.blacklist+='x',
      v=>v.issue.blacklist.pop(),v=>v.issue.greylist.push('ZZ'),v=>v.issue.greylist.push('IR'),
      v=>v.issue.greylist.push('YE'),v=>v.issue.greylist.reverse()]){
    const copy=structuredClone(item);mutation(copy.verification);assert.throws(()=>checkInput(copy,now));
  }
});

test('future editions require an online FATF calendar and the very next plenary',()=>{
  const {checkedLists}=require('../src/weeklyIssue');
  const root='https://www.fatf-gafi.org/content/fatf-gafi/en/publications/High-risk-and-other-monitored-jurisdictions/';
  const v={source:'fatf-index+hm-treasury+anguilla-fiu',asOf:'2028-10-27',
    validUntil:'2029-02-19T00:00:00.000Z',issue:{blacklist:['IR','KP','MM'],
    greylist:'AO BA BO CM HT IQ KE KW LA LB NP PG SS SY VE VG VN YE'.split(' '),
    statements:{blacklist:root+'call-for-action-october-2028.html',greylist:root+'increased-monitoring-october-2028.html'}},
    documents:['https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html',
      'https://www.gov.uk/api/content/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2/money-laundering-advisory-notice-high-risk-third-countries--2',
      'https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates',
      'https://www.fatf-gafi.org/en/calendars/events.html'].map(url=>({url}))};
  const check = value => checkedLists(value,Date.parse('2028-11-01'));
  assert.deepEqual(check(v).blacklist,v.issue.blacklist);
  for(const patch of [{asOf:'2028-10-20'},{asOf:'2028-10-28'},{documents:v.documents.slice(0,3)},
    {validUntil:'2029-02-20T00:00:00.000Z'},{validUntil:'2029-06-18T00:00:00.000Z'},
    {validUntil:'2029-02-19T00:00:00.001Z'},{validUntil:'2030-02-18T00:00:00.000Z'}])
    assert.throws(()=>check({...v,...patch}));
  assert.throws(()=>checkedLists(v,Date.parse(v.validUntil)));
});
