'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { DailySyncService } = require('../scripts/daily-sync');
const { corroborate } = require('../src/chainalysisCache');

const address = '0x' + 'a'.repeat(40);
const other = '0x' + 'b'.repeat(40);
const extra = '0x' + 'c'.repeat(40);
const emptyScope = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
const scopeA = '82aa3df3569418b3979314b25ceb975fbf7657583366e9651799eef8809c35cb';
const scopeAB = '2868b30ea5c602cdc88078cb048d4b277c257ec55aee6f67d9cf5011063772a5';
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

function writeFixture(file, data) {
  const raw = typeof data === 'string' ? data : JSON.stringify(data);
  // The fixture acts as the independent delivery system. Never hash the file under test.
  const digest = createHash('sha256').update(raw).digest('hex');
  fs.writeFileSync(file, raw);
  process.env.CHAINALYSIS_CACHE_SHA256 = digest;
  return digest;
}

test('local callers cannot turn a structure-only check into live corroboration', t => {
  const file = cacheFile(t);
  fs.writeFileSync(file, JSON.stringify(snapshot({ results: [{ address, isSanctioned: true }] })));
  for (const options of [{}, { requireDigest: false }, { expectedSha256: '' },
    { expectedSha256: 'not-a-pin' }, { expectedSha256: ['9'.repeat(64)] }]) {
    const { matches, summary } = corroborate([[daily]], file, options);
    assert.equal(summary.status, 'unverified');
    assert.equal(summary.digestVerified, false);
    assert.deepEqual(matches, []);
  }
  const service = new DailySyncService();
  assert.deepEqual(service.loadChainalysisCache([[daily]], file), []);
  assert.equal(service.chainalysisOk, false);
});

test('an explicit null delivery cannot inspect or fall back to any local cache', t => {
  const file = cacheFile(t);
  const options = { expectedSha256: '9'.repeat(64) };
  const missing = corroborate([[daily]], file, options);
  assert.equal(missing.summary.status, 'missing');
  assert.equal(missing.summary.scopeSha256, scopeA);
  assert.equal(missing.summary.gap, true);
  let reads = 0;
  for (const method of ['lstatSync', 'statSync', 'readFileSync', 'openSync', 'existsSync']) {
    t.mock.method(fs, method, () => { reads++; throw Error('unexpected cache access'); });
  }
  assert.deepEqual(corroborate([[daily]], null, options), missing);
  assert.deepEqual(corroborate([[daily]], null), missing);
  assert.equal(reads, 0);
});

test('Actions accepts only the independently pinned original cache and never exposes its contents', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  const raw = JSON.stringify(snapshot({ results: [{ address, isSanctioned: true }] }));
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
  assert.deepEqual(service.chainalysisCache, {
    digestVerified: true, fetchedAt, matched: 1, positive: 1, screened: 1, status: 'ok',
    eligible: 1, covered: 1, missing: 0, extra: 0, coverageComplete: true, gap: false,
    documentSha256: process.env.CHAINALYSIS_CACHE_SHA256, scopeSha256: scopeA, matchedSha256: scopeA,
  });
  fs.writeFileSync(file, raw + '\n');
  assert.deepEqual(read(), []);
  assert.equal(service.chainalysisCache.status, 'digest-mismatch');
  assert.equal(service.chainalysisOk, false);
  assert.equal(service.chainalysisCache.documentSha256, undefined);
  assert.equal(service.chainalysisCache.gap, true);
  assert.equal(service.chainalysisCache.scopeSha256, scopeA);
  assert.equal(service.chainalysisCache.matchedSha256, emptyScope);
});

test('duplicate cache keys cannot turn a partial batch into a positive result', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  for (const raw of [
    JSON.stringify(snapshot()).replace('"complete":true', '"complete":false,"complete":true'),
    JSON.stringify(snapshot()).replace('"isSanctioned":true', '"isSanctio\\u006eed":false,"isSanctioned":true'),
  ]) {
    writeFixture(file, raw);
    assert.deepEqual(service.loadChainalysisCache([[daily]], file), []);
    assert.equal(service.chainalysisOk, false);
    assert.equal(service.chainalysisCache.status, 'unreadable');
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

test('a pinned positive cannot hide a partial or different batch, even with identical counts', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  const [a, b, c] = snapshot().results;
  const candidates = [[{ ...daily, address: other }, daily], [{ ...daily, source: 'HMT_OFSI' }]];
  for (const [results, status, covered, missing, outside] of [
    [[a], 'partial-coverage', 1, 1, 0],
    [[a, c], 'scope-mismatch', 1, 1, 1],
    [[a, b, c], 'scope-mismatch', 2, 0, 1],
  ]) {
    const documentSha256 = writeFixture(file, snapshot({ results }));
    assert.deepEqual(service.loadChainalysisCache(candidates, file), []);
    assert.equal(service.chainalysisOk, false);
    assert.deepEqual(service.chainalysisCache, {
      status, fetchedAt, screened: results.length, positive: results.includes(c) ? 2 : 1,
      digestVerified: true, scopeSha256: scopeAB, matchedSha256: emptyScope, documentSha256,
      eligible: 2, covered, missing, extra: outside, matched: 0, coverageComplete: false, gap: true,
    });
  }
});

test('only corroborates fresh daily sanctions without changing scores or the address set', t => {
  const file = cacheFile(t);
  const [a, b] = snapshot().results;
  const documentSha256 = writeFixture(file, snapshot({ results: [b, a] }));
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
    status: 'ok', fetchedAt, screened: 2, positive: 1, matched: 1, digestVerified: true,
    eligible: 2, covered: 2, missing: 0, extra: 0, coverageComplete: true, gap: false,
    documentSha256, scopeSha256: scopeAB, matchedSha256: scopeA,
  });
});

test('incomplete, foreign, legacy and malformed files clear prior coverage without a partial merge', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  writeFixture(file, snapshot({ results: [{ address, isSanctioned: true }] }));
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
    writeFixture(file, JSON.stringify(input));
    assert.deepEqual(service.loadChainalysisCache([[daily]], file), []);
    assert.equal(service.chainalysisOk, false);
    assert.equal(service.chainalysisCache.status, 'invalid');
  }
  writeFixture(file, '{"source":');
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
    writeFixture(file, snapshot({ fetchedAt: timestamp, results: [{ address, isSanctioned: true }] }));
    const matches = service.loadChainalysisCache([[daily]], file);
    assert.equal(service.chainalysisCache.status, status);
    assert.equal(matches.length, status === 'ok' ? 1 : 0);
    assert.equal(service.chainalysisOk, status === 'ok');
  }
});

test('a positive without a live, independently confirmed sanction cannot establish coverage', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  writeFixture(file, snapshot());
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
  assert.equal(service.chainalysisCache.status, 'scope-mismatch');
  assert.equal(service.chainalysisCache.eligible, 1);
  assert.equal(service.chainalysisCache.extra, 2);
  writeFixture(file, snapshot({ results: [{ address: other, isSanctioned: false }] }));
  assert.deepEqual(service.loadChainalysisCache([candidates], file), []);
  assert.equal(service.chainalysisCache.status, 'no-match');
  assert.equal(service.chainalysisCache.coverageComplete, true);
  assert.equal(service.chainalysisCache.covered, 1);
  assert.equal(service.chainalysisCache.matched, 0);
  assert.equal(service.chainalysisCache.gap, true);
  assert.equal(service.chainalysisOk, false);
});

test('only independent online records from the daily source registry define the expected scope', t => {
  const file = cacheFile(t);
  const service = new DailySyncService();
  writeFixture(file, snapshot({ results: [{ address, isSanctioned: true }] }));
  const excluded = [
    { ...daily, provenance: { ...daily.provenance, lowConfidence: 'true' } },
    { ...daily, provenance: { ...daily.provenance, low_confidence: true } },
    { ...daily, lowConfidence: true }, { ...daily, low_confidence: true },
    { ...daily, tags: ['low_confidence'] }, { ...daily, metadata: { lowConfidence: true } },
    { ...daily, tags: { includes: 'invalid' } },
    { ...daily, source: 'Chainalysis' }, { ...daily, source: 'OFAC_SDN_ADVANCED_STATIC' },
    { ...daily, sources: ['Chainalysis'] }, { ...daily, source: 'SCAM_SNIFFER' },
    { ...daily, address: '0x' + '0'.repeat(40) }, { ...daily, address: 'invalid' },
    { ...daily, source: 'OPEN_SANCTIONS', provenance: { ...daily.provenance, authority: 'official' } },
  ];
  for (const row of [null, ...excluded]) {
    assert.deepEqual(service.loadChainalysisCache([[row]], file), []);
    assert.equal(service.chainalysisCache.status, 'no-eligible');
    assert.equal(service.chainalysisCache.eligible, 0);
    assert.equal(service.chainalysisCache.coverageComplete, false);
    assert.equal(service.chainalysisCache.gap, true);
  }
  const { accepted } = require('../src/provenance').validateBatch([{
    address, source: 'OPEN_SANCTIONS', riskScore: 80, reason: 'sanction',
  }], { sourceId: 'openSanctions', fetchedAt });
  assert.equal(service.loadChainalysisCache([accepted], file).length, 1);
  assert.equal(service.chainalysisCache.scopeSha256, scopeA);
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
  writeFixture(file, snapshot());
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
  writeFixture(file, snapshot());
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
  process.env.CHAINALYSIS_CACHE_SHA256 = digest;
  const rows = [daily, { ...daily, address: other }, { ...daily, address: extra }];
  assert.deepEqual(service.loadChainalysisCache([rows], staged).map(row => row.address), [address, extra]);
  assert.equal(service.chainalysisCache.matched, 2);
  assert.equal(service.chainalysisCache.matchedSha256, 'a4c68145166078df5a3c599184981e8093d4220c27339c5ce9b0730dec98df53');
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
