'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const fs = require('node:fs');
const { DailySyncService } = require('../scripts/daily-sync');
const downloads = require('../src/services/resilientDownload');

const address = '0x' + 'a'.repeat(40);
const csv = Buffer.from('id,schema,name\nexample,CryptoWallet,' + address + '\n');
const base = 'https://data.opensanctions.org/artifacts/sanctions/';
const version = '20261217134840-jht';
const url = base + version + '/targets.simple.csv';
const sha = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest('hex');

test('UKSL validates the report date and expected official fields without calling ETag a checksum', async t => {
  const service = new DailySyncService();
  const feed = 'Report Date: 17-Dec-2026\nLast Updated,Unique ID,Name 1,Other Information,Address Line 1\n' +
    '17/12/2026,ID-1,private,' + address + ',\n';
  let value = feed;
  let lengthChecked = true;
  t.mock.method(Date, 'now', () => Date.parse('2026-12-17T17:13:00Z'));
  t.mock.method(downloads, 'downloadWithResume', async () => ({
    sha256: sha(value), size: Buffer.byteLength(value), etagMatched: true, lengthChecked,
    lastModified: '2026-12-17T14:15:05.000Z',
  }));
  t.mock.method(fs, 'createReadStream', () => Readable.from([Buffer.from(value)]));
  const collect = () => service.fetchHMT({ saveSnapshot: false });
  assert.equal((await collect()).length, 1);
  assert.equal(service.sourceIntegrity.hmt.reported_on, '2026-12-17');
  assert.equal(service.sourceIntegrity.hmt.http_sha256_verified, false);
  for (value of [feed.replace('17-Dec', '27-Dec'), feed.replace('17-Dec', '31-Nov'),
    feed.replace('Unique ID', 'another'), feed.replace('Report Date:', 'unknown:')]) {
    await assert.rejects(collect(), /CSV rejected/);
    assert.equal(service.hmtSourceOk, false);
    assert.equal(service.documents.hmt, undefined);
  }
  value = feed;
  lengthChecked = false;
  await assert.rejects(collect(), /CSV rejected/);
});

function snapshot() {
  return {
    name: 'sanctions', version, last_export: '2026-12-17T13:48:40',
    result: 'success', disabled: false, index_url: base + version + '/index.json',
    resources: [{ name: 'targets.simple.csv', url, checksum: sha(csv, 'sha1'), size: csv.length }],
  };
}

function fixture(t, index) {
  const service = new DailySyncService();
  t.mock.method(Date, 'now', () => Date.parse('2026-12-17T17:13:00Z'));
  const calls = [];
  t.mock.method(downloads, 'downloadTextWithResume', async target => {
    calls.push(target);
    const text = JSON.stringify(index);
    return { text, metadata: { sha256: sha(text) } };
  });
  t.mock.method(downloads, 'downloadWithResume', async target => {
    calls.push(target);
    return { sha256: sha(csv), size: csv.length };
  });
  t.mock.method(fs, 'createReadStream', () => Readable.from([csv]));
  return { service, calls, collect: () => service.fetchOpenSanctions({ saveSnapshot: false }) };
}

test('OpenSanctions verifies the exact named artifact at the index version using published SHA-1 and size', async t => {
  const index = snapshot();
  const { service, calls, collect } = fixture(t, index);
  assert.deepEqual((await collect()).map(r => r.address), [address]);
  assert.deepEqual(calls, ['https://data.opensanctions.org/datasets/latest/sanctions/index.json', url]);
  assert.equal(service.documents.openSanctions, sha(csv));
  assert.equal(service.sourceIntegrity.openSanctions.upstream_checksum, sha(csv, 'sha1'));
  assert.equal(service.sourceIntegrity.openSanctions.version, version);
  index.resources[0].checksum = 'b'.repeat(40);
  await assert.rejects(collect(), /CSV rejected/);
  assert.equal(service.openSanctionsOk, false);
  assert.equal(service.documents.openSanctions, undefined);
});

test('a stale, foreign, ambiguous or failed index never supplies a download target', async t => {
  const index = snapshot();
  const { calls, collect } = fixture(t, index);
  for (const change of [
    entry => { entry.name = 'default'; },
    entry => { entry.last_export = '2026-12-13T13:48:40'; },
    entry => { entry.last_export = '2026-12-17T20:48:40'; },
    entry => { entry.last_export = '2026-11-31T00:00:00'; },
    entry => { entry.version = '../invalid'; },
    entry => { entry.result = 'failed'; },
    entry => { entry.disabled = true; },
    entry => { entry.resources.push(entry.resources[0]); },
    entry => { entry.resources[0].url = url + '?some-secret'; },
    entry => { entry.resources[0].url = url.replace('https://', 'http://'); },
    entry => { entry.resources[0].url = url.replace('data.opensanctions.org', 'untrusted.test'); },
    entry => { entry.resources[0].url = url.replace(version, '20261217114513-abc'); },
    entry => { entry.resources[0].size = 0; },
    entry => { entry.resources[0].checksum = 'a'.repeat(39); },
  ]) {
    Object.assign(index, snapshot());
    calls.length = 0;
    change(index);
    await assert.rejects(collect(), /invalid or stale export index/);
    assert.equal(calls.length, 1);
  }
  Object.assign(index, snapshot());
  index.resources[0].size++;
  await assert.rejects(collect(), /published export/);
});
