const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { verify } = require('./verify-screening-release.cjs');

function mock({ mixedClock, legacy, stale, tampered, noVersion, mismatched, authorized, removed, wrongTransfer, conflictingAdvice, reviewOnly, down } = {}) {
  const now = Date.now();
  return async raw => {
    if (down) throw Error('literal request URL ' + raw);
    const url = new URL(raw);
    if (url.pathname === '/ready') return Response.json({ status: 'ready' });
    if (url.pathname === '/health') return Response.json({ status: 'healthy' });
    const q = url.searchParams;
    if (q.get('operation') === 'transfer' && !q.has('asset')) {
      return Response.json({ code: 'MISSING_CONTEXT' }, { status: 400 });
    }
    const s = {
      action: 'review', address: q.get('address'), asset: q.get('asset'), chain: 'sepolia',
      block_hash: '0x' + '1'.repeat(64), block_number: 12345,
      community_listed: false, registry_flag: false, covered_sources: ['ofac', 'hmt', 'openSanctions'],
      data_version: noVersion ? null : (mismatched && url.hostname.startsWith('fidesorigin-api') ? 'v2' : 'v1'),
      degraded: Boolean(noVersion),
      evidence_at: new Date(now - (mixedClock && url.hostname.startsWith('fidesorigin-api') ? 3000 : 2000)).toISOString(),
      expires_at: new Date(now + (stale ? -1000 : 60000)).toISOString(),
      list_status: (noVersion || reviewOnly) ? 'unknown' : 'no_match', operation: q.get('operation'),
      policy_version: 'p1', quality: noVersion ? 'unavailable' : 'valid',
      reason_codes: noVersion ? ['no_confirmed_version'] : ['risk_signals'],
      risk_score: '75', root: '0x' + '2'.repeat(64), schema_version: 'screening.v1', transaction_authorized: Boolean(authorized),
    };
    if (removed || wrongTransfer) {
      s.community_listed = false;
      s.registry_flag = false;
      s.sources = [];
      s.risk_score = '0.0';
      if (s.operation === 'screen' || wrongTransfer) {
        s.action = 'allow';
        s.reason_codes = [];
      }
    }
    if (conflictingAdvice && s.operation === 'screen' && url.host.startsWith('fidesorigin-api')) s.action = 'block';
    const decision_digest = createHash('sha256').update(JSON.stringify(s, Object.keys(s).sort())).digest('hex');
    return Response.json({
      address: s.address, chain: s.chain, risk_score: tampered ? 1 : Number(s.risk_score),
      screening: legacy ? undefined : { ...s, decision_digest },
    });
  };
}

test('code deployment and usable release are reported separately', async () => {
  const observed = await verify(mock());
  assert.equal(observed.releaseReady, true);
  for (const flag of ['noVersion', 'stale', 'mismatched', 'reviewOnly', 'conflictingAdvice', 'mixedClock']) {
    const partial = await verify(mock({[flag]: true}));
    assert.equal(partial.protocolReady, true);
    assert.equal(partial.releaseReady, false);
  }
});

test('old routes, changed scores and unauthorized transfer responses fail deployment verification', async () => {
  for (const flag of ['legacy', 'tampered', 'authorized']) {
    await assert.rejects(verify(mock({[flag]: true})));
  }
});

test('a legitimately delisted fixture stays usable while transfers remain restricted', async () => {
  assert.equal((await verify(mock({ removed: true }))).releaseReady, true);
  await assert.rejects(verify(mock({ wrongTransfer: true })));
});

const { sample, summarize, releaseWindow } = require('./screening-observations.cjs');

test('a still-valid prior snapshot cannot conceal an overdue refresh', () => {
  const observed = Date.parse('2026-12-16T07:50:00Z');
  const expires = Date.parse('2026-12-17T09:50:00Z');
  const status = t => releaseWindow(observed, expires, Date.parse('2026-12-17T' + t + 'Z'));
  assert.equal(status('07:16:59').state, 'current');
  assert.equal(status('07:17:00').state, 'awaiting');
  assert.equal(status('07:47:00').state, 'late');
  assert.equal(status('08:17:00').secondsRemaining, 5580);
  assert.equal(status('09:50:00').state, 'expired');
  assert.equal(releaseWindow(NaN, expires, expires).state, 'unknown');
  assert.equal(releaseWindow(expires, expires, observed).state, 'unknown');
});

test('public observations flag expiry and report missing historical coverage separately', async () => {
  const s = await sample(mock());
  assert.ok(s.window.secondsRemaining > 0 && s.window.secondsRemaining < 120);
  const legacy = { ...s, id: 'from-earlier-revision' };
  delete legacy.window;
  assert.equal(summarize([s,legacy]).expiryWarnings, 1);
  assert.equal(summarize([s,legacy]).windowUnknown, 1);
});

test('observations keep failures in the denominator without retaining bodies, addresses or errors', async () => {
  const data = [];
  for (const flag of ['healthy', 'noVersion', 'mismatched', 'tampered', 'down']) {
    const item = await sample(mock({ [flag]: true }));
    assert.doesNotMatch(JSON.stringify(item), /0x101c|literal request URL|decision_digest|risk_score|api\/v1/i);
    data.push(item);
  }
  const totals = summarize(data);
  assert.deepEqual([totals.probes, totals.protocolReady, totals.releaseReady, totals.unavailable], [5, 3, 1, 2]);
  assert.equal(totals.groups.length, 4);
  assert.ok(totals.groups.every(g => g.samples === 1 && g.p95ms >= 0));
  assert.ok(data[0].readings.every(r => r.ageSeconds >= 2 && r.cache === 'unknown'));
  assert.throws(() => summarize([]));
  assert.throws(() => summarize([...data, data[0]]));
  assert.throws(() => summarize([{ ...data[0], readings: [] }]));
});

test('percentiles use nearest rank within each path, operation and cache class', async () => {
  const data = [];
  for (let i = 1; i <= 20; i++) {
    const item = await sample(mock());
    for (const r of item.readings) r.ms = i;
    data.push(item);
  }
  data[19].readings[0].cache = 'HIT';
  const groups = summarize(data).groups;
  assert.equal(groups.length, 5);
  assert.ok(groups.some(g => g.samples === 20 && g.p95ms === 19 && g.p99ms === 20));
  assert.ok(groups.some(g => g.samples === 1 && g.cache === 'HIT' && g.p95ms === 20));
});

test('a main deployment waits for the matching production API before performing public checks', async () => {
  const { waitForGateway } = require('./wait-production-gateway.cjs');
  const sha = 'a'.repeat(40);
  const gateway = { context: 'Vercel – fidesorigin-api', state: 'success',
    target_url: 'https://vercel.com/fintechguy71s-projects/fidesorigin-api/deploy123' };
  const page = statuses => Response.json({sha, statuses});
  const replies = [
    page([{ ...gateway, context: 'Vercel – repo' }]), new Response('', {status: 503}),
    page([{ ...gateway, state: 'pending' }]), page([gateway]),
  ];
  const opts = {
    sha, token: 'synthetic', attempts: 4, pause: async () => {},
    request: async (url, init) => {
      assert.equal(url, 'https://api.github.com/repos/FintechGuy71/FidesOrigin/commits/' + sha + '/status');
      assert.equal(init.redirect, 'error');
      return replies.shift();
    },
  };
  await waitForGateway(opts);
  assert.equal(replies.length, 0);
  for (const reply of [
    page([]), page([{...gateway, state: 'failure'}]), page([{ ...gateway, target_url: 'https://wrong.invalid/' }]),
    Response.json({sha: 'b'.repeat(40), statuses: [gateway]}), new Response('', {status: 401}),
  ]) {
    await assert.rejects(waitForGateway({...opts, attempts: 1, request: async () => reply}));
  }
  await assert.rejects(waitForGateway({...opts, sha: 'main'}));
});
