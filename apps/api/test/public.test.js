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

const statsExample = {
  methodology: 'sepolia-attributed-v2',
  risk_addresses_total: 4,
  risk_addresses_high: 4,
  sanctions_addresses: 4,
  phishing_addresses: 0,
  overlap_addresses: 0,
  sources: { ofac: 3, uksl: 1, opensanctions: 4, scam_sniffer: 0 },
  archive: {
    source: 'scam_sniffer', status: 'historical', address_count: 2530,
    updated_at: '2024-02-28T16:32:49Z', checked_at: '2026-12-17T14:24:30.648Z',
    sha256: 'f98357d00bce95aaedcd0585449571b868da8775b5af36bca3284464265d5226',
  },
  evidence_at: '2026-12-17T14:24:32.958Z',
  expires_at: '2026-12-18T16:24:26.898Z',
  monitored_transactions: 0,
  blocked_today: 0,
  generated_at: '2026-12-19T07:23:40.900717+00:00',
};

test('public statistics keep historical addresses separate and preserve expired snapshot times', async t => {
  const upstream = {
    ...statsExample,
    address: 'private query',
    sources: { ...statsExample.sources, rows: ['private match'] },
    archive: { ...statsExample.archive, addresses: ['private match'] },
  };
  const fetchMock = t.mock.method(global, 'fetch', async () => Response.json(upstream));
  const res = response();
  await publicHandler(request('GET', { action: 'stats' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, statsExample);
  assert.equal(fetchMock.mock.calls[0].arguments[0], 'https://backend.example.com/api/v1/public/stats?methodology=sepolia-attributed-v2');
});

test('the public union is bound to both current releases and never mutates the original list', async t => {
  const reader = require('../lib/public/intelligence');
  const time = new Date(Date.now() - 60000).toISOString();
  const end = new Date(Date.now() + 120000).toISOString();
  const root = '0x' + '11'.repeat(32);
  const valid = {
    methodology: 'evm-address-union-v1', total: 6, screening: 4, issuer_addresses: 3, issuer_labels: 5,
    overlap: 1, issuer_root: root, issuer_block: 500, issuer_generated_at: time, expires_at: end,
  };
  const manifest = { generated: time, issuer_labels: {
    root, as_of_block: 500, active: 5, addresses: 3, expires_at: end, anchor: { valid_until: end },
  } };
  const current = t.mock.method(reader, 'readIssuerManifest', async () => manifest);
  let union;
  t.mock.method(global, 'fetch', async (_url, options) => {
    assert.equal(options.headers['X-FidesOrigin-Risk-Union'], 'evm-v1');
    return Response.json({ ...statsExample, data_version: 'ac'.repeat(32), block_number: 600,
      root, generated_at: time, expires_at: end, risk_union: union });
  });
  for (const change of [{}, { total: 7 }, { overlap: -1 }, { issuer_labels: 3 }, { issuer_root: 'old' },
    { issuer_block: 499 }, { expires_at: time }, { screening: 3, total: 5 }, { unavailable: true }]) {
    union = { ...valid, members: ['private'], ...change };
    if (change.unavailable) current.mock.mockImplementation(async () => null);
    const file = require.resolve('../lib/public/stats');
    delete require.cache[file];
    const res = response(), req = request('GET');
    req.socket.remoteAddress = '192.0.2.63';
    await require(file)(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.risk_addresses_total, 4);
    assert.deepEqual(res.body.risk_union, Object.keys(change).length ? undefined : valid);
  }
});

function unionReader(t) {
  const file = require.resolve('../lib/public/stats');
  delete require.cache[file];
  const stats = require(file);
  const now = Date.now();
  const at = ms => new Date(now + ms).toISOString();
  const root = '0x' + '1a'.repeat(32);
  const manifest = { generated: at(-60000), issuer_labels: {
    root, active: 5, addresses: 3, as_of_block: 500, expires_at: at(3600000),
    anchor: { valid_until: at(86400000) },
  } };
  const payload = {
    ...statsExample, data_version: 'ac'.repeat(32), block_number: 600,
    root: '0x' + 'ab'.repeat(32), generated_at: at(-1000), expires_at: at(7200000),
    risk_union: {
      methodology: 'evm-address-union-v1', total: 6, screening: 4, issuer_addresses: 3, issuer_labels: 5,
      overlap: 1, issuer_root: root, issuer_block: 500, issuer_generated_at: at(-60000), expires_at: at(3600000),
    },
  };
  const current = t.mock.method(require('../lib/public/intelligence'), 'readIssuerManifest', async () => manifest);
  const backend = t.mock.method(global, 'fetch', async () => Response.json(payload));
  async function read() {
    const res = response(), req = request('GET');
    req.socket.remoteAddress = '192.0.2.81';
    await stats(req, res);
    assert.equal(res.statusCode, 200);
    return res;
  }
  return { read, at, now, manifest, payload, backend, current };
}

test('statistics retain a verified intersection across adjacent snapshots of identical members', async t => {
  const { read, at, payload, backend } = unionReader(t);
  Object.assign(payload.risk_union, {
    issuer_block: 275, issuer_generated_at: at(-2760000), expires_at: at(900000),
  });
  const res = await read();
  assert.deepEqual(res.body.risk_union, payload.risk_union);
  assert.equal(backend.mock.callCount(), 1);
});

test('statistics revalidate an older gateway manifest once on rotation', async t => {
  const { read, at, manifest, payload, current, backend } = unionReader(t);
  const old = { generated: at(-2760000), issuer_labels: { ...manifest.issuer_labels,
    root: '0x' + '31'.repeat(32), as_of_block: 275 } };
  current.mock.mockImplementation(options => options?.refresh ? manifest : old);
  const results = await Promise.all([read(), read()]);
  for (const res of results) assert.deepEqual(res.body.risk_union, payload.risk_union);
  assert.equal(current.mock.callCount(), 2);
  assert.equal(backend.mock.callCount(), 1);
});

test('statistics revalidate expired issuer evidence even when the root stays unchanged', async t => {
  const { read, at, manifest, payload, current, backend } = unionReader(t);
  const old = { generated: at(-2760000), issuer_labels: { ...manifest.issuer_labels,
    as_of_block: 275, expires_at: at(-1) } };
  current.mock.mockImplementation(options => options?.refresh ? manifest : old);
  assert.deepEqual((await read()).body.risk_union, payload.risk_union);
  assert.equal(backend.mock.callCount(), 1);
});

test('statistics retry a rotated backend once and return both releases from that response', async t => {
  const { read, at, manifest, payload, backend } = unionReader(t);
  const old = { ...payload, risk_union: { ...payload.risk_union, issuer_block: 275,
    issuer_generated_at: at(-2760000), issuer_root: '0x' + '31'.repeat(32) } };
  const fresh = { ...payload, data_version: 'dc'.repeat(32), block_number: 601,
    root: '0x' + 'cd'.repeat(32), risk_union: { ...payload.risk_union, overlap: 2, total: 5 } };
  backend.mock.mockImplementation((_url, options) => Response.json(
    options.headers['X-FidesOrigin-Issuer-Root'] === manifest.issuer_labels.root ? fresh : old));
  const results = await Promise.all([read(), read()]);
  for (const res of results) assert.deepEqual(res.body, fresh);
  assert.equal(backend.mock.callCount(), 2);
});

test('statistics never extend an adjacent union past the earlier proof deadline', async t => {
  const { read, at, manifest, payload, now, backend } = unionReader(t);
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  Object.assign(manifest.issuer_labels, { as_of_block: 501, expires_at: at(5000) });
  manifest.generated = at(-1000);
  const first = await read();
  assert.deepEqual(first.body.risk_union, { ...payload.risk_union, expires_at: at(5000) });
  assert.equal(first.headers['vercel-cdn-cache-control'], 'public, s-maxage=5');
  clock += 5001;
  manifest.generated = at(4000);
  Object.assign(manifest.issuer_labels, { as_of_block: 502, expires_at: at(7200000) });
  Object.assign(payload.risk_union, { issuer_block: 502, issuer_generated_at: at(4000), expires_at: at(7200000) });
  assert.deepEqual((await read()).body.risk_union, payload.risk_union);
  assert.equal(backend.mock.callCount(), 2);
});

test('statistics withhold a mismatched root, throttle retries and recover without stale CDN fallback', async t => {
  const { read, at, now, payload, backend } = unionReader(t);
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const current = payload.risk_union;
  payload.risk_union = { ...current, issuer_generated_at: at(-2760000),
    issuer_block: 275, issuer_root: '0x' + '31'.repeat(32) };
  const first = await read();
  assert.equal(first.body.risk_union, undefined);
  assert.equal(first.headers['vercel-cdn-cache-control'], 'public, s-maxage=5');
  clock += 4000;
  assert.equal((await read()).body.risk_union, undefined);
  assert.equal(backend.mock.callCount(), 2);
  clock += 1001;
  payload.risk_union = current;
  assert.deepEqual((await read()).body.risk_union, current);
  assert.equal(backend.mock.callCount(), 3);
});

test('statistics relay a consistent official/review partition and proof of the same release', async t => {
  const file = require.resolve('../lib/public/stats');
  delete require.cache[file];
  const stats = require(file);
  const current = {
    ...statsExample, official_list_addresses: 3, review_required_addresses: 1,
    data_version: 'ab'.repeat(32), block_number: 188, root: '0x' + '39'.repeat(32),
  };
  const req = request('GET');
  req.socket.remoteAddress = '192.0.2.13';
  let payload;
  t.mock.method(global, 'fetch', async () => Response.json(payload));
  for (const changes of [
    { review_required_addresses: undefined },
    { official_list_addresses: null },
    { review_required_addresses: 0 },
    { official_list_addresses: 2.5, review_required_addresses: 1.5 },
    { official_list_addresses: 5, review_required_addresses: -1 },
    { sources: { ...statsExample.sources, ofac: 1, uksl: 1 } },
    { data_version: undefined },
    { block_number: null },
    { block_number: '188' },
    { block_number: 0 },
    { root: '0x' + '0'.repeat(64) },
    { data_version: 'private' },
    { data_version: '0'.repeat(64) },
  ]) {
    payload = { ...current, ...changes };
    const rejected = response();
    await stats(req, rejected);
    assert.equal(rejected.statusCode, 502);
    assert.equal(rejected.headers['cache-control'], 'no-store');
  }
  payload = { ...current, private: 'not public' };
  const res = response();
  await stats(req, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, current);
});

test('the gateway rejects stale statistics contracts and archive rows presented as active', async t => {
  const file = require.resolve('../lib/public/stats');
  delete require.cache[file];
  const stats = require(file);
  const inflated = {
    ...statsExample,
    risk_addresses_total: 2534, phishing_addresses: 2530,
    sources: { ...statsExample.sources, scam_sniffer: 2530 },
  };
  const valid = { ...statsExample, archive: { ...statsExample.archive, checked_at: null } };
  const req = request('GET');
  req.socket.remoteAddress = '127.0.0.2';
  let payload;
  t.mock.method(global, 'fetch', async () => Response.json(payload));
  for (payload of [
    { ...inflated, methodology: 'sepolia-tagged-v1' },
    inflated,
    { ...statsExample, overlap_addresses: 1 },
    { ...statsExample, archive: undefined },
    { ...statsExample, archive: { ...statsExample.archive, source: 'unverified' } },
    { ...statsExample, archive: { ...statsExample.archive, status: 'live' } },
    { ...statsExample, archive: { ...statsExample.archive, address_count: -1 } },
    { ...statsExample, archive: { ...statsExample.archive, sha256: 'invalid' } },
    { ...statsExample, evidence_at: undefined },
    { ...statsExample, evidence_at: '2026-12-20T07:23:40Z', expires_at: '2026-12-21T07:23:40Z' },
    { ...statsExample, expires_at: '2026-12-17T22:24:32.958+08:00' },
    { ...statsExample, archive: { ...statsExample.archive, updated_at: '2024-02-30T00:00:00Z' } },
    { ...statsExample, archive: { ...statsExample.archive, checked_at: undefined } },
    { ...statsExample, archive: { ...statsExample.archive, checked_at: '2023-12-17T00:00:00Z' } },
    { ...statsExample, archive: { ...statsExample.archive, checked_at: '2026-12-20T00:00:00Z' } },
    { ...statsExample, archive: { ...statsExample.archive, address_count: 0 } },
    { ...statsExample, archive: { ...statsExample.archive, checked_at: '2026-12-17T16:00:00Z' } },
    { ...valid, archive: { ...valid.archive, updated_at: '2026-12-17T16:00:00Z' } },
  ]) {
    const res = response();
    await stats(req, res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.headers['cache-control'], 'no-store');
  }
  payload = valid;
  const restored = response();
  await stats(req, restored);
  assert.equal(restored.statusCode, 200);
  assert.deepEqual(restored.body, valid);
});

test('concurrent statistics readers share one request and never cache bad payloads', async t => {
  const file = require.resolve('../lib/public/stats');
  delete require.cache[file];
  const stats = require(file);
  const valid = {
    ...statsExample,
    risk_addresses_total: 0,
    risk_addresses_high: 0,
    sanctions_addresses: 0,
    phishing_addresses: 0,
    overlap_addresses: 0,
    sources: { ofac: 0, uksl: 0, opensanctions: 0, scam_sniffer: 0 },
  };
  const invalid = [
    new Response('not JSON'),
    Response.json({ ...statsExample, methodology: undefined }),
    Response.json({ ...statsExample, methodology: 'all-rows' }),
    Response.json({ ...statsExample, risk_addresses_total: 5364 }),
    Response.json({ ...statsExample, risk_addresses_high: 25 }),
    Response.json({ ...valid, risk_addresses_total: -1 }),
    Response.json({ ...valid, blocked_today: 1.5 }),
    Response.json({ ...valid, generated_at: '2026' }),
    Response.json({ ...valid, generated_at: '2026-02-30T00:00:00Z' }),
    Response.json({ ...statsExample, risk_addresses_total: 21, overlap_addresses: 5 }),
    Response.json({ ...statsExample, sources: { ...statsExample.sources, scam_sniffer: 21 } }),
    Response.json({ ...statsExample, sources: { ...statsExample.sources, ofac: 5 } }),
    Response.json({ ...statsExample, sources: { ...statsExample.sources, opensanctions: 1, ofac: 1 } }),
    Response.json({ ...statsExample, sources: { ...statsExample.sources, uksl: undefined } }),
  ];
  const results = [
    Response.json({ message: 'private query', code: 'DB', details: { address: 'private query' } }, { status: 503 }),
    ...invalid,
    Response.json(valid),
  ];
  const fetchMock = t.mock.method(global, 'fetch', async () => {
    await new Promise(resolve => setImmediate(resolve));
    return results.shift();
  });
  for (const status of [503, ...invalid.map(() => 502)]) {
    const res = response();
    await stats(request('GET'), res);
    assert.equal(res.statusCode, status);
    assert.doesNotMatch(JSON.stringify(res.body), /private query/);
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
  assert.equal(fetchMock.mock.callCount(), invalid.length + 2);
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

test('public risk checks localize evidence without reclassifying signals', async t => {
  const address = '0x' + '1'.repeat(40);
  const factors = [
    { name: 'sanctioned_list', score: 100, description: 'Sepolia RiskRegistry 官方制裁名单在册（链上回读）' },
    { name: 'scam_list', score: 75, description: '风险情报库在册（钓鱼/诈骗等社区情报；非官方制裁链上回读）' },
    { name: 'reported_address', score: 10, description: '地址被举报 3 次' },
    { name: 'custom', score: 10, description: 'Partner evidence' },
    { name: 'partner', score: 5, description: '地址被举报 3 次' },
  ];
  const upstream = { address, risk_level: 'CRITICAL', risk_factors: factors };
  const fetchMock = t.mock.method(global, 'fetch', async () => Response.json(upstream));
  /** @type {Array<[string | undefined, RegExp]>} */
  const cases = [[undefined, /on-chain/], ['en', /on-chain/], ['cn', /链上/], ['tw', /鏈上/], ['jp', /オンチェーン/]];
  for (const [lang, expected] of cases) {
    const res = response();
    await publicHandler(request('GET', { action: 'risk-check', address, lang }), res);
    assert.equal(res.statusCode, 200);
    assert.match(res.body.risk_factors[0].description, expected);
    assert.match(res.body.risk_factors[2].description, /3/);
    assert.equal(res.body.risk_factors[3].description, 'Partner evidence');
    assert.deepEqual(res.body.risk_factors[4], factors[4]);
    assert.equal(res.body.risk_level, 'CRITICAL');
    if (!lang) assert.match(res.body.risk_factors[1].description, /phishing/i);
    assert.deepEqual(res.body.risk_factors.map(f => f.score), [100, 75, 10, 10, 5]);
  }
  const bad = response();
  await publicHandler(request('GET', { action: 'risk-check', address, lang: ['cn', 'tw'] }), bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(fetchMock.mock.callCount(), 5);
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

test('localizes registry evidence separately from database fallback without asserting a source', () => {
  const { localizeEvidence } = require('../lib/public/risk-descriptions');
  const risk_factors = ['Sepolia RiskRegistry 风险标记（链上回读）', '数据库风险标签（链上回读不可用，来源待核）']
    .map(description => ({ name: 'sanctioned_list', description }));
  for (const [lang, fromChain, fromDatabase] of [
    ['en', 'on-chain', 'database'], ['cn', '链上', '数据库'], ['jp', 'オンチェーン', 'データベース'],
    ['tw', '鏈上', '資料庫'],
  ]) {
    const { risk_factors: translated } = localizeEvidence({ risk_factors }, lang);
    assert.ok(translated[0].description.includes(fromChain));
    assert.ok(translated[1].description.includes(fromDatabase));
    for (const row of translated) assert.doesNotMatch(row.description, /OFAC|sanctions|制裁/);
  }
});

test('source-specific policy fallback uses translated risk signals without claiming a listing', () => {
  const { localizeEvidence } = require('../lib/public/risk-descriptions');
  const signals = [
    { name: 'registry_risk_signal', description: 'Sepolia RiskRegistry 风险标记（链上回读）' },
    { name: 'database_risk_signal', description: '数据库风险标签（链上回读不可用，来源待核）' },
  ];
  const other = { ...signals[0], name: 'custom' };
  const wrong = { ...signals[1], name: signals[0].name };
  for (const [lang, chain, database] of [
    ['en', 'on-chain', 'database'], ['cn', '链上', '数据库'], ['tw', '鏈上', '資料庫'], ['jp', 'オンチェーン', 'データベース'],
  ]) {
    const { risk_factors: translated } = localizeEvidence({ risk_factors: [...signals, other, wrong] }, lang);
    assert.ok(translated[0].description.includes(chain));
    assert.ok(translated[1].description.includes(database));
    assert.deepEqual(translated.slice(2), [other, wrong]);
    for (const row of translated) assert.doesNotMatch(row.description, /OFAC|sanctions|制裁/);
  }
});
