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
