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
  t.mock.method(https, 'request', (_, options, cb) =>
    http.request('http://127.0.0.1:' + server.address().port, options, cb));
  const read = () => downloadSanctionsCsv(url, file, 'hmt', rows => rows.map(r => r['Other Information']));
  return { file, read };
}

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
