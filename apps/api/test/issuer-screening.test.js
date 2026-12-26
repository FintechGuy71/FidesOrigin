'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');

process.env.AUTH_REQUIRED = 'true';
process.env.RISK_SYNC_API_KEY = 'read-key';
process.env.RULES_ADMIN_API_KEY = 'write-key';
process.env.BACKEND_API_KEY = 'backend-key';
process.env.HMAC_SECRET = 'test-issuer-hmac-using-local-fixture';
process.env.BACKEND_API_URL = 'https://backend.example.test';
process.env.REDIS_URL = 'redis://127.0.0.1:1';

const address = '0x' + 'ab'.repeat(20);
const other = '0x' + 'cd'.repeat(20);
const base = 'https://github.com/FintechGuy71/FidesOrigin/releases/download/intelligence-data-v1/';
const readOnly = 'X-FidesOrigin-Read-Only';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const generated = new Date(Date.now() - 60_000).toISOString();
const expires = new Date(Date.now() + 3600_000).toISOString();

// Independent projection from ops/intelligence/issuer.py for two assets at one address.
function release() {
  const labels = ['USDC', 'USDT'].map((asset, idx) => ({
    asset, address, tx: '0x' + (idx ? '03' : '01').repeat(32), idx, block: 95, state_block: 100,
  }));
  const issuer_labels = {
    schema: 1, chain: 'eip155:1', active: 2, addresses: 1, usdc: 1, usdt: 1, as_of_block: 100,
    root: '0x' + '53af82badb83745e0dfa14ee5759621dd2fd000eff0d067419ba5de9cc1d963a',
    expires_at: expires, anchor: {
      chain: 'eip155:11155111', contract: '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7',
      block: 77, source_block: 99, valid_until: expires,
    },
  };
  const version = '0x' + '44'.repeat(32);
  const sources = [{ name: 'ethereum', version, ok: true }];
  const coverage = { start: 80, end: 100, head: 100, latest: generated, complete: false, segments: [[80, 100]] };
  const data = {
    generated, labels, issuer_labels, sources, coverage, facts: [],
    statuses: labels.map(({ asset }) => ({ asset, address, block: 100, at: generated, hash: version, restricted: true })),
    events: labels.map(({ asset, tx, idx, block }) =>
      ({ asset, address, tx, idx, block, kind: 'restricted', at: generated, block_hash: '0x' + '55'.repeat(32) })),
  };
  const bytes = gzipSync(JSON.stringify(data));
  const sha256 = digest(bytes);
  const manifest = {
    generated, issuer_labels, sources, coverage, sha256, file: 'evidence-' + sha256 + '.json.gz',
    size: bytes.length, run_id: '123', schema: 1, transaction_authorized: false, dual_state_reads: true,
    totals: { states: 2, issuer_events: 2, facts: 0, retired: 0 },
    audit: { state_differences: 0, missing_state_reads: 0, events: 2, state_reads: 2, verified_facts: 0 },
    steps: [{ name: 'follow', ok: true }, { name: 'states', ok: true }, { name: 'receipts', ok: true }],
  };
  return { manifest, bytes };
}

function decision(options = {}) {
  const { subject = address, chain = 'ethereum', score = 0, ...fields } = options;
  const input = {
    schema_version: 'screening.v1', address: subject, chain, action: 'review', asset: null, operation: 'screen',
    quality: 'unavailable', degraded: true, list_status: 'unknown', sources: [], reason_codes: ['unsupported_chain'],
    risk_score: String(score), transaction_authorized: false, registry_flag: null, root: null,
    decision_id: '11771d3a-8acd-435e-b95a-6bca07bd58ec', ...fields,
  };
  const sorted = Object.fromEntries(Object.entries(input).sort(([a], [b]) => a < b ? -1 : 1));
  return {
    address: subject, chain, risk_score: score, risk_level: score >= 80 ? 'HIGH' : 'UNKNOWN', known_address: false,
    risk_factors: [], tags: [], screening: { ...input, decision_digest: digest(JSON.stringify(sorted)) },
  };
}

function routes() {
  for (const id of ['../api/v1/public/[action]', '../lib/public/risk-check', '../lib/public/intelligence',
    '../api/v1/risk/check', '../api/v1/risk/batch-check', '../api/v1/risk/address/[address]']) {
    delete require.cache[require.resolve(id)];
  }
  return {
    publicRoute: require('../api/v1/public/[action]'),
    check: require('../api/v1/risk/check'), lookup: require('../api/v1/risk/address/[address]'),
    batch: require('../api/v1/risk/batch-check'),
  };
}

function network(t, backend, archive = release()) {
  return t.mock.method(global, 'fetch', async url => {
    if (url.startsWith(process.env.BACKEND_API_URL)) return Response.json(backend, { headers: { [readOnly]: 'true' } });
    if (url === base + 'current.json') return Response.json(archive.manifest);
    if (url === base + archive.manifest.file) return new Response(archive.bytes);
    throw Error('unexpected request');
  });
}

let client = 0;
async function request(route, query, body = undefined, url = '') {
  const res = {
    statusCode: 200, headers: new Headers(), body: undefined,
    setHeader(name, value) { this.headers.set(name, value); },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await route({
    method: body ? 'POST' : 'GET', body, query, url, socket: { remoteAddress: '192.0.2.' + (++client) },
    headers: { 'content-type': 'application/json', 'x-api-key': body ? 'write-key' : 'read-key' },
  }, res);
  return res;
}

test('a read-only Ethereum screening counts both token restrictions once, preserving the base decision', async t => {
  const original = decision();
  const calls = network(t, original);
  const { publicRoute } = routes();
  const res = await request(publicRoute, {
    action: 'risk-observation', address, chainId: '1', operation: 'screen', read_only: 'true', lang: 'cn',
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers.get(readOnly), 'true');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const row = res.body;
  assert.equal(row.risk_score, 75);
  assert.equal(row.risk_level, 'MEDIUM');
  assert.equal(row.known_address, true);
  assert.equal(row.risk_factors.length, 1);
  assert.equal(row.screening.action, 'review');
  assert.equal(row.screening.list_status, 'unknown');
  assert.equal(row.screening.registry_flag, null);
  assert.equal(row.screening.root, null);
  assert.equal(row.screening.transaction_authorized, false);
  assert.equal(row.screening.issuer.base_decision_digest, original.screening.decision_digest);
  assert.equal(row.screening.issuer.base_decision_id, original.screening.decision_id);
  assert.equal(row.screening.issuer.base_risk_score, '0');
  assert.equal(row.screening.issuer.base_action, 'review');
  assert.equal(row.issuer_screening.status, 'match');
  assert.equal(row.issuer_screening.transaction_authorized, false);
  assert.deepEqual(row.issuer_screening.evidence.labels.map(label => label.asset), ['USDC', 'USDT']);
  assert.equal(row.issuer_screening.evidence.issuer_labels.root, row.screening.issuer.root);
  assert.equal(row.issuer_screening.evidence.labels[0].proof.length, 1);
  assert.equal(require('../lib/decision').validDecision(row.screening, row.risk_score), true);
  assert.equal(calls.mock.callCount(), 3);
});

test('Sepolia includes a separate issuer result only when the public screen explicitly requests it', async t => {
  const original = decision({ chain: 'sepolia' });
  const calls = network(t, original);
  const { publicRoute } = routes();
  const query = { action: 'risk-check', address, chainId: '11155111', operation: 'screen' };
  const standard = await request(publicRoute, query);
  assert.deepEqual(standard.body, { ...original, record_scope: 'live' });
  assert.equal(calls.mock.callCount(), 1);
  const sidecar = await request(publicRoute, { ...query, include_issuer: 'true' });
  const { issuer_screening, ...unchanged } = sidecar.body;
  assert.equal(issuer_screening?.status, 'match');
  assert.equal(issuer_screening.risk_score, 75);
  assert.deepEqual(unchanged, standard.body);
  const obs = await request(publicRoute, {
    ...query, action: 'risk-observation', read_only: 'true', include_issuer: 'true',
  });
  assert.equal(obs.headers.get(readOnly), 'true');
  assert.deepEqual(obs.body, sidecar.body);
  for (const extra of [
    { chainId: undefined }, { chainId: '1' }, { asset: 'native' }, { include_issuer: ['true'] },
    { include_issuer: 'false' }, { asset: 'native', operation: 'transfer' },
  ]) {
    const bad = await request(publicRoute, { ...query, include_issuer: 'true', ...extra });
    assert.equal(bad.statusCode, 400);
  }
  const repeated = await request(publicRoute, { ...query, include_issuer: 'true' }, undefined,
    '?include_issuer=true&include_issuer=true');
  assert.equal(repeated.statusCode, 400);
  assert.equal(calls.mock.callCount(), 5);
});

test('an authenticated token transfer uses only the exact mainnet issuer and does not soften a block', async t => {
  const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  const usdt = '0xdac17f958d2ee523a2206206994597c13d831ec7';
  const root = '0x' + '7c'.repeat(32);
  const original = decision({
    score: 84.5, action: 'block', operation: 'transfer', asset: usdc, list_status: 'match', registry_flag: true, root,
  });
  const calls = network(t, original);
  const { check, lookup } = routes();
  for (const handler of [check, lookup]) {
    const params = { address, chain: 'ethereum', operation: 'transfer', asset: '0x' + usdc.slice(2).toUpperCase() };
    const { statusCode, headers, body } = await request(handler, params);
    assert.equal(statusCode, 200);
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal(body.risk_score, 84.5);
    assert.equal(body.risk_level, 'HIGH');
    assert.equal(body.screening.action, 'block');
    assert.equal(body.screening.registry_flag, true);
    assert.equal(body.screening.root, root);
    assert.equal(body.screening.issuer.base_risk_score, '84.5');
    assert.equal(body.screening.asset, usdc);
    const { evidence } = body.issuer_screening;
    for (const key of ['labels', 'events', 'statuses']) assert.deepEqual(evidence[key].map(r => r.asset), ['USDC']);
    assert.equal(require('../lib/decision').validDecision(body.screening, body.risk_score), true);
    assert.equal((await request(handler, { ...params, asset: usdt })).statusCode, 502);
  }
  assert.equal(calls.mock.callCount(), 6);
});

test('native and unsupported token screenings never consult issuer data', async t => {
  const original = decision();
  const calls = network(t, original);
  const { publicRoute, check } = routes();
  for (const asset of ['native', other]) {
    Object.assign(original, decision({ asset }));
    for (const handler of [check, publicRoute]) {
      const { body, statusCode } = await request(handler, { action: 'risk-check', address, chainId: '1', asset });
      assert.equal(statusCode, 200);
      assert.equal(body.risk_score, 0);
      assert.equal(body.issuer_screening, undefined);
    }
  }
  assert.equal(calls.mock.callCount(), 4);
});

test('one batch reuses the public release, preserves indexes, duplicate inputs and failed items', async t => {
  const hit = decision();
  const miss = decision({ subject: other });
  const failed = {
    ...decision({ reason_codes: ['timeout'] }), error_code: 'timeout', evaluation_status: 'unavailable',
    record_scope: 'unavailable', index: 3,
  };
  const response = {
    results: [{ ...miss, index: 1 }, { ...hit, index: 2 }, { ...hit, index: 0 }, failed],
    summary: { total: 4, highRisk: 0, mediumRisk: 0, lowRisk: 0, unknownRisk: 4 },
  };
  const calls = network(t, response);
  const { batch } = routes();
  const body = { addresses: [address, 'invalid', other, address, address], chainId: 1 };
  const result = await request(batch, {}, body);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.results.map(row => row.index), [0, 2, 3, 4]);
  assert.deepEqual(result.body.results.map(row => row.risk_score), [75, 0, 75, 0]);
  assert.deepEqual(result.body.summary, { total: 4, highRisk: 0, mediumRisk: 2, lowRisk: 0, unknownRisk: 2 });
  assert.equal(result.body.results[1].issuer_screening.status, 'no_match');
  assert.equal(result.body.results[1].issuer_screening.risk_score, null);
  assert.equal(result.body.results[1].issuer_screening.action, null);
  assert.deepEqual(result.body.results[1].screening, miss.screening);
  assert.equal(result.body.results[3].issuer_screening, undefined);
  assert.equal(result.body.results[3].record_scope, 'unavailable');
  assert.equal(result.body.results[3].evaluation_status, 'unavailable');
  assert.equal(result.body.errors[0].index, 1);
  assert.equal(calls.mock.callCount(), 3);
  const backend = calls.mock.calls[0].arguments[1];
  assert.ok(backend.headers['X-Request-Signature']);
  assert.deepEqual(JSON.parse(backend.body), { addresses: [address, other, address, address], chainId: 1 });
  for (const call of calls.mock.calls.slice(1)) {
    assert.ok(!call.arguments[0].includes(address));
    assert.ok(!call.arguments[1].headers['X-API-Key']);
  }
});

test('a slow release read cannot delay the base decision beyond the issuer time budget', async t => {
  const { screenIssuers } = require('../lib/issuer-screening');
  const intelligence = require('../lib/public/intelligence');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(intelligence, 'readIssuerSnapshot', () =>
    new Promise(resolve => setTimeout(() => resolve({ lookup: () => ({ labels: [] }) }), 5001)));
  const blocked = decision({ action: 'block', score: 95 });
  const result = screenIssuers([blocked], { chain: 'ethereum', fields: {} });
  t.mock.timers.tick(5001);
  const [row] = await result;
  assert.equal(row.issuer_screening.status, 'unavailable');
  assert.deepEqual(row.screening, blocked.screening);
});

function allowed() {
  return decision({
    action: 'allow', quality: 'valid', list_status: 'no_match', degraded: false,
    reason_codes: [], covered_sources: ['ofac', 'hmt', 'openSanctions'], policy_version: 'p',
    data_version: 'v', evidence_at: generated, expires_at: expires, registry_flag: false,
    community_listed: false, block_number: 40, block_hash: '0x' + '51'.repeat(32), root: '0x' + '81'.repeat(32),
  });
}

test('an issuer restriction upgrades a scoped no-match without reclassifying the list snapshot', async t => {
  const original = allowed();
  network(t, original);
  const { body } = await request(routes().check, { address, chainId: '1' });
  assert.equal(body.screening.list_status, 'no_match');
  assert.equal(body.screening.root, original.screening.root);
  assert.equal(body.screening.action, 'review');
  assert.deepEqual(body.screening.reason_codes, ['issuer_restricted']);
  assert.equal(body.screening.transaction_authorized, false);
});

test('a pending anchor, expired release or damaged package never yields clearance or zero-risk evidence', async t => {
  const archive = release();
  const original = allowed();
  network(t, original, archive);
  for (const state of ['pending', 'expired', 'corrupt']) {
    Object.assign(archive, release());
    if (state === 'pending') archive.manifest.issuer_labels.anchor = null;
    if (state === 'expired') archive.manifest.issuer_labels.expires_at = generated;
    if (state === 'corrupt') archive.bytes[0] = 0;
    const { statusCode, body } = await request(routes().check, { address, chainId: '1' });
    assert.equal(statusCode, 200);
    assert.deepEqual(body.issuer_screening, {
      status: 'unavailable', risk_score: null, action: null, transaction_authorized: false, evidence: null,
    });
    assert.equal(body.screening.action, 'review');
    assert.equal(body.screening.degraded, true);
    assert.ok(body.screening.reason_codes.includes('issuer_evidence_unavailable'));
    assert.equal(require('../lib/decision').validDecision(body.screening, body.risk_score), true);
  }
});
