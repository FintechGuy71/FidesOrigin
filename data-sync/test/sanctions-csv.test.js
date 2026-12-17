'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const { DailySyncService, extractHmtAddresses } = require('../scripts/daily-sync');
const downloads = require('../src/services/resilientDownload');

const a = '0x' + 'Ab'.repeat(20);
const b = '0x' + '12'.repeat(20);
const ukHeader = 'Unique ID,Name 1,Other Information,Address Line 1';
const openHeader = '"id","schema","name","identifiers"';

function fixture(t) {
  // Exercise the legacy mirror layouts here. The official UKSL and pinned
  // OpenSanctions index are covered separately in source-index.test.js.
  t.mock.property(process, 'env', {
    ...process.env, HMT_URL: 'https://mirror.example.test/uk.csv',
    OPEN_SANCTIONS_URL: 'https://mirror.example.test/open.csv',
  });
  const service = new DailySyncService();
  let data, sha256;
  const snapshots = new Map();
  t.mock.method(downloads, 'downloadTextWithResume', async () => assert.fail('read a whole sanctions CSV'));
  t.mock.method(downloads, 'downloadWithResume', async () => {
    if (!data) throw Error('offline');
    return { sha256 };
  });
  t.mock.method(fs, 'createReadStream', () => Readable.from([...data].map(byte => Buffer.from([byte]))));
  t.mock.method(fs, 'writeFileSync', (name, text) => snapshots.set(path.basename(name), text));
  t.mock.method(fs, 'existsSync', name => snapshots.has(path.basename(name)));
  t.mock.method(fs, 'readFileSync', name => snapshots.get(path.basename(name)));
  t.mock.method(fs, 'statSync', () => ({ mtimeMs: Date.now() }));
  return {
    service, snapshots,
    supply(text, digest) {
      if (text == null) { data = null; return; }
      data = Buffer.from(text);
      sha256 = digest ?? createHash('sha256').update(data).digest('hex');
    },
  };
}

test('UKSL streams BOM, metadata, quoted newlines, escapes and alias rows across byte boundaries', async t => {
  const { service, supply, snapshots } = fixture(t);
  supply(`\uFEFFReport Date: 15-Dec-2026\r\n\r\n${ukHeader}\r\n` +
    `1,"甲, ""乙""","wallets:\r\n${a}",\r\n1,alias,${a.toLowerCase()},${b}`);
  const rows = await service.fetchHMT();
  assert.deepEqual(rows.map(r => r.address), [a.toLowerCase(), b]);
  assert.ok(rows.every(r => r.source === 'HMT_OFSI'));
  assert.equal(service.hmtSourceOk, true);
  assert.equal(snapshots.get('hmt-eth-source.txt'), a.toLowerCase() + '\n' + b + '\n');
  supply(`Last Updated,"01/01/2026"\nName 1,Address 1,Other Information\nA,${b},\n`);
  assert.deepEqual((await service.fetchHMT()).map(r => r.address), [b]);
});

test('OpenSanctions streams all columns including wallet IDs and names with embedded CSV newlines', async t => {
  const { service, supply } = fixture(t);
  supply(`\uFEFF${openHeader}\n"${a}","CryptoWallet","备注, ""a""\n${b}","${a.toLowerCase()}"\r\n`);
  const rows = await service.fetchOpenSanctions();
  assert.deepEqual(rows.map(r => r.address), [a.toLowerCase(), b]);
  assert.ok(rows.every(r => r.source === 'OPEN_SANCTIONS'));
  assert.equal(service.openSanctionsOk, true);
});

test('UKSL counts a repeated wallet glued to itself once without slicing malformed tokens or hashes', () => {
  const read = text => extractHmtAddresses([{ 'Other Information': 'Crypto addresses: ' + text }]);
  assert.deepEqual(read(b + ' ' + a + a), [b, a.toLowerCase()]);
  assert.deepEqual(read(a + b), [a.toLowerCase(), b]);
  // The UKSL feed repeats the last address immediately before more text.
  // A second full 0x token terminates the first. Check the last token separately.
  assert.deepEqual(read(b + ' ' + a + a + 'Byex is associated'), [b, a.toLowerCase()]);
  for (const tail of ['a', '0x', 'xyz', 'b'.repeat(24), 'A1']) {
    assert.deepEqual(read(a + b + tail), [a.toLowerCase()]);
  }
  for (const bad of [a + 'f', a + 'xyz', a + 'b'.repeat(24), a + '0x1234', 'f' + a + b, '1' + a + b]) {
    assert.deepEqual(read(bad), []);
  }
});

test('a malformed downloaded row stops the daily import before computing a partial root', async t => {
  const { service, supply } = fixture(t);
  Object.assign(service, {
    init: async () => {}, primarySourceOk: true,
    fetchOFAC: async () => [{ address: b, source: 'OFAC_SDN_ADVANCED', riskScore: 100 }],
    fetchOpenSanctions: async () => [], fetchScamSniffer: async () => [],
    validateSource: (_, rows) => rows, loadChainalysisCache: () => [],
    buildMerkleTree: () => assert.fail('partial tree'),
  });
  supply(ukHeader + '\n1,x,' + a + ',\n2,short');
  await assert.rejects(service.run(false), /CSV rejected/);
  await assert.rejects(service.run(true), /CSV rejected/);
});

for (const [method, flag, header] of [
  ['fetchHMT', 'hmtSourceOk', ukHeader],
  ['fetchOpenSanctions', 'openSanctionsOk', openHeader],
]) {
  test(method + ' rejects malformed rows even after valid addresses and never refreshes a snapshot on failure', async t => {
    const { service, supply, snapshots } = fixture(t);
    supply(header + '\n1,x,' + a + ',\r\n');
    await service[method]();
    const previous = [...snapshots];
    assert.equal(previous.length, 1);
    const good = header + '\r\n1,x,' + b + ',\r\n';
    for (const invalid of [
      good + '2,x,short', good + '2,x,extra,,', good + '2,x,"unclosed,',
      good + '2,x,"quoted"garbage,', good + '2,x,un"quoted,',
      Buffer.concat([Buffer.from(good), Buffer.from([0xff])]),
      header + '\n1,x,,', 'bad,columns,only,here\n1,x,' + b + ',',
      Buffer.concat([Buffer.from(good), Buffer.from([0xe9])]),
    ]) {
      supply(invalid);
      await assert.rejects(service[method](), /CSV rejected/);
      assert.equal(service[flag], false);
      assert.deepEqual([...snapshots], previous);
    }
    supply(good, '0'.repeat(64));
    await assert.rejects(service[method](), /digest/);
    assert.deepEqual([...snapshots], previous);
    // A transport outage may still use the earlier, independently parsed snapshot.
    supply(null);
    const cached = await service[method]();
    assert.deepEqual(cached.map(row => row.address), [a.toLowerCase()]);
    assert.match(cached[0].source, /_STATIC$/);
    assert.equal(service[flag], false, 'mtime cannot make an offline snapshot an online source');
  });
}

test('the live evidence links a wallet to its specific source row without retaining names or raw CSV', async t => {
  const { service, supply } = fixture(t);
  const uk = ukHeader + ',Date Designated\nGB0009,Private Name,' + b + ',,03/02/2025\n';
  supply(uk);
  await service.fetchHMT();
  assert.equal(service.documents.hmt, createHash('sha256').update(uk).digest('hex'));
  assert.equal(service.sourceFacts.hmt[b][0].record_id, 'GB0009');
  assert.equal(service.sourceFacts.hmt[b][0].designated_on, '2025-02-03');
  assert.deepEqual(service.sourceFacts.hmt[b][0].fields, ['Other Information']);
  assert.equal(service.sourceFacts.hmt[b][0].effective_at, null);
  supply(openHeader + '\nwallet-42,CryptoWallet,Private Name,' + b + '\n');
  await service.fetchOpenSanctions();
  assert.equal(service.sourceFacts.openSanctions[b][0].record_id, 'wallet-42');
  assert.deepEqual(service.sourceFacts.openSanctions[b][0].fields, ['identifiers']);
  assert.ok(!JSON.stringify(service.sourceFacts).includes('Private Name'));
});
