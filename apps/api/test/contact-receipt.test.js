const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTH_REQUIRED = 'true';
process.env.RISK_SYNC_API_KEY = 'read-key';
process.env.RULES_ADMIN_API_KEY = 'write-key';
process.env.BACKEND_API_KEY = 'backend-key';
process.env.HMAC_SECRET = 'audit-hmac-secret-at-least-32-characters';
process.env.BACKEND_API_URL = 'https://backend.example.com';
process.env.REDIS_URL = 'redis://127.0.0.1:1';

// Requiring the route is the regression check: the previous relative import
// escaped into api/v1/_lib, which does not exist and failed before any auth.
const receiptHandler = require('../api/v1/contact/[id]/receipt');

test('contact receipt route loads and rejects unauthenticated reads', async () => {
  const req = {
    method: 'GET',
    query: { id: '9442867f-bdcf-4048-8766-a4c7b7513ea8' },
    headers: { 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    end() { return this; },
  };
  await receiptHandler(req, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});
