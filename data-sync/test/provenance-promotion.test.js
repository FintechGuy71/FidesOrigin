'use strict';

const { test } = require('node:test');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DailySyncService } = require('../scripts/daily-sync');
const { compareWithPrevious, writeProvenance } = require('../src/provenance');

function fixture(t) {
  const { join } = path;
  const cache = path.resolve(__dirname, '../cache');
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'daily-baseline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(path, 'join', (...parts) => {
    const file = join(...parts);
    return file.startsWith(cache + path.sep) ? join(dir, path.relative(cache, file)) : file;
  });
  const snapshotDir = join(dir, 'provenance');
  fs.mkdirSync(snapshotDir);
  const service = new DailySyncService();
  Object.assign(service, {
    init: async () => {}, loadLocalCache: () => [], loadChainalysisCache: () => [],
    fetchHMT: async () => [], fetchOpenSanctions: async () => [], fetchScamSniffer: async () => [],
    saveDatabase: () => {}, writeLog: () => {},
  });
  t.mock.method(require('../src/alertManager'), 'sendAlert', async () => {});
  return { service, snapshotDir, dir };
}

const rows = (source, count) => Array.from({ length: count }, (_, i) => ({
  address: '0x' + (i + 1).toString(16).padStart(40, '0'), source, riskScore: 100, reason: 'Sanctioned',
}));

test('an online preview cannot lower the baseline used to detect the next OFAC drop', async t => {
  const { service, snapshotDir } = fixture(t);
  writeProvenance('ofac', { accepted: 124 }, snapshotDir);
  service.primarySourceOk = true;
  service.fetchOFAC = async () => rows('OFAC_SDN_ADVANCED', 100);
  const preview = await service.run(true);
  assert.equal(preview.provenance.ofac.accepted, 100);
  assert.equal(preview.provenance.ofac.previousCount, 124);
  const next = compareWithPrevious('ofac', 60, { snapshotDir });
  assert.equal(next.previous, 124);
  assert.equal(next.ok, false);
});

test('a static or mixed batch remains available for coverage but cannot update a live baseline', t => {
  const { service, snapshotDir } = fixture(t);
  for (const [id, tag] of [
    ['ofac', 'OFAC_SDN_ADVANCED_STATIC'], ['ofac', 'STATIC_CACHE'], ['ofac', 'STATIC_SNAPSHOT'],
    ['hmt', 'HMT_OFSI_STATIC'], ['openSanctions', 'OPEN_SANCTIONS_STATIC'],
  ]) {
    writeProvenance(id, { accepted: 124 }, snapshotDir);
    const cached = rows(tag, 100);
    assert.equal(service.validateSource(id, cached).length, 100);
    assert.equal(compareWithPrevious(id, 60, { snapshotDir }).previous, 124, tag);
  }
  const mixed = rows('HMT_OFSI', 100);
  mixed.at(-1).source = 'HMT_OFSI_STATIC';
  service.validateSource('hmt', mixed);
  assert.equal(compareWithPrevious('hmt', 60, { snapshotDir }).previous, 124);
});

test('failed validation never bootstraps or resets the last valid source count', t => {
  const { service, snapshotDir } = fixture(t);
  const valid = rows('OFAC_SDN_ADVANCED', 124);
  const compare = () => compareWithPrevious('ofac', 60, { snapshotDir });
  service.validateSource('ofac', valid.slice(0, 49));
  assert.equal(compare().previous, null);
  service.validateSource('ofac', valid);
  assert.equal(compare().previous, 124);
  const smaller = valid.slice(0, 100);
  for (const invalid of [
    valid.slice(0, 60), [...smaller, { address: 'broken' }], [...smaller, smaller[0]],
    rows('OPEN_SANCTIONS', 100), [],
  ]) {
    service.validateSource('ofac', invalid);
    assert.equal(compare().previous, 124);
    assert.equal(compare().ok, false);
  }
  service.validateSource('ofac', smaller);
  assert.equal(compare().previous, 100);
});

test('rejected records remain auditable without editing the official baseline', t => {
  const { service, snapshotDir } = fixture(t);
  const baseline = writeProvenance('ofac', { accepted: 124 }, snapshotDir);
  const previous = fs.readFileSync(baseline, 'utf8');
  const malformed = [...rows('OFAC_SDN_ADVANCED', 100), { address: 'broken' }];
  service.validateSource('ofac', malformed);
  assert.equal(fs.readFileSync(baseline, 'utf8'), previous);
  const report = JSON.parse(fs.readFileSync(path.join(snapshotDir, 'rejected-ofac.json'), 'utf8'));
  assert.equal(report.rejected, 1);
  assert.equal(report.rejectedSamples[0].address, 'broken');
});

test('previews inspect current secondary feeds without replacing any recovery snapshots', async t => {
  const { service, snapshotDir, dir } = fixture(t);
  service.primarySourceOk = true;
  service.fetchOFAC = async () => rows('OFAC_SDN_ADVANCED', 100);
  delete service.fetchHMT;
  delete service.fetchOpenSanctions;
  delete service.fetchScamSniffer;
  const previous = ['hmt-eth-source.txt', 'open-sanctions-source.txt', 'scam-sniffer-source.txt'];
  for (const name of previous) fs.writeFileSync(path.join(dir, name), 'last good');
  const wallets = rows('HMT_OFSI', 100).map(r => r.address);
  t.mock.method(require('axios'), 'get', async () => ({ status: 200, data: JSON.stringify(wallets) }));
  t.mock.method(require('../src/services/resilientDownload'), 'downloadWithResume', async (_, file) => {
    const text = file.endsWith('uk-sanctions-list.csv')
      ? 'Name 1,Other Information\nname,' + wallets[0]
      : 'id,schema,name\n' + wallets.map((addr, i) => i + ',CryptoWallet,' + addr).join('\n');
    fs.writeFileSync(file, text);
    return { sha256: createHash('sha256').update(text).digest('hex') };
  });
  const preview = await service.run(true);
  assert.deepEqual(preview.sources, { ofac: 100, hmt: 1, openSanctions: 100, scamSniffer: 100 });
  for (const name of previous) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), 'last good', name);
  assert.deepEqual(fs.readdirSync(snapshotDir), []);
});

test('a repeated live OFAC drop stops before building a partial tree on every attempt', async t => {
  const { service, snapshotDir } = fixture(t);
  writeProvenance('ofac', { accepted: 124 }, snapshotDir);
  service.primarySourceOk = true;
  service.fetchOFAC = async () => rows('OFAC_SDN_ADVANCED', 60);
  service.buildMerkleTree = () => assert.fail('constructed partial tree');
  for (let i = 0; i < 2; i++) {
    await assert.rejects(service.run(false), /OFAC.*validation/i);
    assert.equal(compareWithPrevious('ofac', 60, { snapshotDir }).previous, 124);
  }
});

test('an online secondary snapshot advances only after cross-run validation', async t => {
  const { service, snapshotDir, dir } = fixture(t);
  service.primarySourceOk = true;
  service.fetchOFAC = async () => rows('OFAC_SDN_ADVANCED', 100);
  delete service.fetchHMT;
  const file = path.join(dir, 'hmt-eth-source.txt');
  fs.writeFileSync(file, 'last good');
  writeProvenance('hmt', { accepted: 6 }, snapshotDir);
  const wallets = rows('HMT_OFSI', 5).map(r => r.address);
  let count = 3;
  t.mock.method(require('../src/services/resilientDownload'), 'downloadWithResume', async (_, name) => {
    const text = 'Name 1,Other Information\n' + wallets.slice(0, count).map(a => 'name,' + a).join('\n');
    fs.writeFileSync(name, text);
    return { sha256: createHash('sha256').update(text).digest('hex') };
  });
  service.buildMerkleTree = () => { throw Error('stop before external writes'); };
  await assert.rejects(service.run(false), /stop before external writes/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'last good');
  assert.equal(compareWithPrevious('hmt', 3, { snapshotDir }).previous, 6);
  count = 5;
  await assert.rejects(service.run(false), /stop before external writes/);
  assert.equal(fs.readFileSync(file, 'utf8'), wallets.join('\n') + '\n');
  assert.equal(compareWithPrevious('hmt', 3, { snapshotDir }).previous, 5);
});
