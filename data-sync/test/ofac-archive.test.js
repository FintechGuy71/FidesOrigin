'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { createHash } = require('node:crypto');
const { crc32, deflateRawSync } = require('node:zlib');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { downloadTextWithResume, downloadWithResume } = require('../src/services/resilientDownload');

const official = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN_ADVANCED.XML';
const archive = official.replace('.XML', '.ZIP');
// Synthetic .NET ZipArchive with the same single-entry layout as OFAC's public file.
const zipped = Buffer.from(
  'UEsDBBQAAAAIAAAAj108m01ffgAAANAAAAAQAAAAU0ROX0FEVkFOQ0VELlhNTLOxr8jNUShLLSrOzM+zVTLUM1BSSM1Lzk/JzEu3VSotSdO1ULK3'
  + 'swlOzEsuyczPK7azcUtNLCktSg2pLEhV8HSxVTI2MVWyc8lMzyxJzFFwLi0qSs1LrlRwTEkpSi0uVtBVcA3xsNFH0gQ3QQFJEG6QQUUikQBuqJ2N'
  + 'PsJ5AFBLAQIUABQAAAAIAAAAj108m01ffgAAANAAAAAQAAAAAAAAAAAAAAAAAAAAAABTRE5fQURWQU5DRUQuWE1MUEsFBgAAAAABAAEAPgAAAKwAAAAAAA==',
  'base64',
);
const xml = '<?xml version="1.0" encoding="utf-8"?><Sanctions><FeatureType ID="345">Digital Currency Address - ETH</FeatureType>'
  + '<Feature FeatureTypeID="345">0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</Feature></Sanctions>';
const digest = 'sha-2567facdc0a7141c1edfef4bd59fa2c3c7609952ff9674dfe9cfa99ec1294e4054c';

function downloader(t, responses) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofac-archive-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'local.xml');
  const requests = [];
  t.mock.method(https, 'request', (url, { method }, callback) => {
    requests.push([method, url.href]);
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.end = () => {
      const { body, headers, status } = responses(method, url.href);
      callback(Object.assign(Readable.from(body || []), { statusCode: status ?? 200, headers: headers ?? {} }));
    };
    return req;
  });
  const run = (options = {}) => downloadTextWithResume(official, file,
    { attempts: 1, requireDigest: true, ...options });
  return { file, requests, run };
}

test('the daily OFAC download permits only the matching government publication object and hides its query', async t => {
  const { DailySyncService } = require('../scripts/daily-sync');
  t.mock.method(require('node:dns').promises, 'lookup', async () => [{ address: '1.1.1.1', family: 4 }]);
  const id = '11111111-2222-3333-4444-555555555555';
  const host = 'https://wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com';
  const object = host + '/Published/' + id + '/2026-12-15/' + id + '/SDN_ADVANCED.XML?private=hidden';
  const issue = '<DateOfIssue CalendarTypeID="1"><Year>2026</Year><Month>12</Month><Day>16</Day></DateOfIssue>';
  const content = xml.replace('<Sanctions>', '<Sanctions>' + issue);
  const published = 'sha-256' + createHash('sha256').update(content).digest('hex');
  let target = object;
  const { file, requests } = downloader(t, (method, url) => {
    if (method === 'HEAD') return { headers: { digest: published, 'last-modified': 'Wed, 16 Dec 2026 14:06:08 GMT' } };
    if (url === archive) return { status: 503 };
    if (url === official) return { status: 302, headers: { location: target } };
    return { body: Buffer.from(content), headers: { 'last-modified': 'Wed, 16 Dec 2026 14:06:13 GMT' } };
  });
  const join = path.join;
  t.mock.method(path, 'join', (...parts) => parts.at(-1) === 'ofac-sdn-advanced.xml' ? file : join(...parts));
  const service = new DailySyncService();
  const read = () => service.fetchOFAC({ allowFallback: false });
  assert.equal((await read()).length, 1);
  assert.equal(service.sourceIntegrity.ofac.issued_on, '2026-12-16');
  assert.equal(service.sourceIntegrity.ofac.modified_at, '2026-12-16T14:06:08.000Z');
  assert.doesNotMatch(fs.readFileSync(file + '.meta.json', 'utf8'), /hidden/);
  for (target of [object.replace('https:', 'http:'), object.replace(host, 'https://public.example.test'),
    object.replace('XML', 'ZIP'), object.replace('/Published/', '/Other/')]) {
    requests.length = 0;
    await assert.rejects(read, /redirect/);
    assert.equal(requests.length, 3);
    assert.equal(service.primarySourceOk, false);
  }
});

test('the official ZIP can follow the public publication bucket redirect', async t => {
  t.mock.method(require('node:dns').promises, 'lookup', async () => [{ address: '1.1.1.1', family: 4 }]);
  const id = '11111111-2222-3333-4444-555555555555';
  const host = 'https://wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com';
  const object = host + '/Published/' + id + '/2026-12-15/' + id + '/SDN_ADVANCED.ZIP?private=hidden';
  const { run } = downloader(t, (method, url) => {
    if (method === 'HEAD') return { headers: { digest } };
    if (url === archive) return { status: 302, headers: { location: object } };
    return url === object ? { body: zipped } : { status: 503 };
  });
  const { text, metadata } = await run({ allowRedirect: require('../src/services/ofacArchive').allowPublicationRedirect });
  assert.equal(text, xml);
  assert.equal(metadata.archiveUrl, archive);
  assert.doesNotMatch(JSON.stringify(metadata), /hidden/);
});

test('the official compressed XML must match the digest of the uncompressed OFAC feed', async t => {
  const { file, requests, run } = downloader(t, (method, url) => {
    if (method === 'HEAD') return { headers: { digest } };
    return url === archive ? { body: zipped } : { status: 503 };
  });
  const { text, metadata } = await run();
  assert.equal(text, xml);
  assert.equal(metadata.digestVerified, true);
  assert.equal(metadata.sha256, digest.slice(7));
  assert.equal(metadata.archiveUrl, archive);
  assert.equal(fs.readFileSync(file, 'utf8'), xml);
  assert.deepEqual(requests, [['HEAD', official], ['GET', archive]]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['local.xml', 'local.xml.meta.json']);
});

test('OFAC shares one deadline across HEAD, ZIP, XML and Retry-After without publishing partial files', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofac-deadline-'));
  const file = path.join(dir, 'local.xml');
  fs.writeFileSync(file, 'previous verified XML');
  let stage, attempts;
  const server = http.createServer((req, res) => {
    const later = (ms, send) => {
      const timer = setTimeout(send, ms);
      res.on('close', () => clearTimeout(timer));
    };
    if (req.method === 'HEAD') {
      res.setHeader('Digest', digest);
      return later(stage === 'HEAD' ? 400 : stage === 'combined' ? 120 : 0, () => res.end());
    }
    if (req.url.endsWith('.ZIP')) {
      if (stage === 'ZIP' || stage === 'combined') return later(stage === 'ZIP' ? 400 : 120, () => res.end(zipped));
      return res.writeHead(503).end();
    }
    attempts++;
    if (stage === 'retry' && attempts === 1) return res.writeHead(429, { 'Retry-After': '1' }).end();
    if (stage === 'XML') {
      res.write(xml.slice(0, 80));
      return later(400, () => res.end(xml.slice(80)));
    }
    res.end(xml);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(https, 'request', (url, options, cb) =>
    http.request(`http://127.0.0.1:${server.address().port}${url.pathname}`, options, cb));
  for (stage of ['HEAD', 'ZIP', 'combined', 'retry', 'XML']) {
    attempts = 0;
    await assert.rejects(downloadWithResume(official, file, {
      requireDigest: true, maxDurationMs: 180, attempts: 2,
    }), /timeout/i, stage);
    assert.ok(attempts <= 1, stage);
    assert.equal(fs.readFileSync(file, 'utf8'), 'previous verified XML');
    assert.equal(fs.existsSync(file + '.lock'), false);
  }
});

test('large XML is written incrementally, with XML markers spanning inflate chunks', async t => {
  const marker = 64 * 1024;
  const text = '<Sanctions>'.padEnd(marker - 7) + 'Digital Currency Address'.padEnd(marker + 4) +
    '<Feature ID="345">' + 'a'.repeat(marker) + '</Feature></Sanctions>';
  const expected = 'sha-256' + createHash('sha256').update(text).digest('hex');
  // Store deflate blocks without compression so this synthetic example stays under the ratio limit.
  const body = deflateRawSync(text, { level: 0 });
  const data = Buffer.concat([zipped.subarray(0, 46), body, zipped.subarray(-84)]);
  const directory = 46 + body.length;
  for (const offset of [14, directory + 16]) {
    data.writeUInt32LE(crc32(text), offset);
    data.writeUInt32LE(body.length, offset + 4);
    data.writeUInt32LE(Buffer.byteLength(text), offset + 8);
  }
  data.writeUInt32LE(directory, data.length - 6);
  const { file, run } = downloader(t, (method, url) => {
    if (method === 'HEAD') return { headers: { digest: expected } };
    return url === archive ? { body: data } : { status: 503 };
  });
  const { writeFileSync } = fs;
  t.mock.method(fs, 'writeFileSync', (target, bytes, ...args) => {
    if (target === file + '.part') assert.ok(bytes.length <= marker, 'must not write a full XML buffer');
    return writeFileSync(target, bytes, ...args);
  });
  assert.equal((await run()).text, text);
});

test('redirect DNS validation cannot hold the OFAC destination lock past the deadline', async t => {
  const { file, run, requests } = downloader(t, () => ({
    status: 302, headers: { location: 'https://mirror.example.test/SDN_ADVANCED.XML' },
  }));
  const lookup = Promise.withResolvers();
  let expired = false;
  const watchdog = setTimeout(() => { expired = true; lookup.resolve([]); }, 500);
  t.after(() => { clearTimeout(watchdog); lookup.resolve([]); });
  t.mock.method(require('node:dns').promises, 'lookup', () => lookup.promise);
  await assert.rejects(run({ maxDurationMs: 60 }), /timeout/i);
  assert.equal(expired, false);
  assert.equal(fs.existsSync(file + '.lock'), false);
  assert.deepEqual(requests, [['HEAD', official]]);
});

test('the ZIP deadline rejects late headers even when the transport ignores cancellation', async t => {
  const { downloadArchive } = require('../src/services/ofacArchive');
  const response = Object.assign(Readable.from([]), { statusCode: 503, headers: {} });
  const pending = Promise.withResolvers();
  const watchdog = setTimeout(() => pending.resolve(response), 500);
  t.after(() => clearTimeout(watchdog));
  await assert.rejects(downloadArchive(() => pending.promise, '', { maxDurationMs: 40 }), /timeout/i);
  pending.resolve(response);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(response.destroyed, true);
});

test('oversized direct XML cannot replace an earlier verified file, with or without Content-Length', async t => {
  let headers;
  const { file, run } = downloader(t, (method, url) => {
    if (method === 'HEAD') return { headers: { digest } };
    return url === archive ? { status: 503 } : { headers, body: Buffer.from(xml) };
  });
  fs.writeFileSync(file, 'previous XML');
  for (headers of [{ 'content-length': Buffer.byteLength(xml) }, {}]) {
    await assert.rejects(run({ maxTextBytes: 100 }), /maxTextBytes/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'previous XML');
  }
  headers = { 'content-length': 256 * 1024 * 1024 + 1 };
  await assert.rejects(run({ maxTextBytes: 512 * 1024 * 1024 }), /byte limit/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'previous XML');
});

test('the daily fallback checks the local XML size before reading it', async t => {
  const { DailySyncService } = require('../scripts/daily-sync');
  const service = new DailySyncService();
  const isRaw = name => path.basename(name) === 'ofac-sdn-advanced.xml';
  const { readFileSync, statSync } = fs;
  let reads = 0;
  t.mock.method(require('../src/services/resilientDownload'), 'downloadWithResume', async () => { throw Error('offline'); });
  t.mock.method(fs, 'createReadStream', () => { reads++; throw Error('unexpected stream'); });
  t.mock.method(fs, 'existsSync', isRaw);
  t.mock.method(fs, 'statSync', (name, ...args) => isRaw(name)
    ? { size: 256 * 1024 * 1024 + 1, mtimeMs: Date.now() - 1000 } : statSync(name, ...args));
  t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (!isRaw(name)) return readFileSync(name, ...args);
    reads++;
    return xml;
  });
  assert.deepEqual(await service.fetchOFAC(), []);
  assert.equal(reads, 0);
  assert.equal(service.primarySourceOk, false);
});

test('unexpected archive layouts, bad checksums and size violations preserve the last XML', async t => {
  const directory = zipped.length - 84;
  function altered(offset, value) {
    const data = Buffer.from(zipped);
    data.writeUInt32LE(value, offset);
    if (offset < 26) data.writeUInt32LE(value, directory + offset + 2);
    return data;
  }
  let response;
  const { file, run } = downloader(t, (method, url) => {
    if (method === 'HEAD') return { headers: { digest } };
    return url === archive ? response : { status: 503 };
  });
  fs.writeFileSync(file, 'last verified XML');
  for (response of [
    { body: zipped, status: 206 },
    { body: zipped, headers: { 'content-length': 17 * 1024 * 1024 } },
    { body: zipped.subarray(1) },
    { body: altered(30, 0x2f2e2e2e) }, // unexpected local name
    { body: altered(directory + 46, 0x2f2e2e2e) }, // mismatched central name
    { body: altered(zipped.length - 14, 0x00020002) }, // multiple entries
    { body: altered(14, 0) }, // bad CRC, consistent across both headers
    { body: altered(22, 2) }, // actual output exceeds declared size
    { body: altered(22, 126 * 65) }, // suspicious expansion ratio
    { body: Buffer.alloc(16 * 1024 * 1024 + 1) },
  ]) {
    await assert.rejects(run(), /HTTP 503/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'last verified XML');
  }
  response = { body: zipped };
  await assert.rejects(run({ maxTextBytes: 80 }), /HTTP 503/);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['local.xml']);
});

test('a different official XML digest forces a direct digest-verified XML download', async t => {
  const newer = xml.replace('ETH', 'BSC');
  const newDigest = 'sha-256' + createHash('sha256').update(newer).digest('hex');
  const { file, requests, run } = downloader(t, (method, url) => {
    if (method === 'HEAD') return { headers: { digest: newDigest } };
    return url === archive ? { body: zipped } : { body: Buffer.from(newer), headers: { digest: newDigest } };
  });
  const { metadata } = await run();
  assert.equal(metadata.digestSource, 'response-digest');
  assert.equal(metadata.archiveUrl, undefined);
  assert.deepEqual(requests, [['HEAD', official], ['GET', archive], ['GET', official]]);
  assert.equal(fs.readFileSync(file, 'utf8'), newer);
});

test('the downloader never accepts the archive as its own proof of integrity', async t => {
  const { file, requests, run } = downloader(t, () => ({ body: zipped }));
  await assert.rejects(run(), /Digest is required/);
  assert.deepEqual(requests, [['HEAD', official], ['GET', official]]);
  assert.equal(fs.existsSync(file), false);
});

test('an interrupted XML transfer resumes without switching formats', async t => {
  const { file, requests, run } = downloader(t, method => method === 'HEAD'
    ? { headers: { digest } } : { status: 206, body: Buffer.from(xml.slice(80)) });
  fs.writeFileSync(file + '.part', xml.slice(0, 80));
  fs.writeFileSync(file + '.part.json', JSON.stringify({ sourceUrl: official, expectedDigest: digest.slice(7) }));
  const { text, metadata } = await run();
  assert.equal(text, xml);
  assert.equal(metadata.resumed, true);
  assert.deepEqual(requests, [['HEAD', official], ['GET', official]]);
});
