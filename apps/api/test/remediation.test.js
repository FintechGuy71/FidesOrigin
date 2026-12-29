const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTH_REQUIRED = 'true';
process.env.RISK_SYNC_API_KEY = 'read-key';
process.env.RULES_ADMIN_API_KEY = 'write-key';
process.env.BACKEND_API_KEY = 'backend-key';
process.env.HMAC_SECRET = 'audit-hmac-secret-at-least-32-characters';
process.env.BACKEND_API_URL = 'https://backend.example.com';
process.env.REDIS_URL = 'redis://127.0.0.1:1';

const batchHandler = require('../api/v1/risk/batch-check');
const addressHandler = require('../api/v1/risk/address/[address]');
const rulesHandler = require('../api/v1/rules');

const ADDRESS = '0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee';

function req(method, body, query = {}, admin = false) {
  return {
    method,
    body,
    query,
    headers: {
      'content-type': 'application/json',
      'x-api-key': admin ? 'write-key' : 'read-key',
    },
    socket: { remoteAddress: '127.0.0.1' },
  };
}

function res() {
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

test('batch risk uses backend and preserves Sepolia chain', async () => {
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ results: [{ address: ADDRESS, chain: 'sepolia' }], summary: {} }), { status: 200 });
  };
  const response = res();
  await batchHandler(req('POST', { addresses: [ADDRESS], chainId: 11155111 }, {}, true), response);
  assert.equal(response.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].options.body).chainId, 11155111);
  assert.match(calls[0].options.headers['X-Request-Signature'], /^[a-f0-9]{64}$/);
});

test('single address maps chain and never falls back to Ethereum mainnet', async () => {
  const calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ address: ADDRESS, chain: 'sepolia', risk_level: 'unknown' }), { status: 200 });
  };
  const response = res();
  await addressHandler(req('GET', undefined, { address: ADDRESS, chainId: '11155111' }), response);
  assert.match(calls[0], /chain=sepolia/);
  assert.doesNotMatch(calls[0], /chain=ethereum/);
});

test('unsupported chain is rejected before backend call', async () => {
  let called = false;
  global.fetch = async () => { called = true; throw new Error('unexpected'); };
  const response = res();
  await addressHandler(req('GET', undefined, { address: ADDRESS, chainId: '999999' }), response);
  assert.equal(response.statusCode, 400);
  assert.equal(called, false);
});

// Keep these requests in their own rate-limit bucket.
function listRequest(query) {
  return { ...req('GET', undefined, query), socket: { remoteAddress: '192.0.2.41' } };
}

test('SDK rule filters and pagination reach the backend unchanged', async t => {
  const query = { active_only: 'false', page_size: '20', page: '3', category: 'compliance', rule_type: 'PATTERN' };
  const items = [{ id: 41, is_active: false }];
  const call = t.mock.method(global, 'fetch', async () => Response.json({
    items, total: 41, page_size: 20, page: 3, pages: 3,
  }));
  const response = res();
  await rulesHandler(listRequest(query), response);
  assert.equal(response.statusCode, 200);
  const upstream = new URL(String(call.mock.calls[0].arguments[0]));
  assert.equal(upstream.pathname, '/api/v1/rules/');
  assert.deepEqual(Object.fromEntries(upstream.searchParams), query);
  assert.deepEqual(response.body, { rules: items, total: 41, page: 3, limit: 20 });
});

test('inactive is an exact filter and legacy offsets must identify a whole page', async t => {
  const call = t.mock.method(global, 'fetch', async () => Response.json({
    items: [], total: 21, page_size: 20, page: 3, applied_status: 'inactive',
  }));
  const response = res();
  await rulesHandler(listRequest({ status: 'inactive', limit: '20', offset: '40' }), response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.applied_status, 'inactive');
  assert.deepEqual(Object.fromEntries(new URL(String(call.mock.calls[0].arguments[0])).searchParams), {
    page_size: '20', page: '3', status: 'inactive',
  });
  for (const query of [
    { offset: '-50' }, { offset: '1' }, { offset: '50xyz' }, { page: '0' }, { page: '10001' },
    { page_size: '101' }, { limit: '2.5' }, { active_only: 'nope' }, { page: ['1', '2'] },
    { status: 'draft' }, { active_only: 'true', status: 'inactive' },
    { page_size: '10', limit: '20' }, { page: '2', offset: '0' },
  ]) {
    const invalid = res();
    await rulesHandler(listRequest(query), invalid);
    assert.equal(invalid.statusCode, 400, JSON.stringify(query));
  }
  assert.equal(call.mock.callCount(), 1);
});

test('an empty inactive page needs confirmation of the upstream filter', async t => {
  const oldPage = { items: [], total: 20, page_size: 20, page: 2 };
  const call = t.mock.method(global, 'fetch', async () => Response.json(oldPage));
  for (const data of [oldPage, { ...oldPage, applied_status: 'active' }]) {
    call.mock.mockImplementationOnce(async () => Response.json(data));
    const response = res();
    await rulesHandler(listRequest({ status: 'inactive', page: '2', page_size: '20' }), response);
    assert.equal(response.statusCode, 502);
    assert.equal(response.body.code, 'RULE_FILTER_MISMATCH');
  }
});

test('a confirmed inactive filter cannot return active rules as disabled', async t => {
  t.mock.method(global, 'fetch', async () => Response.json({
    items: [{ id: 1, is_active: true }], total: 1, page_size: 20, page: 1, applied_status: 'inactive',
  }));
  const response = res();
  await rulesHandler(listRequest({ status: 'inactive', page_size: '20' }), response);
  assert.equal(response.statusCode, 502);
  assert.equal(response.body.code, 'RULE_FILTER_MISMATCH');
});

test('legacy non-executable rules are rejected without a backend write', async () => {
  let called = false;
  global.fetch = async () => { called = true; throw new Error('unexpected'); };
  const response = res();
  await rulesHandler(req('POST', {
    name: 'legacy', conditions: [{}], actions: [{}],
  }, {}, true), response);
  assert.equal(response.statusCode, 400);
  assert.equal(called, false);
});

test('executable rules use the PostgreSQL backend and HMAC', async () => {
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ id: 1, name: 'sanctioned_list' }), { status: 201 });
  };
  const response = res();
  await rulesHandler(req('POST', {
    name: 'sanctioned_list', rule_type: 'sanctions', category: 'compliance', condition: {},
  }, {}, true), response);
  assert.equal(response.statusCode, 201);
  assert.match(calls[0].url, /\/api\/v1\/rules\/$/);
  assert.match(calls[0].options.headers['X-Request-Signature'], /^[a-f0-9]{64}$/);
});

test('backup production origin is explicit without opening preview or lookalike origins', async () => {
  const { checkOrigin } = require('../api/_lib/utils');
  const allowed = res();
  assert.equal(checkOrigin({ headers: { origin: 'https://repo-opal-mu.vercel.app' } }, allowed), true);
  assert.equal(allowed.headers['access-control-allow-origin'], 'https://repo-opal-mu.vercel.app');

  const preview = res();
  assert.equal(checkOrigin({
    headers: { origin: 'https://fidesorigin-website-gr6lrpn04-fintechguy71s-projects.vercel.app' },
  }, preview), false);
  assert.equal(preview.statusCode, 403);

  const lookalike = res();
  assert.equal(checkOrigin({
    headers: { origin: 'https://repo-opal-mu.vercel.app.evil.example' },
  }, lookalike), false);
  assert.equal(lookalike.statusCode, 403);
});

const riskHandler = require('../api/v1/risk/check');
const publicCheck = require('../lib/public/risk-check');
function checked(fields, risk_score = 0) {
  const payload = { schema_version: 'screening.v1', address: ADDRESS, risk_score: String(risk_score), ...fields };
  const sorted = Object.fromEntries(Object.keys(payload).sort().map(k => [k, payload[k]]));
  const decision_digest = require('node:crypto').createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
  return { ...payload, decision_digest };
}

const transfer = { operation: 'transfer', asset: 'native', chain: 'sepolia' };

test('a cold public check allows a 27s first response within the 51s gateway budget', async t => {
  const timeouts = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  let calls = 0;
  t.mock.method(global, 'fetch', async () => {
    if (++calls === 1) throw new Error('simulated cold read failure');
    return Response.json({ address: ADDRESS, risk_score: 0, risk_factors: [] });
  });
  const output = res();
  const request = req('GET', undefined, { address: ADDRESS });
  request.socket.remoteAddress = '192.0.2.61';
  await publicCheck(request, output);
  assert.equal(output.statusCode, 200);
  assert.deepEqual(timeouts, [35000, 15000]);
});

test('all risk routes bind the exact operation and asset to an explicit chain', async t => {
  const calls = t.mock.method(global, 'fetch', async () => Response.json({
    address: ADDRESS, chain: 'sepolia', risk_score: 0, screening: checked({
      ...transfer, list_status: 'unknown', quality: 'unavailable', action: 'review',
      transaction_authorized: false,
    }),
  }));
  for (const handler of [riskHandler, addressHandler, publicCheck]) {
    const out = res();
    await handler(req('GET', undefined, { ...transfer, address: ADDRESS }), out);
    assert.equal(out.statusCode, 200);
    const params = new URL(String(calls.mock.calls.at(-1).arguments[0])).searchParams;
    assert.deepEqual(Object.fromEntries(params), transfer);
    assert.equal(out.body.screening.transaction_authorized, false);
    for (const context of [
      { asset: 'native', operation: 'transfer' },
      { ...transfer, chain: ['sepolia'] },
      { ...transfer, asset: undefined },
      { ...transfer, operation: 'bypass' },
      { ...transfer, asset: 'native&chain=ethereum' },
    ]) {
      const invalid = res();
      await handler(req('GET', undefined, { ...context, address: ADDRESS }), invalid);
      assert.equal(invalid.statusCode, 400);
    }
  }
  assert.equal(calls.mock.callCount(), 3);
});

test('batch keeps original indexes across rejected inputs, duplicates and timed-out items', async t => {
  const a = ADDRESS.toLowerCase();
  const screening = { ...transfer, transaction_authorized: false, action: 'review', list_status: 'unknown', quality: 'unavailable' };
  const send = t.mock.method(global, 'fetch', async () => Response.json({ results: [
    { address: a, chain: 'sepolia', screening: checked(screening, 90), index: 0, risk_level: 'HIGH', risk_score: 90 },
    { address: a, chain: 'sepolia', screening: checked({ ...screening, degraded: true, reason_codes: ['timeout'] }),
      risk_score: 0, index: 1, error_code: 'timeout', risk_level: 'UNKNOWN' },
  ] }));
  const output = res();
  await batchHandler(req('POST', { ...transfer, addresses: ['invalid', ADDRESS, a] }), output);
  assert.equal(output.statusCode, 200);
  assert.deepEqual(JSON.parse(String(send.mock.calls[0].arguments[1].body)), {
    chainId: 11155111, asset: 'native', operation: 'transfer', addresses: [ADDRESS, a],
  });
  assert.deepEqual(output.body.results.map(r => r.index), [1, 2]);
  assert.equal(output.body.errors[0].index, 0);
  assert.equal(output.body.errors[0].evaluation_status, 'invalid');
  assert.equal(output.body.errors[0].record_scope, 'unavailable');
  assert.equal(output.body.results[0].evaluation_status, 'completed');
  assert.equal(output.body.results[1].evaluation_status, 'unavailable');
  assert.equal(output.body.results[1].record_scope, 'unavailable');
  assert.equal(output.body.results[1].error_code, 'timeout');
  const denied = res();
  await batchHandler(req('POST', { ...transfer, chainId: 1, addresses: [ADDRESS] }), denied);
  assert.equal(denied.statusCode, 400);
  assert.equal(send.mock.callCount(), 1);
});

test('batch reports non-string inputs by index without echoing their contents', async t => {
  const send = t.mock.method(global, 'fetch', async () => Response.json({
    results: [{ index: 0, address: ADDRESS, chain: 'sepolia' }],
  }));
  const invalid = [null, { address: ADDRESS }, ' bad address ', 42, false, [ADDRESS]];
  const failed = ['', '', ' bad address ', '', '', ''];
  for (const mixed of [false, true]) {
    const addresses = [...invalid];
    if (mixed) addresses.splice(1, 0, ADDRESS);
    const request = req('POST', { addresses });
    request.socket.remoteAddress = '192.0.2.18';
    const output = res();
    await batchHandler(request, output);
    assert.equal(output.statusCode, 200);
    assert.deepEqual(output.body.results.map(row => row.index), mixed ? [1] : []);
    assert.deepEqual(output.body.failed, failed);
    assert.deepEqual(output.body.errors, failed.map((address, i) => ({
      index: mixed && i > 0 ? i + 1 : i,
      address, error: 'Invalid Ethereum address format',
      error_code: 'invalid_address', evaluation_status: 'invalid', record_scope: 'unavailable',
    })));
    assert.equal(send.mock.callCount(), mixed ? 1 : 0);
  }
  const payload = send.mock.calls[0].arguments[1].body;
  assert.ok(typeof payload === 'string');
  assert.deepEqual(JSON.parse(payload).addresses, [ADDRESS]);
});

function batchFailureRequest() {
  const request = req('POST', { ...transfer, addresses: [ADDRESS] });
  // Keep these additional cases in their own test client's rate-limit bucket.
  request.socket.remoteAddress = '192.0.2.14';
  return request;
}

test('batch failures from either backend version never look like current evidence', async t => {
  let item;
  t.mock.method(global, 'fetch', async () => Response.json({ results: [item] }));
  for (const code of ['invalid_address', 'timeout', 'evaluation_failed']) {
    const status = code === 'invalid_address' ? 'invalid' : 'unavailable';
    for (const upgraded of [false, true]) {
      item = {
        index: 0, address: ADDRESS, chain: 'sepolia', risk_score: 0, risk_level: 'UNKNOWN',
        known_address: false, risk_factors: [], error_code: code,
        ...(upgraded ? { evaluation_status: status, record_scope: 'unavailable' } : { record_scope: 'live' }),
        screening: checked({
          ...transfer, transaction_authorized: false, degraded: true, action: 'review',
          list_status: 'unknown', quality: 'unavailable', reason_codes: [code], sources: [],
        }),
      };
      const output = res();
      await batchHandler(batchFailureRequest(), output);
      assert.equal(output.statusCode, 200);
      assert.equal(output.body.results[0].record_scope, 'unavailable');
      assert.equal(output.body.results[0].evaluation_status, status);
      assert.equal(output.body.results[0].screening.transaction_authorized, false);
    }
  }
});

test('batch errors reject inconsistent signed reasons, scope and success flags', async t => {
  const decision = {
    ...transfer, transaction_authorized: false, degraded: true, action: 'review',
    list_status: 'unknown', quality: 'unavailable', reason_codes: ['timeout'], sources: [],
  };
  const item = {
    index: 0, address: ADDRESS, chain: 'sepolia', risk_score: 0, risk_level: 'UNKNOWN',
    known_address: false, risk_factors: [], error_code: 'timeout', record_scope: 'unavailable',
    evaluation_status: 'unavailable', screening: checked(decision),
  };
  let patch;
  t.mock.method(global, 'fetch', async () => Response.json({ results: [{ ...item, ...patch }] }));
  for (patch of [
    { error_code: 'evaluation_failed' }, { record_scope: 'live' }, { evaluation_status: 'completed' },
    { error_code: null, record_scope: 'live', evaluation_status: 'completed' },
    { screening: checked({ ...decision, action: 'allow' }) },
    { screening: checked({ ...decision, transaction_authorized: true }) },
    { screening: checked({ ...decision, degraded: false }) },
    { screening: checked({ ...decision, reason_codes: [] }) },
    { screening: checked({ ...decision, sources: ['ofac'] }) },
  ]) {
    const output = res();
    await batchHandler(batchFailureRequest(), output);
    assert.equal(output.statusCode, 502);
  }
});

test('scoped checks reject silently dropped, misbound or authorizing upstream responses', async t => {
  const base = { address: ADDRESS, chain: 'sepolia', risk_score: 0 };
  const valid = { ...transfer, transaction_authorized: false, action: 'review', list_status: 'unknown', quality: 'unavailable' };
  let response;
  t.mock.method(global, 'fetch', async () => Response.json(response));
  for (const screening of [undefined, { ...valid, chain: 'ethereum' }, { ...valid, asset: null },
    { ...valid, operation: 'screen' }, { ...valid, transaction_authorized: true }, { ...valid, action: 'allow' }]) {
    response = { ...base, screening: screening && checked(screening) };
    const output = res();
    await riskHandler(req('GET', undefined, { ...transfer, address: ADDRESS }), output);
    assert.equal(output.statusCode, 502);
  }
  const row = { ...base, screening: checked(valid), index: 0 };
  for (const results of [[row], [row, row], [row, { ...row, index: 1, address: '0x' + '1'.repeat(40) }]]) {
    response = { results };
    const output = res();
    await batchHandler(req('POST', { ...transfer, addresses: [ADDRESS, ADDRESS] }), output);
    assert.equal(output.statusCode, 502);
  }
});

test('only explicit inactive drafts can store an unsupported single condition', async t => {
  const rule = { name: 'future_rule', rule_type: 'PATTERN', category: 'compliance', condition: { future: true } };
  const call = t.mock.method(global, 'fetch', async () => Response.json({ id: 2, is_active: false }, { status: 201 }));
  for (const is_active of [true, undefined, 'false', 0, false]) {
    const response = res();
    await rulesHandler(req('POST', { ...rule, is_active }, {}, true), response);
    assert.equal(response.statusCode, is_active === false ? 201 : 400);
  }
  assert.equal(call.mock.callCount(), 1);
  assert.match(String(call.mock.calls[0].arguments[0]), /\/api\/v1\/rules\/drafts$/);
  assert.equal(JSON.parse(String(call.mock.calls[0].arguments[1].body)).is_active, false);
});

test('public screening preserves archive review and rejects conflicting archive claims', async t => {
  const review = {
    operation: 'screen', chain: 'sepolia', asset: null, action: 'review', transaction_authorized: false,
    quality: 'valid', list_status: 'no_match', degraded: false, registry_flag: false,
    community_scope: 'historical_only', community_listed: true, reason_codes: ['scam_sniffer_historical'],
  };
  const fallback = {
    ...review, quality: 'stale', list_status: 'unknown', degraded: true, community_listed: null,
    reason_codes: ['evidence_outside_window', 'scam_sniffer_historical'],
  };
  let upstream;
  t.mock.method(global, 'fetch', async () => Response.json(upstream));
  async function check(fields, score = 0) {
    upstream = { address: ADDRESS, chain: 'sepolia', risk_score: score, screening: checked(fields, score) };
    const output = res();
    const request = req('GET', undefined, { operation: 'screen', address: ADDRESS, lang: 'cn' });
    request.socket.remoteAddress = '127.0.0.2';
    await publicCheck(request, output);
    return output;
  }
  for (const { record, score } of [
    { record: review, score: 0 },
    { record: fallback, score: 0 },
    { record: { ...review, action: 'block', list_status: 'match', registry_flag: true }, score: 100 },
    { record: { ...review, action: 'block', reason_codes: [...review.reason_codes, 'high_risk_score'] }, score: 85 },
  ]) {
    const output = await check(record, score);
    assert.equal(output.statusCode, 200);
    assert.deepEqual(output.body.screening, checked(record, score));
    assert.equal(output.body.record_scope,
      record.list_status === 'match' || score > 0 ? 'live' : 'historical_only');
  }
  for (const change of [
    { action: 'allow' }, { action: 'block' }, { community_scope: 'live' }, { community_scope: undefined },
    { reason_codes: [] }, { community_listed: false }, { community_listed: null }, { community_listed: 'true' },
    { registry_flag: true }, { action: 'block', reason_codes: ['scam_sniffer_historical', 'high_risk_score'] },
  ]) {
    assert.equal((await check({ ...review, ...change })).statusCode, 502);
  }
  assert.equal((await check(review, 85)).statusCode, 502);
});

test('record scope is derived during rollout and rejects a conflicting backend label', async t => {
  const historical = {
    operation: 'screen', chain: 'sepolia', asset: null, action: 'review', transaction_authorized: false,
    quality: 'valid', list_status: 'no_match', degraded: false, registry_flag: false,
    community_scope: 'historical_only', community_listed: true,
    reason_codes: ['scam_sniffer_historical'],
  };
  let upstream;
  t.mock.method(global, 'fetch', async () => Response.json(upstream));
  for (const [recordScope, expected] of [[undefined, 200], ['historical_only', 200], ['live', 502], ['unknown', 502]]) {
    upstream = {
      address: ADDRESS, chain: 'sepolia', risk_score: 0,
      ...(recordScope === undefined ? {} : { record_scope: recordScope }),
      screening: checked(historical),
    };
    const output = res();
    await riskHandler(req('GET', undefined, { operation: 'screen', address: ADDRESS }), output);
    assert.equal(output.statusCode, expected);
    if (expected === 200) assert.equal(output.body.record_scope, 'historical_only');
  }
});

test('authoritative list records keep a valid scope when no screening decision is present', () => {
  const { validRecordScope, withRecordScope } = require('../lib/record-scope');
  for (const record_scope of ['live', 'historical_only']) {
    const record = { address: ADDRESS, record_scope };
    assert.equal(validRecordScope(record), true);
    assert.equal(withRecordScope(record), record);
  }
  assert.equal(validRecordScope({ address: ADDRESS, record_scope: 'unknown' }), false);
  assert.equal(withRecordScope({ address: ADDRESS, record_scope: 'unknown' }), null);
  assert.deepEqual(withRecordScope({ address: ADDRESS }), { address: ADDRESS });
});

test('only a current, complete read-only no-match can be shown as allow', async t => {
  const now = Date.now();
  const assessment = {
    address: ADDRESS, operation: 'screen', chain: 'sepolia', asset: null, action: 'allow',
    transaction_authorized: false, quality: 'valid', list_status: 'no_match',
    sources: [], covered_sources: ['ofac', 'hmt', 'openSanctions'], reason_codes: [], policy_version: 'p1',
    data_version: 'v2', degraded: false, registry_flag: false, community_listed: false,
    evidence_at: new Date(now - 60000).toISOString(), expires_at: new Date(now + 60000).toISOString(),
    block_number: 1, block_hash: '0x' + '1'.repeat(64), root: '0x' + '2'.repeat(64),
  };
  let screening;
  t.mock.method(global, 'fetch', async () => Response.json({
    address: ADDRESS, chain: 'sepolia', risk_score: 0, screening,
  }));
  const { matchesScope } = require('../lib/decision');
  const fields = { address: ADDRESS, chain: 'sepolia', risk_score: 0, screening: checked(assessment) };
  const context = { chain: 'sepolia', fields: { operation: 'screen' } };
  for (const name of ['registry_risk_signal', 'database_risk_signal', 'sanctioned_list', 'scam_list']) {
    assert.equal(matchesScope({ ...fields, risk_factors: [{ name }] }, ADDRESS, context), false);
  }
  assert.equal(matchesScope({ ...fields, tags: ['customer-note'] }, ADDRESS, context), true);
  for (const tags of [['registry_risk_signal'], ['note', 'database_risk_signal'], 'invalid', [1]]) {
    assert.equal(matchesScope({ ...fields, risk_factors: [], tags }, ADDRESS, context), false);
  }
  for (const change of [{}, { triggered_rule_ids: [1] }, { expires_at: new Date(now - 1).toISOString() }, { address: '0x' + '1'.repeat(40) },
    { covered_sources: ['ofac'] }, { community_listed: null }, { registry_flag: true }, { degraded: true }, { data_version: null }, { root: null }]) {
    screening = checked({ ...assessment, ...change });
    const output = res();
    await riskHandler(req('GET', undefined, { address: ADDRESS }), output);
    assert.equal(output.statusCode, Object.keys(change).length ? 502 : 200);
  }
});

test('the gateway checks the echoed scope and canonical decision checksum before localization', async t => {
  const { createHash } = require('node:crypto');
  const payload = {
    action: 'review', address: ADDRESS.toLowerCase(), asset: 'native', chain: 'sepolia',
    list_status: 'unknown', operation: 'transfer', quality: 'unavailable',
    reason_codes: ['no_confirmed_version'], risk_score: '72.0', schema_version: 'screening.v1',
    transaction_authorized: false,
  };
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  let screening = { ...payload, decision_digest: digest };
  let risk_score = 72;
  t.mock.method(global, 'fetch', async () => Response.json({ address: ADDRESS, risk_score, chain: 'sepolia', screening }));
  for (const change of ['none', 'score', 'digest', 'data']) {
    risk_score = change === 'score' ? 0 : 72;
    screening = { ...payload, decision_digest: change === 'digest' ? 'x' : digest };
    if (change === 'data') screening.reason_codes = [];
    const output = res();
    await riskHandler(req('GET', undefined, { ...transfer, address: ADDRESS }), output);
    assert.equal(output.statusCode, change === 'none' ? 200 : 502);
  }
});
