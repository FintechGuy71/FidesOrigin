'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { DailySyncService } = require('../scripts/daily-sync');

const address = '0x' + 'a'.repeat(40);
const other = '0x' + 'b'.repeat(40);
const extra = '0x' + 'c'.repeat(40);
const fetchedAt = new Date(Date.now() - 60000).toISOString();
const daily = {
  address, source: 'OFAC_SDN_ADVANCED', riskScore: 80,
  provenance: { authority: 'official', category: 'sanction', degraded: false },
};

function cacheFile(t) {
  t.mock.property(process, 'env', { ...process.env, GITHUB_ACTIONS: 'false', CHAINALYSIS_CACHE_SHA256: '' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chainalysis-test-'));
  const file = path.join(dir, 'snapshot.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return file;
}

test('Actions accepts only the independently pinned original cache and never exposes its contents', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  const raw = JSON.stringify(snapshot());
  process.env.GITHUB_ACTIONS = 'true';
  const read = () => service.loadChainalysisCache([[daily]], file);
  assert.deepEqual(read(), []);
  assert.equal(service.chainalysisCache.status, 'missing');
  fs.writeFileSync(file, raw);
  assert.deepEqual(read(), []);
  assert.equal(service.chainalysisCache.status, 'unverified');
  process.env.CHAINALYSIS_CACHE_SHA256 = createHash('sha256').update(raw).digest('hex');
  assert.deepEqual(read().map(r => r.address), [address]);
  assert.equal(service.chainalysisCache.digestVerified, true);
  assert.deepEqual(Object.keys(service.chainalysisCache).sort(),
    ['digestVerified', 'fetchedAt', 'matched', 'positive', 'screened', 'status']);
  fs.writeFileSync(file, raw + '\n');
  assert.deepEqual(read(), []);
  assert.equal(service.chainalysisCache.status, 'digest-mismatch');
  assert.equal(service.chainalysisOk, false);
});

test('duplicate cache keys cannot turn a partial batch into a positive result', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  for (const raw of [
    JSON.stringify(snapshot()).replace('"complete":true', '"complete":false,"complete":true'),
    JSON.stringify(snapshot()).replace('"isSanctioned":true', '"isSanctio\\u006eed":false,"isSanctioned":true'),
  ]) {
    fs.writeFileSync(file, raw);
    assert.deepEqual(service.loadChainalysisCache([[daily]], file), []);
    assert.equal(service.chainalysisOk, false);
  }
});

function snapshot(overrides) {
  return {
    source: 'Chainalysis',
    complete: true,
    fetchedAt,
    results: [
      { address: '0x' + 'A'.repeat(40), isSanctioned: true },
      { address: other, isSanctioned: false },
      { address: extra, isSanctioned: true },
    ],
    ...overrides,
  };
}

test('only corroborates fresh daily sanctions without changing scores or the address set', t => {
  const file = cacheFile(t);
  fs.writeFileSync(file, JSON.stringify(snapshot()));
  const service = new DailySyncService();
  const sources = [[daily, { ...daily, address: other }], [{ ...daily, source: 'HMT_OFSI' }]];
  const matches = service.loadChainalysisCache(sources, file);
  const merged = service.mergeData([...sources, matches]);
  assert.deepEqual(merged.map(item => [item.address, item.riskScore, item.sources]), [
    [address, 80, ['OFAC_SDN_ADVANCED', 'HMT_OFSI', 'Chainalysis']],
    [other, 80, ['OFAC_SDN_ADVANCED']],
  ]);
  assert.deepEqual(merged[0].provenance.sources.at(-1), {
    source: 'Chainalysis', authority: 'security-vendor', fetchedAt,
  });
  assert.equal(service.chainalysisOk, true);
  assert.deepEqual(service.chainalysisCache, {
    status: 'ok', fetchedAt, screened: 3, positive: 2, matched: 1,
  });
});

test('incomplete, foreign, legacy and malformed files clear prior coverage without a partial merge', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  fs.writeFileSync(file, JSON.stringify(snapshot()));
  assert.equal(service.loadChainalysisCache([[daily]], file).length, 1);
  for (const input of [
    [address], { ethereum: [address] }, null,
    snapshot({ source: 'OFAC' }), snapshot({ complete: 'false' }),
    snapshot({ results: [] }), snapshot({ errors: ['interrupted'] }),
    ...[
      null, { address: other, isSanctioned: 'false' }, { address: other },
      { address, isSanctioned: false }, { address: other, isSanctioned: true, source: 'OFAC' },
      ...['0x' + '0'.repeat(40), '0x' + 'd'.repeat(64), 'bad', 456].map(value => ({
        address: value, isSanctioned: true,
      })),
    ].map(row => snapshot({ results: [{ address, isSanctioned: true }, row] })),
  ]) {
    fs.writeFileSync(file, JSON.stringify(input));
    assert.deepEqual(service.loadChainalysisCache([[daily]], file), []);
    assert.equal(service.chainalysisOk, false);
    assert.equal(service.chainalysisCache.status, 'invalid');
  }
  fs.writeFileSync(file, '{"source":');
  assert.deepEqual(service.loadChainalysisCache([[daily]], file), []);
  assert.equal(service.chainalysisCache.status, 'unreadable');
  fs.unlinkSync(file);
  assert.deepEqual(service.loadChainalysisCache([[daily]], file), []);
  assert.equal(service.chainalysisCache.status, 'missing');
});

test('restoring an old cache cannot refresh the original 48-hour window', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  const now = Date.parse('2026-03-01T12:00:00.000Z');
  t.mock.method(Date, 'now', () => now);
  for (const [timestamp, status] of [
    ['2026-02-27T12:00:00.000Z', 'ok'],
    ['2026-02-27T11:59:59.999Z', 'stale'],
    ['2026-03-01T12:00:00.001Z', 'future'],
    ['2026-02-29T10:00:00.000Z', 'invalid'],
    ['2026-03-01 10:00:00', 'invalid'],
    [undefined, 'invalid'],
  ]) {
    fs.writeFileSync(file, JSON.stringify(snapshot({ fetchedAt: timestamp })));
    const matches = service.loadChainalysisCache([[daily]], file);
    assert.equal(service.chainalysisCache.status, status);
    assert.equal(matches.length, status === 'ok' ? 1 : 0);
    assert.equal(service.chainalysisOk, status === 'ok');
  }
});

test('a positive without a live, independently confirmed sanction cannot establish coverage', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  fs.writeFileSync(file, JSON.stringify(snapshot()));
  const candidates = [
    { address, source: 'LOCAL_CACHE' },
    { ...daily, source: 'HMT_OFSI_STATIC', provenance: { ...daily.provenance, degraded: true } },
    { ...daily, provenance: { ...daily.provenance, lowConfidence: true } },
    { ...daily, source: 'SCAM_SNIFFER', provenance: { ...daily.provenance, category: 'risk' } },
    { ...daily, source: 'Chainalysis', provenance: { ...daily.provenance, authority: 'security-vendor' } },
    { ...daily, address: other },
  ];
  assert.deepEqual(service.loadChainalysisCache([candidates], file), []);
  assert.equal(service.chainalysisOk, false);
  assert.equal(service.chainalysisCache.status, 'no-match');
});

test('a successful primary OFAC collection excludes addresses found only in old local snapshots', async t => {
  const downloader = require('../src/services/resilientDownload');
  const service = new DailySyncService();
  const text = '<Sanctions><DateOfIssue CalendarTypeID="1"><Year>2025</Year><Month>9</Month><Day>7</Day></DateOfIssue>'
    + '<FeatureType ID="345">Digital Currency Address - ETH</FeatureType>'
    + '<Feature FeatureTypeID="345">' + address + '</Feature></Sanctions>';
  t.mock.method(downloader, 'downloadWithResume', async () => ({
    sha256: require('node:crypto').createHash('sha256').update(text).digest('hex'), digestVerified: true, resumed: false,
  }));
  t.mock.method(fs, 'createReadStream', () => require('node:stream').Readable.from([Buffer.from(text)]));
  const exists = fs.existsSync;
  const read = fs.readFileSync;
  let json = true;
  t.mock.method(fs, 'existsSync', name => {
    if (path.basename(name) === 'ofac-crypto-sanctions.json') return json;
    if (path.basename(name) === 'ofac-eth-source.txt') return true;
    return exists(name);
  });
  t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (path.basename(name) === 'ofac-crypto-sanctions.json') return JSON.stringify([extra]);
    if (path.basename(name) === 'ofac-eth-source.txt') return other;
    return read(name, ...args);
  });
  for (json of [true, false]) {
    const rows = await service.fetchOFAC();
    assert.equal(service.primarySourceOk, true);
    assert.deepEqual(rows.map(row => row.address), [address]);
  }
});

test('the static OFAC import cannot impersonate an online source or relabel vendor-only data', async t => {
  const { validateBatch } = require('../src/provenance');
  const downloader = require('../src/services/resilientDownload');
  const service = new DailySyncService();
  const file = cacheFile(t);
  fs.writeFileSync(file, JSON.stringify(snapshot()));
  t.mock.method(downloader, 'downloadWithResume', async () => { throw Error('offline'); });
  const read = fs.readFileSync;
  const exists = fs.existsSync;
  const staticFile = 'ofac-crypto-sanctions.json';
  t.mock.method(fs, 'existsSync', name => {
    if (path.basename(name) === 'ofac-sdn-advanced.xml') return false;
    return path.basename(name) === staticFile || exists(name);
  });
  t.mock.method(fs, 'readFileSync', (name, ...args) => path.basename(name) === staticFile
    ? JSON.stringify([{ address, source: 'OFAC_SDN_ADVANCED' }, { address: extra, source: 'Chainalysis' }])
    : read(name, ...args));
  const rows = await service.fetchOFAC();
  const { accepted } = validateBatch(rows, { sourceId: 'ofac', fetchedAt });
  assert.deepEqual(service.loadChainalysisCache([accepted], file), []);
  assert.deepEqual(accepted.map(item => [item.address, item.sources]), [[address, ['STATIC_CACHE']]]);
  assert.equal(accepted[0].provenance.degraded, true);
});

test('a downloaded OFAC XML with a mismatched or missing digest cannot become its own fallback', async t => {
  const service = new DailySyncService();
  const xml = '<Sanctions><FeatureType ID="345">Digital Currency Address - ETH</FeatureType>'
    + `<Feature FeatureTypeID="345">${address}</Feature></Sanctions>`;
  const metadata = { sha256: '0'.repeat(64), digestVerified: true, resumed: false };
  t.mock.method(require('../src/services/resilientDownload'), 'downloadWithResume', async () => metadata);
  t.mock.method(fs, 'existsSync', name => path.basename(name) === 'ofac-sdn-advanced.xml');
  t.mock.method(fs, 'statSync', () => ({ mtimeMs: Date.now() - 1000, size: Buffer.byteLength(xml) }));
  t.mock.method(fs, 'createReadStream', () => require('node:stream').Readable.from([Buffer.from(xml)]));
  await assert.rejects(service.fetchOFAC(), /digest/i);
  assert.equal(service.primarySourceOk, false);
  delete metadata.sha256;
  await assert.rejects(service.fetchOFAC(), /digest/i);
  assert.equal(service.primarySourceOk, false);
});

test('a fresh local XML fallback still requires independent online evidence for corroboration', async t => {
  const { validateBatch } = require('../src/provenance');
  const downloader = require('../src/services/resilientDownload');
  const service = new DailySyncService();
  const file = cacheFile(t);
  fs.writeFileSync(file, JSON.stringify(snapshot()));
  const xml = '<root><FeatureType ID="345">Digital Currency Address - ETH</FeatureType>'
    + `<Feature FeatureTypeID="345">${address}</Feature></root>`;
  t.mock.method(downloader, 'downloadWithResume', async () => { throw Error('offline'); });
  t.mock.method(fs, 'existsSync', name => path.basename(name) === 'ofac-sdn-advanced.xml');
  t.mock.method(fs, 'statSync', () => ({ mtimeMs: Date.now() - 60000, size: Buffer.byteLength(xml) }));
  t.mock.method(fs, 'createReadStream', () => require('node:stream').Readable.from([Buffer.from(xml)]));
  const rows = await service.fetchOFAC();
  const { accepted } = validateBatch(rows, { sourceId: 'ofac', fetchedAt });
  assert.equal(accepted.length, 1);
  assert.deepEqual(service.loadChainalysisCache([accepted], file), []);
  assert.equal(service.primarySourceOk, false);
});

test('an OFAC outage does not revive vendor-only sanctions or old matches via risk-database.json', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  const old = {
    source: 'Chainalysis', riskScore: 95, reason: 'Chainalysis screening',
    provenance: { fetchedAt, authority: 'security-vendor' },
  };
  const yesterday = service.mergeData([
    [{ ...daily, riskScore: 100, reason: 'OFAC Sanctioned' }],
    [{ ...old, address }, { ...old, address: other }],
  ]);
  fs.writeFileSync(file, JSON.stringify(yesterday));
  const fallback = service.loadLocalCache(file);
  assert.equal(service.localCacheOk, true);
  const merged = service.mergeData([fallback]);
  assert.deepEqual(merged.map(item => [item.address, item.riskScore, item.sources]), [
    [address, 100, ['OFAC_SDN_ADVANCED_STATIC']],
  ]);
  assert.doesNotMatch(JSON.stringify(fallback), /chainalysis|security-vendor/i);
  fs.writeFileSync(file, JSON.stringify([{ ...old, address: extra }]));
  assert.deepEqual(service.loadLocalCache(file), []);
  assert.equal(service.localCacheOk, false);
});

test('an old merged file cannot keep weekly labels alive without a fresh OFAC match', async t => {
  const { diffAgainstChain } = require('../src/chainProfileSync');
  const { encodeBytes32String } = require('ethers');
  const file = cacheFile(t);
  const service = new DailySyncService();
  fs.writeFileSync(file, JSON.stringify([{ address, sources: ['OFAC_SDN'], riskScore: 100 }]));
  const historical = service.mergeData([service.loadLocalCache(file)]);
  const tags = ['OFAC_SDN', 'sanctioned', 'fatf-blacklist', 'country:IR', 'entity:old'];
  const contract = { getRiskProfile: async () => [100n, 4n, tags.map(encodeBytes32String), 123n, true] };
  const { changed } = await diffAgainstChain(contract, historical);
  assert.equal(changed.length, 1);
  assert.deepEqual(changed[0].target.tags, ['OFAC_SDN_FALLBACK', 'sanctioned']);
});

test('the offline check reports cache counts and failure states without printing or rewriting data', t => {
  const file = cacheFile(t);
  const check = () => spawnSync(process.execPath, [require.resolve('../src/chainalysisCache'), file], {
    encoding: 'utf8', cwd: path.dirname(file),
  });
  const missing = check();
  assert.equal(missing.status, 1);
  assert.deepEqual(JSON.parse(missing.stdout), { status: 'missing' });
  const text = JSON.stringify(snapshot());
  fs.writeFileSync(file, text);
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), { status: 'ok', fetchedAt, screened: 3, positive: 2 });
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['snapshot.json']);
});

test('offline staging preserves the trusted bytes, screening time and independent daily match', t => {
  const file = cacheFile(t);
  const dir = path.join(path.dirname(file), 'staging');
  const staged = path.join(dir, 'chainalysis-sanctions.json');
  const raw = JSON.stringify(snapshot(), null, 2) + '\n';
  const digest = createHash('sha256').update(raw).digest('hex');
  fs.writeFileSync(file, raw);
  const stage = () => spawnSync(process.execPath, [
    require.resolve('../src/chainalysisCache'), '--stage', file, digest, dir,
  ], { encoding: 'utf8', cwd: path.dirname(file) });
  const result = stage();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { status: 'staged', fetchedAt, screened: 3, positive: 2 });
  assert.equal(fs.readFileSync(staged, 'utf8'), raw);
  assert.deepEqual(fs.readdirSync(dir), ['chainalysis-sanctions.json']);
  const service = new DailySyncService();
  assert.deepEqual(service.loadChainalysisCache([[daily]], staged).map(row => row.address), [address]);
  assert.equal(service.chainalysisCache.matched, 1);
  assert.equal(stage().status, 1);
  assert.equal(fs.readFileSync(staged, 'utf8'), raw);
});

test('offline staging rejects tampering, old screenings and incomplete or foreign batches before writing', t => {
  const file = cacheFile(t);
  const dir = path.join(path.dirname(file), 'staging');
  const old = new Date(Date.now() - 49 * 3600000).toISOString();
  for (const [input, status, expected] of [
    [snapshot(), 'invalid-arguments', ''],
    [snapshot(), 'digest-mismatch', '0'.repeat(64)],
    [snapshot({ fetchedAt: old }), 'stale'],
    [snapshot({ complete: false }), 'invalid'],
    [snapshot({ source: 'OFAC' }), 'invalid'],
    [snapshot({ results: [] }), 'invalid'],
  ]) {
    const raw = JSON.stringify(input);
    fs.writeFileSync(file, raw);
    const digest = expected ?? createHash('sha256').update(raw).digest('hex');
    const result = spawnSync(process.execPath, [
      require.resolve('../src/chainalysisCache'), '--stage', file, digest, dir,
    ], { encoding: 'utf8', cwd: path.dirname(file) });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stdout).status, status);
    assert.doesNotMatch(result.stdout + result.stderr, /0x[a-f0-9]{40}/i);
    assert.equal(fs.existsSync(dir), false);
  }
});
