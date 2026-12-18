'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const axios = require('axios');
const { DailySyncService } = require('../scripts/daily-sync');
const { SOURCE_REGISTRY, getSource } = require('../src/provenance');

const address = '0x' + 'a'.repeat(40);
const rules = getSource('scamSniffer');
const list = [address, ...Array.from({ length: 299 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'))];
const ofacCount = getSource('ofac').expectMin;
const raw = 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/address.json';
const api = 'https://api.github.com/repos/scamsniffer/scam-database/contents/blacklist/address.json?ref=main';

// An upstream revision is checked against the immutable blob, even in preview tests.
const commit = '3'.repeat(40);
const revision = (url, data) => {
  if (url.includes('/commits?')) return { status: 200, data: JSON.stringify([{
    sha: commit, commit: { committer: { date: '2026-01-01T00:00:00Z' } },
  }]) };
  return { status: 200, data };
};

function isolatedService(t) {
  const { join } = path;
  const cache = path.resolve(__dirname, '../cache');
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'sniffer-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(path, 'join', (...args) => {
    const file = join(...args);
    return file.startsWith(cache + path.sep) ? join(dir, path.relative(cache, file)) : file;
  });
  fs.mkdirSync(join(dir, 'provenance'));
  delete process.env.SCAM_SNIFFER_URL;
  return {
    service: new DailySyncService(),
    snapshot: join(dir, rules.snapshot),
    baseline: join(dir, 'provenance', 'provenance-scamSniffer.json'),
  };
}

// Exercise the daily import through its database boundary, with external writes and chain work stubbed.
function daily(t, service) {
  for (const source of SOURCE_REGISTRY) {
    if (source.id === 'ofac') service[source.method] = async () => list.slice(0, ofacCount)
      .map(address => ({ address, source: 'OFAC_SDN_ADVANCED', riskScore: 100, reason: 'OFAC Sanctioned' }));
    if (source.id === 'hmt') service[source.method] = async () => [{ address: list[ofacCount], source: 'HMT_OFSI_STATIC', riskScore: 100 }];
    if (source.id === 'openSanctions') service[source.method] = async () => [];
  }
  Object.assign(service, {
    primarySourceOk: true, hmtSourceOk: true, openSanctionsOk: true, chainalysisOk: true,
    init: async () => {}, loadChainalysisCache: () => [],
    buildMerkleTree: entries => ({ count: entries.length }), saveDatabase: () => {}, writeLog: () => {},
    syncToChain: async () => ({ ok: true }), syncMerkleRoot: async () => ({ unchanged: true }),
    syncDelisted: async () => ({ addresses: [] }),
  });
  t.mock.method(require('../src/services/chainWriteLock').ChainWriteLock.prototype, 'runExclusive', fn => fn());
  t.mock.method(require('../src/alertManager'), 'sendAlert', async () => {});
  t.mock.method(require('../scripts/verify-daily-runtime'), 'verifyDailyRuntime', async () => ({ pass: true }));
  const batches = [];
  t.mock.method(require('../scripts/push-to-backend-db'), 'pushToBackendDb', async entries => {
    batches.push(entries);
    return { upserted: entries.length, delisted: 0 };
  });
  return batches;
}

test('live and cached sanctions both keep priority over matching phishing records', async t => {
  const { service } = isolatedService(t);
  const batches = daily(t, service);
  t.mock.method(axios, 'get', async url => revision(url, JSON.stringify(list)));
  const result = await service.run(false);
  assert.equal(result.backendDb.status, 'success');
  assert.equal(result.sourceHealth.scamSniffer, true);
  assert.equal(batches.length, 1, 'one atomic database publication');
  assert.deepEqual(batches[0].map(row => row.address), list.slice(0, ofacCount + 1));
  assert.ok(batches[0].slice(0, ofacCount + 1).every(row => row.riskScore === 100));
  assert.equal(service.scamSnifferArchive.address_count, list.length);
  assert.equal(service.scamSnifferArchive.commit, commit);
  assert.equal(service.scamSnifferArchive.updated_at, '2026-01-01T00:00:00Z');
});

test('a cooldown keeps the sanction in the backend despite a matching risk-only record', async t => {
  const { service } = isolatedService(t);
  const batches = daily(t, service);
  const pending = list[ofacCount + 2];
  service.syncDelisted = async () => ({ addresses: [], rateLimited: [{ address: pending }] });
  t.mock.method(axios, 'get', async url => revision(url, JSON.stringify(list)));
  await service.run(false);
  assert.ok(!batches.flat().some(row => row.address === pending));
});

test('the same official GitHub file can supply risk data during a raw content outage', async t => {
  const { service } = isolatedService(t);
  t.mock.method(axios, 'get', async (url, options) => {
    if (url === raw) throw Error('read ECONNRESET');
    const data = JSON.stringify(list.slice(0, rules.expectMin));
    if (url.includes('/commits?')) return revision(url, data);
    assert.ok(url === api || url.endsWith('?ref=' + commit));
    assert.equal(options.headers.Accept, 'application/vnd.github.raw+json');
    return revision(url, data);
  });
  const rows = service.validateSource(rules.id, await service.fetchScamSniffer());
  assert.equal(rows.length, rules.expectMin);
  assert.equal(rows[0].address, address);
  assert.equal(rows[0].riskScore, 0);
  assert.deepEqual(rows[0].sources, ['SCAM_SNIFFER']);
  assert.equal(service.scamSnifferOk, true);
});

test('invalid lists and failed downloads never retain live status or overwrite the previous snapshot', async t => {
  const { service, snapshot, baseline } = isolatedService(t);
  const batches = daily(t, service);
  let reply = { status: 200, data: JSON.stringify(list) };
  t.mock.method(axios, 'get', async url => reply.status === 200 ? revision(url, reply.data) : reply);
  assert.equal((await service.run(false)).sourceHealth.scamSniffer, true);
  const previous = fs.readFileSync(snapshot, 'utf8');
  const history = fs.readFileSync(baseline, 'utf8');
  for (reply of [
    { status: 200, data: JSON.stringify([...list, address]) },
    { status: 206, data: JSON.stringify(['0x' + 'b'.repeat(40)]) },
    { status: 200, data: JSON.stringify([address, '0x' + 'b'.repeat(64)]) },
    { status: 200, data: `<html>error ${address}</html>` },
    { status: 200, data: '[]' },
    { status: 200, data: JSON.stringify(list.slice(0, rules.expectMin - 1)) },
    { status: 200, data: JSON.stringify(list.slice(0, list.length / 2)) },
  ]) {
    batches.length = 0;
    const result = await service.run(false);
    assert.equal(result.sourceHealth.scamSniffer, false);
    assert.equal(result.provenance.scamSniffer.consistencyOk, false);
    assert.equal(result.sources.scamSniffer, 0);
    assert.equal(batches.length, 1, 'only sanctions may be written');
    assert.equal(fs.readFileSync(snapshot, 'utf8'), previous);
    assert.equal(fs.readFileSync(baseline, 'utf8'), history);
  }
});

test('legacy, undated, expired, future or truncated snapshots with fresh mtimes are discarded', async t => {
  const { service, snapshot } = isolatedService(t);
  t.mock.method(axios, 'get', async () => { throw Error('offline'); });
  const now = Date.now();
  const dated = (ms, addresses = list) => JSON.stringify({ fetchedAt: new Date(ms).toISOString(), addresses });
  for (const data of [
    list.join('\n'), JSON.stringify({ addresses: list }), dated(now - (rules.maxAgeHours + 1) * 3600000),
    dated(now + 3600000), dated(now, list.slice(0, rules.expectMin - 1)),
  ]) {
    fs.writeFileSync(snapshot, data);
    assert.equal((await service.fetchScamSniffer()).length, 0);
    assert.equal(service.scamSnifferOk, false);
  }
  fs.writeFileSync(snapshot, dated(now));
  const cached = await service.fetchScamSniffer();
  assert.equal(cached.length, list.length);
  assert.equal(cached[0].fetchedAt, new Date(now).toISOString());
  assert.deepEqual(cached[0].sources, ['SCAM_SNIFFER_STATIC']);
  assert.deepEqual(service.validateSource(rules.id, cached), []);
  assert.equal(service.scamSnifferOk, false);
});

test('a truncated first fetch cannot bootstrap a snapshot or baseline', async t => {
  const { service, snapshot, baseline } = isolatedService(t);
  t.mock.method(axios, 'get', async () => ({ status: 200, data: JSON.stringify([address]) }));
  assert.deepEqual(service.validateSource(rules.id, await service.fetchScamSniffer()), []);
  assert.equal(service.scamSnifferOk, false);
  assert.equal(fs.existsSync(snapshot), false);
  assert.equal(fs.existsSync(baseline), false);
});

test('a delayed or undated online batch cannot be redated on validation', async t => {
  const { service, snapshot } = isolatedService(t);
  t.mock.method(axios, 'get', async url => revision(url, JSON.stringify(list)));
  const rows = await service.fetchScamSniffer();
  const later = Date.now() + (rules.maxAgeHours + 1) * 3600000;
  t.mock.method(Date, 'now', () => later);
  assert.equal(service.validateSource(rules.id, rows).length, 0);
  delete rows[0].fetchedAt;
  assert.equal(service.validateSource(rules.id, rows).length, 0);
  assert.equal(service.scamSnifferOk, false);
  assert.equal(fs.existsSync(snapshot), false);
});

test('an arbitrary URL cannot be relabelled as Scam Sniffer', async t => {
  const { service } = isolatedService(t);
  const url = 'https://example.test/approved.json';
  process.env.SCAM_SNIFFER_URL = url;
  t.after(() => { delete process.env.SCAM_SNIFFER_URL; });
  const requests = [];
  t.mock.method(axios, 'get', async endpoint => { requests.push(endpoint); throw Error('offline'); });
  assert.deepEqual(await service.fetchScamSniffer(), []);
  assert.deepEqual(requests, []);
  assert.equal(service.scamSnifferOk, false);
});

test('a modified main file must agree byte-for-byte with the latest path commit', async t => {
  const { service } = isolatedService(t);
  t.mock.method(axios, 'get', async url => revision(url, JSON.stringify(url.endsWith(commit) ? list.slice(1) : list)));
  assert.deepEqual(await service.fetchScamSniffer(), []);
  assert.equal(service.scamSnifferArchive, null);
});
