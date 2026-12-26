import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { observeReleaseRisk } from './observe-release-risk.mjs';

const base = 'https://fidesorigin.com';
const address = '0x' + '1'.repeat(40);
const lookup = base + '/api/v1/public/risk-check?address=' + address + '&chainId=11155111&lang=en';
const proof = { 'X-FidesOrigin-Read-Only': 'true', 'Cache-Control': 'private, NO-STORE' };

test('production uses the isolated observer only for the automated live query', () => {
  const script = readFileSync(new URL('./verify-release-ui.mjs', import.meta.url), 'utf8');
  const live = script.slice(script.indexOf('async function verifyLiveQuery'), script.indexOf('async function verifyContact'));
  assert.ok(live.includes("serviceWorkers: 'block'"));
  assert.ok(live.includes('await observeReleaseRisk(page, base, reference,'));
  assert.ok(!live.includes('page.waitForResponse'));
  assert.ok(script.includes("if (process.env.UI_TEST_CONTACT === 'true') await verifyContact(browser)"));
});

function decision(overrides = {}) {
  const screening = {
    schema_version: 'screening.v1', address, chain: 'sepolia', operation: 'screen', asset: null,
    transaction_authorized: false, action: 'review', quality: 'valid', list_status: 'no_match',
    community_scope: 'historical_only', community_listed: true, registry_flag: false,
    reason_codes: ['scam_sniffer_historical'], risk_score: '0.0', ...overrides,
  };
  const canonical = JSON.stringify(screening, Object.keys(screening).sort());
  screening.decision_digest = createHash('sha256').update(canonical).digest('hex');
  return { address, chain: 'sepolia', screening, risk_score: 0, record_scope: 'historical_only' };
}

function browser({ url = lookup, method = 'GET', reply, repeat = false, background = [] } = {}) {
  const calls = [];
  const fulfilled = [];
  let aborts = 0;
  let intercept;
  const page = {
    url: () => base + '/verification',
    context: () => ({ route: async (pattern, handler) => {
      assert.equal(pattern, '**/*');
      intercept = handler;
    } }),
  };
  const route = {
    request: () => ({ method: () => method, resourceType: () => 'fetch', url: () => url }),
    abort: async () => { aborts++; },
    fulfill: async response => { fulfilled.push(response); },
    fallback: async () => assert.fail('ordinary risk route must not be sent'),
    continue: async () => assert.fail('ordinary risk route must not be sent'),
  };
  const allowed = [];
  const submit = async () => {
    for (const path of background) await intercept({
      ...route,
      request: () => ({ method: () => 'GET', resourceType: () => 'fetch', url: () => base + path }),
      fallback: async () => allowed.push(path),
    });
    await intercept(route);
    if (repeat) await intercept(route);
  };
  const request = async (target, options) => {
    calls.push({ target: String(target), options });
    return reply ? reply() : Response.json(decision(), { headers: proof });
  };
  return { run: () => observeReleaseRisk(page, base, address, submit, request), calls, fulfilled, allowed,
    aborted: () => aborts };
}

test('the page receives the exact verified body through a single same-origin observation', async () => {
  const body = JSON.stringify(decision(), null, 2);
  const ui = browser({ reply: () => new Response(body, { headers: proof }) });
  assert.deepEqual(await ui.run(), decision());
  assert.equal(ui.calls.length, 1);
  const { target, options } = ui.calls[0];
  const url = new URL(target);
  assert.equal(url.origin + url.pathname, base + '/api/v1/public/risk-observation');
  assert.deepEqual([...url.searchParams].sort(), [
    ['address', address], ['chainId', '11155111'], ['lang', 'en'], ['operation', 'screen'], ['read_only', 'true'],
  ]);
  assert.equal(options.redirect, 'error');
  assert.equal(options.method, 'GET');
  assert.deepEqual(options.headers, { Accept: 'application/json', 'Cache-Control': 'no-cache' });
  assert.equal(ui.fulfilled.length, 1);
  assert.equal(ui.fulfilled[0].body, body);
  assert.equal(ui.aborted(), 0);
});

const issuer = {
  status: 'no_match', action: null, risk_score: null, transaction_authorized: false,
  evidence: { chain: 'eip155:1', address, transaction_authorized: false, stale: false, labels: [] },
};

test('an issuer opt-in reaches the same read-only observation alongside the Sepolia decision', async () => {
  for (const assessment of [
    issuer,
    { ...issuer, status: 'unavailable', evidence: null },
    { ...issuer, status: 'match', action: 'review', risk_score: 75,
      evidence: { ...issuer.evidence, labels: [{ asset: 'USDC', address }] } },
  ]) {
    const payload = { ...decision(), issuer_screening: assessment };
    const ui = browser({ url: lookup + '&include_issuer=true', reply: () => Response.json(payload, { headers: proof }) });
    assert.deepEqual(await ui.run(), payload);
    assert.equal(ui.calls.length, 1);
    const url = new URL(ui.calls[0].target);
    assert.equal(url.pathname, '/api/v1/public/risk-observation');
    assert.equal(url.searchParams.get('read_only'), 'true');
    assert.deepEqual(url.searchParams.getAll('include_issuer'), ['true']);
    assert.deepEqual(JSON.parse(ui.fulfilled[0].body), payload);
  }
});

test('a missing, wrongly scoped or authorizing issuer assessment never reaches the page', async () => {
  for (const assessment of [
    undefined, { ...issuer, status: 'unknown' }, { ...issuer, transaction_authorized: true },
    { ...issuer, action: 'allow' }, { ...issuer, risk_score: 75 },
    { ...issuer, status: 'match', action: 'review', risk_score: 75 },
    { ...issuer, status: 'unavailable' },
    ...[{ chain: 'eip155:11155111' }, { address: 'wrong' }, { transaction_authorized: true },
      { stale: true }, { labels: [{ asset: 'USDC', address }] },
    ].map(change => ({ ...issuer, evidence: { ...issuer.evidence, ...change } })),
  ]) {
    const ui = browser({ url: lookup + '&include_issuer=true',
      reply: () => Response.json({ ...decision(), issuer_screening: assessment }, { headers: proof }) });
    await assert.rejects(ui.run(), /Read-only UI observation failed/);
    assert.equal(ui.calls.length, 1);
    assert.equal(ui.aborted(), 1);
    assert.equal(ui.fulfilled.length, 0);
  }
});

test('cross-origin, malformed or ambiguous lookups are blocked before any upstream request', async () => {
  for (const url of [
    lookup.replace(base, 'https://other.example'), lookup.replace('risk-check', 'risk'),
    lookup.replace(base, 'https://forged:NEVER_LOG_THIS@fidesorigin.com'),
    lookup.replace(address, '0x' + '2'.repeat(40)), lookup.replace('11155111', '1'),
    lookup + '&address=' + address, lookup + '&force_refresh=true', lookup + '&token=NEVER_LOG_THIS',
    lookup + '&include_issuer=false', lookup + '&include_issuer=true&include_issuer=true',
  ]) {
    const ui = browser({ url });
    await assert.rejects(ui.run(), /Read-only UI observation failed/);
    assert.equal(ui.calls.length, 0);
    assert.equal(ui.aborted(), 1);
  }
  const post = browser({ method: 'POST' });
  await assert.rejects(post.run(), /Read-only UI observation failed/);
  assert.equal(post.calls.length, 0);
});

test('live page metrics can finish while the read-only observation starts', async () => {
  const background = ['/api/v1/public/stats', '/api/v1/public/onchain-profiles'];
  const ui = browser({ background });
  assert.deepEqual(await ui.run(), decision());
  assert.deepEqual(ui.allowed, background);
  assert.equal(ui.calls.length, 1);
  for (const path of ['/api/v1/public/stats?address=' + address, '/api/v1/public/other']) {
    const rejected = browser({ background: [path] });
    await assert.rejects(rejected.run(), /Read-only UI observation failed/);
    assert.deepEqual(rejected.allowed, []);
    assert.equal(rejected.calls.length, 0);
  }
});

test('a repeated browser request fails without making another upstream call', async () => {
  const ui = browser({ repeat: true });
  await assert.rejects(ui.run(), /Read-only UI observation failed/);
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.aborted(), 1);
});

test('redirects, missing proof, wrong decisions and network errors stop without fallback or secret output', async () => {
  for (const reply of [
    () => Response.redirect(base + '/api/v1/public/risk-check'),
    () => Object.defineProperty(Response.json(decision(), { headers: proof }), 'url', { value: lookup }),
    () => new Response('NEVER_LOG_THIS', { status: 404 }),
    () => { throw Error('NEVER_LOG_THIS ' + address); },
    () => new Response('NEVER_LOG_THIS', { headers: proof }),
    () => Response.json({ ...decision(), address: 'wrong' }, { headers: proof }),
    () => Response.json(decision({ address: 'wrong' }), { headers: proof }),
    () => Response.json(decision({ operation: 'transfer' }), { headers: proof }),
    () => {
      const changed = decision();
      changed.screening.decision_digest = '0'.repeat(64);
      return Response.json(changed, { headers: proof });
    },
    ...[{}, { 'Cache-Control': 'no-store' }, { 'X-FidesOrigin-Read-Only': 'true' },
      { ...proof, 'X-FidesOrigin-Read-Only': 'false' }, { ...proof, 'Cache-Control': 'x-no-store' },
      { ...proof, 'Cache-Control': 'private="x,no-store,y"' },
    ].map(headers => () => Response.json(decision(), { headers })),
  ]) {
    const ui = browser({ reply });
    await assert.rejects(ui.run(), error => {
      assert.equal(error.message, 'Read-only UI observation failed');
      assert.doesNotMatch(error.stack, /NEVER_LOG_THIS|0x[0-9a-f]{40}/i);
      return true;
    });
    assert.equal(ui.calls.length, 1);
    assert.equal(ui.aborted(), 1);
    assert.equal(ui.fulfilled.length, 0);
  }
});
