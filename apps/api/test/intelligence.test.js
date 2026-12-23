'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { gzipSync } = require('node:zlib');

process.env.AUTH_REQUIRED = 'true';
process.env.REDIS_URL = 'redis://127.0.0.1:1';
const base = 'https://github.com/FintechGuy71/FidesOrigin/releases/download/intelligence-data-v1/';
const generated = new Date(Date.now() - 60000).toISOString();
const address = '0x' + 'ab'.repeat(20);
const coverage = { complete: false, end: 26693964 };
const sources = [{ name: 'ethereum', ok: true }];
const sample = { generated, coverage, sources, facts: [], statuses: [], events: [] };

function release(data = sample) {
  const bytes = gzipSync(JSON.stringify(data));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const manifest = {
    schema: 1, generated: data.generated, sha256, file: `evidence-${sha256}.json.gz`,
    size: bytes.length, coverage, totals: {}, audit: {}, sources, run_id: '123',
    steps: [{ name: 'follow', ok: true }], transaction_authorized: false,
  };
  return { manifest, bytes, download: { format: 'gzip', sha256 } };
}

let client = 0;
function gateway() {
  delete require.cache[require.resolve('../api/v1/public/[action]')];
  delete require.cache[require.resolve('../lib/public/intelligence')];
  const route = require('../api/v1/public/[action]');
  const socket = { remoteAddress: `192.0.2.${++client}` };
  return async (query = {}, method = 'GET', origin = 'https://fidesorigin.com', url = '') => {
    const res = {
      statusCode: 200, headers: new Headers(), body: undefined,
      setHeader(key, value) { this.headers.set(key, value); },
      status(value) { this.statusCode = value; return this; },
      json(value) { this.body = value; return this; },
      end(value) { this.body = value; return this; },
    };
    await route({ method, headers: { origin }, socket, url, query: { action: 'intelligence', ...query } }, res);
    return res;
  };
}

test('the public route coalesces status reads, exposes freshness and uses a dedicated quota', async t => {
  const { manifest } = release();
  const requests = t.mock.method(global, 'fetch', async () => Response.json({
    ...manifest, checkpoint: { file: 'checkpoint.json.gz' },
  }));
  const request = gateway();
  const [first, second] = await Promise.all([request(), request()]);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body, { ...manifest, stale: false });
  assert.deepEqual(second.body, first.body);
  assert.equal(first.headers.get('x-ratelimit-limit'), '20');
  assert.match(first.headers.get('cache-control'), /^public, max-age=/);
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(requests.mock.calls[0].arguments[0], base + 'current.json');
  for (let i = 2; i < 20; i++) assert.equal((await request()).statusCode, 200);
  assert.equal((await request()).statusCode, 429);
});

test('fallback reports the original generation time and never disguises a stale snapshot', async t => {
  const { manifest } = release();
  const old = { ...manifest, generated: new Date(Date.now() - 4 * 3600000).toISOString() };
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'standby.json' ? Response.json(old) : new Response(null, { status: 404 }));
  const result = await gateway()();
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { ...old, stale: true });
  assert.equal(requests.mock.callCount(), 2);
});

test('only a named release digest downloads raw gzip, shared across concurrent readers', async t => {
  const { manifest, download, bytes } = release();
  const signed = 'https://release-assets.githubusercontent.com/test?signature=example';
  const requests = t.mock.method(global, 'fetch', async url => {
    if (url === base + 'current.json') return Response.json(manifest);
    if (url === base + manifest.file) return Response.redirect(signed);
    if (url === signed) return new Response(bytes);
    throw new Error('Unknown asset');
  });
  const request = gateway();
  const retired = await request({ ...download, sha256: '0'.repeat(64) });
  assert.equal(retired.statusCode, 409);
  assert.equal(requests.mock.callCount(), 1);
  const results = await Promise.all([request(download), request(download)]);
  for (const result of results) {
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body, bytes);
    assert.equal(result.headers.get('content-type'), 'application/gzip');
    assert.equal(result.headers.has('content-encoding'), false);
    assert.match(result.headers.get('cache-control'), /immutable/);
  }
  assert.equal(requests.mock.callCount(), 3);
  for (const { arguments: [, init] } of requests.mock.calls) {
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test('address lookups stay in the gateway and never mix chains or authorize transactions', async t => {
  const other = '0x' + 'cd'.repeat(20);
  const fact = { address, chain: 'eip155:1', until: null };
  const retired = { address, chain: 'eip155:10', until: generated };
  const event = { address, asset: 'USDC', kind: 'released' };
  const state = { address, asset: 'USDC', restricted: false };
  const { manifest, bytes } = release({
    ...sample,
    facts: [fact, retired, { ...fact, address: other }, { ...fact, chain: 'evm' }],
    statuses: [state, { ...state, address: other }],
    events: [event, { ...event, address: other }],
  });
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(bytes));
  const request = gateway();
  const first = await request({ chain: 'eip155:1', address: address.toUpperCase() });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body.facts, [fact]);
  assert.deepEqual(first.body.events, [event]);
  assert.deepEqual(first.body.statuses, [state]);
  assert.deepEqual(first.body.coverage, coverage);
  assert.deepEqual(first.body.sources, sources);
  assert.equal(first.body.stale, false);
  assert.equal(first.body.transaction_authorized, false);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const optimism = await request({ chain: 'eip155:10', address });
  assert.deepEqual(optimism.body.facts, [retired]);
  assert.deepEqual(optimism.body.events, []);
  assert.deepEqual(optimism.body.statuses, []);
  const missing = await request({ chain: 'eip155:137', address });
  assert.deepEqual(missing.body.facts, []);
  assert.equal(missing.body.transaction_authorized, false);
  assert.deepEqual(requests.mock.calls.map(c => c.arguments[0]), [base + 'current.json', base + manifest.file]);
});

test('rejects ambiguous, malformed, cross-origin or non-GET requests before contacting GitHub', async t => {
  const fetch = t.mock.method(global, 'fetch', async () => Response.json({}));
  const request = gateway();
  const { download } = release();
  const lookup = { chain: 'eip155:1', address };
  assert.equal((await request({}, 'DELETE')).statusCode, 405);
  assert.equal((await request({}, 'GET', 'https://example.net')).statusCode, 403);
  for (const query of [
    { address }, { chain: 'eip155:1' }, { chain: 'eip155:01', address }, { chain: 'evm', address: '0x00' },
    { ...lookup, address: [address] }, { ...lookup, extra: '' }, { ...lookup, ...download },
    { format: 'gzip' }, { sha256: download.sha256 }, { ...download, sha256: ['0'.repeat(64)] },
    { ...download, sha256: '../current.json' }, { url: 'https://example.net' },
  ]) assert.equal((await request(query)).statusCode, 400);
  const duplicate = await request(lookup, 'GET', '', '/?chain=eip155:1&ch%61in=eip155:1');
  assert.equal(duplicate.statusCode, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test('invalid, oversized or redirected pointers fail closed and never fetch untrusted locations', async t => {
  const { manifest } = release();
  let pointer;
  const requests = t.mock.method(global, 'fetch', async () => pointer());
  for (const payload of [
    { schema: 2 }, { file: '../other.gz' }, { size: 3950001 }, { size: 0.5 },
    { generated: '2026-02-30T00:00:00Z' }, { generated: '2099-01-01T00:00:00Z' },
    { sources: null }, { audit: [] }, { coverage: null }, { run_id: null },
    { steps: 'unverified' }, { transaction_authorized: true }, { audit: { generated: '2025-01-01T00:00:00Z' } },
  ]) {
    pointer = () => Response.json({ ...manifest, ...payload });
    assert.equal((await gateway()()).statusCode, 503);
  }
  pointer = () => Response.redirect('https://release-assets.githubusercontent.com.evil.example/test');
  const request = gateway();
  const failure = await request();
  assert.equal(failure.statusCode, 503);
  assert.equal(failure.headers.get('cache-control'), 'no-store');
  const count = requests.mock.callCount();
  assert.equal((await request()).statusCode, 503);
  assert.equal(requests.mock.callCount(), count);
  assert.ok(requests.mock.calls.every(c => [base + 'current.json', base + 'standby.json'].includes(String(c.arguments[0]))));
});

test('a corrupt or overlong stream never reaches the caller and failures have a cooldown', async t => {
  const { manifest, bytes, download } = release();
  const tampered = Buffer.from(bytes);
  tampered[tampered.length - 1] ^= 1;
  let body;
  const requests = t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(manifest) : new Response(body));
  for (body of [tampered, bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.from([0])])]) {
    const request = gateway();
    const response = await request(download);
    assert.equal(response.statusCode, 503);
    assert.equal(response.body.code, 'INTELLIGENCE_UNAVAILABLE');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await request(download)).statusCode, 503);
  }
  assert.equal(requests.mock.callCount(), 6);
});

test('a malformed snapshot or generation mismatch cannot masquerade as an empty lookup', async t => {
  let artifact;
  t.mock.method(global, 'fetch', async url =>
    url === base + 'current.json' ? Response.json(artifact.manifest) : new Response(artifact.bytes));
  for (const data of [{ ...sample, facts: null }, { ...sample, statuses: [{}] },
    { ...sample, generated: '2025-01-01T00:00:00Z' }]) {
    artifact = release(data);
    artifact.manifest.generated = generated;
    const result = await gateway()({ chain: 'eip155:1', address });
    assert.equal(result.statusCode, 503);
    assert.equal(result.body.code, 'INTELLIGENCE_UNAVAILABLE');
  }
});
