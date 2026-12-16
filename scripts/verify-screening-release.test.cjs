const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { verify } = require('./verify-screening-release.cjs');

function mock({ legacy, stale, tampered, noVersion, mismatched, authorized, removed, wrongTransfer } = {}) {
  return async raw => {
    const url = new URL(raw);
    if (url.pathname === '/ready') return Response.json({ status: 'ready' });
    if (url.pathname === '/health') return Response.json({ status: 'healthy' });
    const q = url.searchParams;
    if (q.get('operation') === 'transfer' && !q.has('asset')) {
      return Response.json({ code: 'MISSING_CONTEXT' }, { status: 400 });
    }
    const now = Date.now();
    const s = {
      action: 'review', address: q.get('address'), asset: q.get('asset'), chain: 'sepolia',
      block_hash: '0x' + '1'.repeat(64), block_number: 12345,
      covered_sources: ['ofac', 'hmt', 'openSanctions'],
      data_version: noVersion ? null : (mismatched && url.hostname.startsWith('fidesorigin-api') ? 'v2' : 'v1'),
      degraded: Boolean(noVersion),
      evidence_at: new Date(now - 2000).toISOString(),
      expires_at: new Date(now + (stale ? -1000 : 60000)).toISOString(),
      list_status: noVersion ? 'unknown' : 'no_match', operation: q.get('operation'),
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
  for (const flag of ['noVersion', 'stale', 'mismatched']) {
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
