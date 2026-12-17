'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { createHash } = require('node:crypto');
const { downloadSanctionsCsv, InvalidSanctionsCsv } = require('../src/services/sanctionsCsv');

const url = 'https://feed.example.test/latest.csv';
const wallet = c => '0x' + c.repeat(40);
const header = 'Name 1,Other Information\n';
const row = c => 'name,' + wallet(c) + '\n';
const current = header + row('a') + row('b') + row('c');

test('a changed ETag during a same-length transfer is refused and an ETag never verifies SHA-256', async t => {
  let tag = '"new"';
  const { file, read } = await fixture(t, (req, res) => {
    res.setHeader('ETag', req.method === 'HEAD' ? '"old"' : tag);
    res.end(current);
  });
  fs.writeFileSync(file, 'verified');
  await assert.rejects(read, InvalidSanctionsCsv);
  assert.equal(fs.readFileSync(file, 'utf8'), 'verified');
  tag = '"old"';
  const { integrity } = await read();
  assert.equal(integrity.etag_matched, true);
  assert.equal(integrity.http_sha256_verified, false);
});

test('a sanctions CSV cannot follow a redirect to a replacement host', async t => {
  t.mock.method(require('node:dns').promises, 'lookup', async () => [{ address: '1.1.1.1', family: 4 }]);
  let requests = 0;
  const { read } = await fixture(t, (req, res) => {
    if (++requests === 1) return res.writeHead(307, { Location: 'https://other.example.test/new.csv' }).end();
    res.end(current);
  });
  await assert.rejects(read, InvalidSanctionsCsv);
  assert.equal(requests, 1);
});

async function fixture(t, respond) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fo-csv-integrity-'));
  const file = path.join(dir, 'latest.csv');
  const server = http.createServer(respond);
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.mock.method(https, 'request', (target, options, cb) =>
    http.request('http://127.0.0.1:' + server.address().port + target.pathname, options, cb));
  const read = () => downloadSanctionsCsv(url, file, 'hmt', rows => rows.map(r => r['Other Information']));
  return { file, read };
}

test('OpenSanctions follows only an index redirect matching the actual export', async t => {
  const origin = 'https://data.opensanctions.org';
  const version = new Date().toISOString().slice(0, 19).replace(/[^0-9]/g, '') + '-abc';
  const path = '/artifacts/sanctions/' + version + '/';
  const body = 'id,name,schema\nrow,' + wallet('c') + ',CryptoWallet\n';
  const index = JSON.stringify({
    version, name: 'sanctions', result: 'success', disabled: false, last_export: new Date().toISOString(),
    index_url: origin + path + 'index.json', resources: [{
      url: origin + path + 'targets.simple.csv', name: 'targets.simple.csv', size: body.length,
      checksum: createHash('sha1').update(body).digest('hex'),
    }],
  });
  let redirect = origin + path + 'index.json';
  t.mock.method(require('node:dns').promises, 'lookup', async () => [{ address: '1.1.1.1', family: 4 }]);
  const { file } = await fixture(t, (req, res) => {
    if (req.url === '/datasets/latest/sanctions/index.json') {
      return res.writeHead(307, { Location: redirect }).end();
    }
    res.end(req.url.endsWith('/index.json') ? index : body);
  });
  const read = () => downloadSanctionsCsv(origin + '/datasets/latest/sanctions/targets.simple.csv',
    file, 'openSanctions', () => [wallet('c')]);
  assert.equal((await read()).integrity.version, version);
  redirect = redirect.replace('-abc', '-xyz');
  await assert.rejects(read, InvalidSanctionsCsv);
  redirect = redirect.replace('data.opensanctions.org', 'untrusted.example.test');
  await assert.rejects(read, InvalidSanctionsCsv);
});

test('a previous CSV prefix without a trusted digest cannot replace the first wallet of a new release', async t => {
  const prefix = header + row('d');
  const { file, read } = await fixture(t, (req, res) => {
    if (req.method === 'HEAD') return res.writeHead(200, { 'Content-Length': current.length }).end();
    if (req.headers.range) {
      res.writeHead(206, { 'Content-Range': `bytes ${prefix.length}-${current.length - 1}/${current.length}` });
      return res.end(current.slice(prefix.length));
    }
    res.end(current);
  });
  fs.writeFileSync(file + '.part', prefix);
  fs.writeFileSync(file + '.part.json', JSON.stringify({ sourceUrl: url, expectedDigest: null }));
  assert.deepEqual((await read()).addresses, [wallet('a'), wallet('b'), wallet('c')]);
  assert.equal(fs.readFileSync(file, 'utf8'), current);
});

test('a retry after an interrupted unsigned CSV restarts with a full request', async t => {
  const requests = [];
  const { read } = await fixture(t, (req, res) => {
    if (req.method === 'HEAD') return res.writeHead(200, { 'Content-Length': current.length }).end();
    requests.push(req.headers.range);
    if (requests.length === 1) {
      res.writeHead(200, { 'Content-Length': current.length, 'Retry-After': '0', Connection: 'close' });
      return res.end(header + row('d'));
    }
    res.end(current);
  });
  assert.deepEqual((await read()).addresses, [wallet('a'), wallet('b'), wallet('c')]);
  assert.deepEqual(requests, [undefined, undefined]);
});

test('a matching full-file digest still permits an exact CSV range resume', async t => {
  const prefix = header + row('a');
  const digest = createHash('sha256').update(current).digest('hex');
  let range;
  const { file, read } = await fixture(t, (req, res) => {
    if (req.method === 'HEAD') {
      return res.writeHead(200, {
        'Content-Length': current.length, Digest: 'sha-256=' + Buffer.from(digest, 'hex').toString('base64'),
      }).end();
    }
    range = req.headers.range;
    res.writeHead(206, { 'Content-Range': `bytes ${prefix.length}-${current.length - 1}/${current.length}` });
    res.end(current.slice(prefix.length));
  });
  fs.writeFileSync(file + '.part', prefix);
  fs.writeFileSync(file + '.part.json', JSON.stringify({ sourceUrl: url, expectedDigest: digest }));
  assert.deepEqual((await read()).addresses, [wallet('a'), wallet('b'), wallet('c')]);
  assert.equal(range, `bytes=${prefix.length}-`);
});

test('a stale prefix is still rejected if its metadata claims the current digest', async t => {
  const prefix = header + row('d');
  const digest = createHash('sha256').update(current).digest('hex');
  const { file, read } = await fixture(t, (req, res) => {
    if (req.method === 'HEAD') {
      return res.writeHead(200, { Digest: 'sha-256=' + Buffer.from(digest, 'hex').toString('base64') }).end();
    }
    if (req.headers.range !== `bytes=${prefix.length}-`) return res.writeHead(503, { 'Retry-After': '0' }).end();
    res.writeHead(206, {
      'Content-Range': `bytes ${prefix.length}-${current.length - 1}/${current.length}`, 'Retry-After': '0',
    });
    res.end(current.slice(prefix.length));
  });
  fs.writeFileSync(file, 'previous');
  fs.writeFileSync(file + '.part', prefix);
  fs.writeFileSync(file + '.part.json', JSON.stringify({ sourceUrl: url, expectedDigest: digest }));
  await assert.rejects(read, InvalidSanctionsCsv);
  assert.equal(fs.readFileSync(file, 'utf8'), 'previous');
});

test('receiving less than the advertised 206 body on every attempt is an invalid CSV', async t => {
  const { file, read } = await fixture(t, (req, res) => {
    if (req.method === 'HEAD') return res.end();
    res.writeHead(206, {
      'Content-Range': `bytes 0-${current.length - 1}/${current.length}`,
      'Content-Length': current.length, 'Retry-After': '0', Connection: 'close',
    });
    res.end(header + row('a') + row('b'));
  });
  fs.writeFileSync(file, current);
  await assert.rejects(read, InvalidSanctionsCsv);
  assert.equal(fs.readFileSync(file, 'utf8'), current);
});

test('a 206 ending after a complete CSV row but before EOF cannot refresh the cache', async t => {
  const prefix = header + row('a') + row('b');
  const { file, read } = await fixture(t, (req, res) => {
    if (req.method === 'HEAD') return res.writeHead(200, { 'Content-Length': current.length }).end();
    res.writeHead(206, { 'Content-Range': `bytes 0-${prefix.length - 1}/${current.length}` });
    res.end(prefix);
  });
  fs.writeFileSync(file, current);
  await assert.rejects(read, InvalidSanctionsCsv);
  assert.equal(fs.readFileSync(file, 'utf8'), current);
});

test('HEAD length, returned range and received CSV bytes must agree before accepting the download', async t => {
  const prefix = header + row('a') + row('b');
  let response;
  const { file, read } = await fixture(t, (req, res) => {
    if (req.method === 'HEAD') return res.writeHead(200, { 'Content-Length': current.length }).end();
    const { status, range, body } = response;
    res.writeHead(status, range ? { 'Content-Range': range } : {});
    res.end(body);
  });
  fs.writeFileSync(file, 'previous');
  const fullRange = `bytes 0-${current.length - 1}/${current.length}`;
  for (response of [
    { status: 200, body: prefix },
    { status: 206, body: prefix, range: `bytes 0-${prefix.length - 1}/${prefix.length}` },
    { status: 206, body: prefix, range: fullRange },
    { status: 206, body: current },
    { status: 200, body: current, range: 'bytes 5-10/100' },
  ]) {
    await assert.rejects(read, InvalidSanctionsCsv);
    assert.equal(fs.readFileSync(file, 'utf8'), 'previous');
  }
  response = { status: 206, body: current, range: fullRange };
  assert.deepEqual((await read()).addresses, [wallet('a'), wallet('b'), wallet('c')]);
});
