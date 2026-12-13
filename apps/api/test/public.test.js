const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.AUTH_REQUIRED = 'true';
process.env.RISK_SYNC_API_KEY = 'read-key';
process.env.RULES_ADMIN_API_KEY = 'write-key';
process.env.BACKEND_API_KEY = 'backend-key';
process.env.HMAC_SECRET = 'audit-hmac-secret-at-least-32-characters';
process.env.BACKEND_API_URL = 'https://backend.example.com';
process.env.REDIS_URL = 'redis://127.0.0.1:1';

const publicHandler = require('../api/v1/public/[action]');

function request(method, query = {}) {
  return {
    method,
    query,
    headers: { 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
  };
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    end() { return this; },
  };
}

test('public dispatcher preserves the statistics URL and response', async () => {
  const calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ risk_addresses_total: 5348, generated_at: '2026-11-30T07:23:40.900717+00:00' }), { status: 200 });
  };
  const res = response();
  await publicHandler(request('GET', { action: 'stats' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.risk_addresses_total, 5348);
  assert.deepEqual(calls, ['https://backend.example.com/api/v1/public/stats']);
});

test('concurrent statistics readers share one request and never cache bad payloads', async t => {
  const file = require.resolve('../lib/public/stats');
  delete require.cache[file];
  const stats = require(file);
  const valid = { risk_addresses_total: 0, generated_at: '2026-12-01T00:00:00Z' };
  const results = [
    new Response('unavailable', { status: 503 }),
    new Response('not JSON'),
    Response.json({ ...valid, risk_addresses_total: -1 }),
    Response.json({ ...valid, blocked_today: 1.5 }),
    Response.json({ ...valid, generated_at: '' }),
    Response.json(valid),
  ];
  const fetchMock = t.mock.method(global, 'fetch', async () => {
    await new Promise(resolve => setImmediate(resolve));
    return results.shift();
  });
  for (const status of [503, 502, 502, 502, 502]) {
    const res = response();
    await stats(request('GET'), res);
    assert.equal(res.statusCode, status);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['vercel-cdn-cache-control'], undefined);
  }
  const responses = [response(), response(), response()];
  await Promise.all(responses.map(res => stats(request('GET'), res)));
  for (const res of responses) {
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, valid);
    assert.match(res.headers['vercel-cdn-cache-control'], /s-maxage=60/);
  }
  assert.equal(fetchMock.mock.callCount(), 6);
});

test('aggregate freshness is measured from completion and never extended by a cache hit', async t => {
  const { aggregateCache, sendAggregate } = require('../lib/public/aggregate-cache');
  let clock = 100000;
  t.mock.method(Date, 'now', () => clock);
  let calls = 0;
  const read = aggregateCache(async () => {
    clock += 28426;
    return ++calls;
  });
  const first = await read();
  clock += 59000;
  const res = response();
  sendAggregate(res, await read());
  assert.equal(res.body, first.value);
  assert.match(res.headers['cache-control'], /max-age=1,/);
  clock += 1000;
  assert.equal((await read()).value, 2);
});

test('public dispatcher preserves strict risk-check validation', async () => {
  let called = false;
  global.fetch = async () => { called = true; throw new Error('unexpected'); };
  const res = response();
  await publicHandler(request('GET', { action: 'risk-check', address: 'invalid' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'INVALID_ADDRESS');
  assert.equal(called, false);
});

test('public dispatcher does not expose implementation helpers or other actions', async () => {
  for (const action of ['unknown', '__proto__', 'constructor', ['stats', 'risk-check']]) {
    const res = response();
    await publicHandler(request('GET', { action }), res);
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, 'NOT_FOUND');
  }
});

test('serverless function count stays within the Hobby deployment budget', () => {
  const api = path.join(__dirname, '..', 'api');
  const functions = fs.readdirSync(api, { recursive: true })
    .map(file => file.toString().replaceAll('\\', '/'))
    .filter(file => /\.(?:js|ts|mjs|cjs)$/.test(file) && !file.startsWith('_') && !file.split('/').includes('node_modules'));
  assert.ok(functions.length <= 12, `Deployment contains ${functions.length} functions: ${functions.join(', ')}`);
  assert.ok(functions.includes('v1/public/[action].js'));
  assert.ok(!functions.includes('v1/public/stats.js'));
  assert.ok(!functions.includes('v1/public/risk-check.js'));
});
