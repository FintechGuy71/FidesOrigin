'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');

process.env.AUTH_REQUIRED = 'true';
process.env.RISK_SYNC_API_KEY = 'test-read';
process.env.RULES_ADMIN_API_KEY = 'test-write';
process.env.BACKEND_API_KEY = 'test-backend-key';
process.env.BACKEND_API_URL = 'https://backend.example.test';
process.env.REDIS_URL = 'redis://127.0.0.1:1';
const publicHandler = require('../api/v1/public/[action]');
const marker = 'X-FidesOrigin-Read-Only';
const address = '0x' + 'ab'.repeat(20);
const context = { action: 'risk-check', address, chain: 'sepolia', operation: 'screen' };
const fields = {
  action: 'block', address, asset: null, chain: 'sepolia', list_status: 'match',
  operation: 'screen', quality: 'valid', risk_score: '100', schema_version: 'screening.v1',
  transaction_authorized: false,
};
function evidence(decision = fields) {
  const digest = createHash('sha256').update(JSON.stringify(decision)).digest('hex');
  return { address, chain: 'sepolia', risk_score: 100, screening: { ...decision, decision_digest: digest } };
}
const payload = evidence();

async function check(query, raw = '', ip = '192.0.2.1') {
  const res = {
    statusCode: 200,
    headers: new Headers(),
    body: undefined,
    setHeader(name, value) { this.headers.set(name, value); },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
  await publicHandler({
    method: 'GET', query: { ...context, ...query }, url: '/v1/public/risk-check' + raw,
    headers: { 'x-fidesorigin-read-only': 'true' }, socket: { remoteAddress: ip },
  }, res);
  return res;
}

test('the public read-only check forwards one explicit flag and confirms only the backend response', async t => {
  const requests = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return Response.json(payload, { headers: { [marker]: 'true' } });
  });
  const result = await check({ read_only: 'true' }, '?read_only=true');
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers.get(marker), 'true');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(result.headers.get('x-ratelimit-limit'), '20');
  assert.equal(result.body.screening.transaction_authorized, false);
  assert.equal(requests[0].options.method, 'GET');
  assert.equal(requests[0].options.headers['x-fidesorigin-read-only'], undefined);
  assert.equal(requests[0].url, `https://backend.example.test/api/v1/address/${address}/risk-observation?chain=sepolia&operation=screen&read_only=true`);

  const ordinary = await check({});
  assert.equal(ordinary.statusCode, 200);
  assert.equal(ordinary.headers.get(marker), null);
  assert.equal(ordinary.headers.get('cache-control'), null);
  assert.equal(requests[1].url, `https://backend.example.test/api/v1/address/${address}/risk?chain=sepolia&operation=screen`);
});

test('invalid flags and collapsed duplicate query parameters cannot fall back to an ordinary lookup', async t => {
  const fetch = t.mock.method(global, 'fetch', async () => Response.json(payload));
  for (const read_only of ['false', '1', 'True', 'true ', '', null, true, ['true'], ['true', 'true']]) {
    assert.equal((await check({ read_only }, '', '192.0.2.2')).statusCode, 400);
  }
  for (const raw of [
    '?read_only=true&read%5Fonly=true',
    '?read_only=false&read_only=true',
    '?read_only%5B%5D=true',
    '?read_only=true&force_refresh=true',
  ]) {
    assert.equal((await check({ read_only: 'true' }, raw, '192.0.2.2')).statusCode, 400, raw);
  }
  assert.equal((await check({ read_only: 'true', force_refresh: 'true' })).statusCode, 400);
  assert.equal((await check({ 'read_only[]': 'true' })).statusCode, 400);
  assert.equal((await check({}, '?read_only=true')).statusCode, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test('read-only transfers retain the asset and chain checks', async t => {
  const data = evidence({ ...fields, operation: 'transfer', asset: 'native' });
  const fetch = t.mock.method(global, 'fetch', async () => Response.json(data, { headers: { [marker]: 'true' } }));
  const transfer = { chain: undefined, chainId: '11155111', operation: 'transfer', read_only: 'true' };
  const missing = await check(transfer);
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.code, 'MISSING_CONTEXT');
  assert.equal(missing.headers.get(marker), null);

  const result = await check({ ...transfer, asset: 'native' });
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers.get(marker), 'true');
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[0], `https://backend.example.test/api/v1/address/${address}/risk-observation?chain=sepolia&operation=transfer&asset=native&read_only=true`);
});

test('read-only and ordinary lookups share the same public rate limit', async t => {
  const fetch = t.mock.method(global, 'fetch', async () => Response.json(payload, { headers: { [marker]: 'true' } }));
  const ip = '192.0.2.3';
  for (let i = 0; i < 20; ++i) {
    const query = i % 2 ? { read_only: 'true' } : {};
    assert.equal((await check(query, '', ip)).statusCode, 200);
  }
  const limited = await check({ read_only: 'true' }, '', ip);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers.get(marker), null);
  assert.equal(fetch.mock.callCount(), 20);
});

test('an old backend, an untrusted client header or mismatched evidence cannot certify a read-only lookup', async t => {
  let reply;
  t.mock.method(global, 'fetch', async () => reply);
  for (const token of [undefined, 'false', 'TRUE', 'true, true']) {
    reply = Response.json(payload, { headers: token ? { [marker]: token } : {} });
    const res = await check({ read_only: 'true' });
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.code, 'READ_ONLY_UNCONFIRMED');
    assert.equal(res.headers.get(marker), null);
  }
  reply = Response.json({ ...payload, chain: 'ethereum' }, { headers: { [marker]: 'true' } });
  const mismatch = await check({ read_only: 'true' });
  assert.equal(mismatch.statusCode, 502);
  assert.equal(mismatch.body.code, 'SCREENING_MISMATCH');
  assert.equal(mismatch.headers.get(marker), null);
});

test('a rolling deployment fails closed on old backends and never falls back to a materializing GET', async t => {
  const requests = [];
  const action = 'risk-observation';
  t.mock.method(global, 'fetch', async url => {
    requests.push(url);
    return Response.json({ detail: 'Not Found' }, { status: 404 });
  });
  for (const params of [{ action }, { action, read_only: 'false' }, { action, read_only: 'true', force_refresh: 'false' }]) {
    assert.equal((await check(params, '', '192.0.2.6')).statusCode, 400);
  }
  assert.equal(requests.length, 0);
  const result = await check({ action, read_only: 'true' }, '?read_only=true', '192.0.2.6');
  assert.equal(result.statusCode, 404);
  assert.equal(result.headers.get(marker), null);
  assert.deepEqual(requests, [`https://backend.example.test/api/v1/address/${address}/risk-observation?chain=sepolia&operation=screen&read_only=true`]);
});

test('the dedicated probe shares the public policy checks and read-only confirmation', async t => {
  t.mock.method(global, 'fetch', async () => Response.json(payload, { headers: { [marker]: 'true' } }));
  const result = await check({ action: 'risk-observation', read_only: 'true' }, '?read_only=true', '192.0.2.7');
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers.get(marker), 'true');
  assert.equal(result.headers.get('x-ratelimit-limit'), '20');
  assert.equal(result.body.screening.transaction_authorized, false);
});
