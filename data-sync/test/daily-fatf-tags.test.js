'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Interface, encodeBytes32String, id } = require('ethers');
const { diffAgainstChain, syncProfilesToChain } = require('../src/chainProfileSync');
const { makePlan, RISK } = require('../src/sepoliaPermissions');

const address = '0x' + '1'.repeat(40);
const daily = { address, riskScore: 100, tier: 4, sources: ['OFAC_SDN_ADVANCED'] };

function registry(tags, sanctioned = true, lastUpdated = 100n) {
  return {
    getRiskProfile: async () => [100n, 4n, tags.map(encodeBytes32String), lastUpdated, sanctioned],
  };
}

test('daily diff leaves weekly FATF tags on a live sanctioned OFAC profile', async () => {
  const contract = registry(['OFAC_SDN_ADVANCED', 'sanctioned', 'fatf-blacklist']);
  const result = await diffAgainstChain(contract, [daily]);
  assert.equal(result.changed.length, 0);
});

test('fresh sources replace old ones while only recognized weekly tags survive the merge', async () => {
  const contract = registry([
    'OFAC_SDN', 'HMT_OFSI', 'sanctioned', 'fatf-greylist', 'fatf-increased-monitoring',
    'country:CN', 'entity:示例实体名称测试', 'untrusted', 'fatf-greylist', 'country:cn',
  ]);
  const entry = { ...daily, tags: ['country:XX', 'forged'], sources: ['OFAC_SDN_ADVANCED', 'OPEN_SANCTIONS'] };
  const before = structuredClone(entry);
  const { changed } = await diffAgainstChain(contract, [entry]);
  assert.deepEqual(changed[0].target, {
    riskScore: 100, tier: 4, sanctioned: true,
    tags: [
      'OFAC_SDN_ADVANCED', 'OPEN_SANCTIONS', 'country:CN', 'entity:示例实体名称测试',
      'fatf-greylist', 'fatf-increased-monitoring', 'sanctioned',
    ],
  });
  assert.deepEqual(entry, before);
});

test('a fresh source that would push ten valid tags over the contract cap stops the run', async () => {
  const contract = registry([
    'OFAC_SDN_ADVANCED', 'sanctioned', 'fatf-greylist', 'fatf-increased-monitoring',
    'country:CN', 'entity:示例', 'fatf-blacklist', 'fatf-call-for-action', 'country:US', 'entity:A',
  ]);
  assert.equal((await diffAgainstChain(contract, [daily])).unchanged, 1);
  const entry = { ...daily, sources: ['OFAC_SDN_ADVANCED', 'OPEN_SANCTIONS'] };
  await assert.rejects(syncProfilesToChain(contract, [entry], { dryRun: true }), /MAX_TAGS_PER_ADDRESS/);
});

test('post-write verification detects a missing weekly tag even after a successful receipt', async () => {
  const contract = registry(['OFAC_SDN_ADVANCED', 'sanctioned', 'HMT_OFSI', 'fatf-blacklist']);
  let submitted;
  contract.batchUpdateRiskProfiles = async (...args) => {
    submitted = args[4];
    contract.getRiskProfile = registry(['OFAC_SDN_ADVANCED', 'sanctioned']).getRiskProfile;
    return {
      hash: '0x1234',
      wait: async () => ({ status: 1, blockNumber: 123, gasUsed: 90000n, logs: [] }),
    };
  };
  contract.batchUpdateRiskProfiles.estimateGas = async () => 90000n;
  const result = await syncProfilesToChain(contract, [daily]);
  assert.deepEqual(submitted, [['OFAC_SDN_ADVANCED', 'fatf-blacklist', 'sanctioned'].map(encodeBytes32String)]);
  assert.equal(result.postWriteDiffCount, 1);
  assert.equal(result.ok, false);
});

const abi = new Interface([
  'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
]);

function batch(tags) {
  return {
    to: RISK,
    data: abi.encodeFunctionData('batchUpdateRiskProfiles', [
      [address], [100], [4], [true], [tags.map(encodeBytes32String)],
    ]),
  };
}

test('the signing plan uses the same pre-write tags as the diff and rejects altered payloads', async () => {
  const entry = { ...daily, tags: ['country:US'], fatfTags: ['entity:forged'] };
  const contract = registry(['OFAC_SDN', 'fatf-call-for-action', 'country:IR', 'entity:名称', 'unsafe']);
  const { initialProfiles } = await diffAgainstChain(contract, [entry]);
  const plan = makePlan([entry], id('daily'), initialProfiles);
  const approved = ['OFAC_SDN_ADVANCED', 'country:IR', 'entity:名称', 'fatf-call-for-action', 'sanctioned'];
  assert.equal(plan.check(batch(approved)), 'profiles');
  assert.throws(() => plan.check(batch(['OFAC_SDN_ADVANCED', 'sanctioned'])), /profile data changed/);
  for (const forged of ['country:US', 'entity:forged', 'unsafe']) {
    assert.throws(() => plan.check(batch([...approved, forged].sort())), /profile data changed/);
  }
});

test('source strings cannot inject enrichment tags or silently displace a daily source', async () => {
  for (const forged of ['fatf-blacklist', 'country:US', 'entity:forged', 'unsafe', 'SCAM_SNIFFER']) {
    const entry = { ...daily, sources: ['OFAC_SDN_ADVANCED', forged] };
    assert.throws(() => makePlan([entry], id('daily')), /source/);
  }
  const sources = [
    'OFAC_SDN_ADVANCED', 'OFAC_SDN', 'OFAC_SDN_FALLBACK', 'STATIC_CACHE', 'STATIC_SNAPSHOT',
    'HMT_OFSI', 'HMT_OFSI_STATIC', 'OPEN_SANCTIONS', 'OPEN_SANCTIONS_STATIC', 'Chainalysis',
  ];
  const entries = [{ ...daily, sources }];
  await assert.rejects(diffAgainstChain(registry([]), entries), /MAX_TAGS_PER_ADDRESS/);
  assert.throws(() => makePlan(entries, id('daily')), /MAX_TAGS_PER_ADDRESS/);
});

test('daily sync prepares the plan even on a no-op and verifies against the same snapshot', async () => {
  const { DailySyncService } = require('../scripts/daily-sync');
  const service = new DailySyncService();
  service.wallet = {};
  const tags = ['OFAC_SDN_ADVANCED', 'fatf-blacklist', 'sanctioned'];
  service.contract = registry(tags);
  let initialProfiles;
  const result = await service.syncToChain([daily], false, (profiles) => {
    initialProfiles = profiles;
    const plan = makePlan([daily], id('daily'), profiles);
    assert.equal(plan.check(batch(tags)), 'profiles');
  });
  assert.equal(result.toWrite, 0);
  const stripped = registry(['OFAC_SDN_ADVANCED', 'sanctioned']);
  const final = await diffAgainstChain(stripped, [daily], { initialProfiles });
  assert.equal(final.changed.length, 1);
});

test('an unreadable active OFAC profile cannot be overwritten with bare daily tags', async () => {
  const contract = { getRiskProfile: async () => { throw new Error('read unavailable'); } };
  const opts = { retry: { attempts: 1 } };
  await assert.rejects(syncProfilesToChain(contract, [daily], opts), /Profile read failed/);
});

test('a new sync cannot reuse an old verification snapshot to restore removed labels', async () => {
  const stale = registry(['OFAC_SDN_ADVANCED', 'sanctioned', 'country:IR']);
  const { initialProfiles } = await diffAgainstChain(stale, [daily]);
  const current = registry(['OFAC_SDN_ADVANCED', 'sanctioned']);
  const result = await syncProfilesToChain(current, [daily], { dryRun: true, initialProfiles });
  assert.equal(result.toWrite, 0);
});

test('a weekly tag must come from a live sanctioned OFAC profile, never a source string', async () => {
  const active = ['OFAC_SDN_ADVANCED', 'sanctioned', 'fatf-blacklist'];
  const forged = { ...daily, sources: [...daily.sources, 'country:US', 'fatf-blacklist', 'foreign'] };
  for (const [contract, entry] of [
    [registry(active, false), daily],
    [registry(active, true, 0n), daily],
    [registry(['OFAC_SDN_FALLBACK', 'sanctioned', 'fatf-blacklist']), daily],
    [registry(active), { ...daily, sources: ['OPEN_SANCTIONS'] }],
    [registry(active), { ...daily, sanctioned: false }],
    [registry(active, false), forged],
  ]) {
    const { changed } = await diffAgainstChain(contract, [entry]);
    assert.ok(changed[0].target.tags.every(tag => tag === entry.sources[0] || tag === 'sanctioned'));
    assert.equal(changed[0].target.sanctioned, entry.sanctioned ?? true);
  }
});
