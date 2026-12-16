'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkPublic, verifyDailyRuntime, ZERO, SANCTIONED, SCAM } = require('../scripts/verify-daily-runtime');
const { preflight } = require('../scripts/check-live-readiness');
const { digest } = require('../src/dailyRelease');

const member = '0x' + '1'.repeat(40);
const risky = '0x' + '2'.repeat(40);
const stamp = seconds => new Date(Date.now() + seconds * 1000).toISOString();
function context({ expired = false, unhealthy = false, promoted = false, pending = false } = {}) {
  const detail = { score: 100, sources: ['ofac', 'hmt'], review: false };
  const manifest = {
    chain: 'sepolia', chain_id: 11155111, root: '0x' + 'a'.repeat(64),
    members: { [member]: detail, ...(promoted ? { [SCAM]: detail } : {}) },
    risk_only: [risky], community: { healthy: !unhealthy }, complete: true,
    sources: { ofac: {}, hmt: {}, openSanctions: {} }, review_candidates: [], pending_removals: [],
    evidence_at: stamp(-3600), expires_at: stamp(expired ? -5 : 3600),
  };
  return {
    release: { version: digest(manifest), manifest },
    snapshot: { block_number: 5678, block_hash: '0x' + 'f'.repeat(64) },
    pending,
  };
}

function responses(t, ctx, mutate = () => {}) {
  const seen = new Set();
  t.mock.method(global, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/stats')) return Response.json({
      generated_at: stamp(-10), risk_addresses_total: 3, risk_addresses_high: 1,
    });
    assert.equal(searchParams.get('operation'), 'screen');
    assert.equal(searchParams.get('chainId'), '11155111');
    const address = searchParams.get('address');
    seen.add(address);
    const { release, snapshot, pending } = ctx;
    const m = release?.manifest;
    const hit = m?.members[address];
    const stale = m && Date.parse(m.expires_at) <= Date.now();
    const listed = m?.community.healthy && !stale ? m.risk_only.includes(address) : null;
    const flags = !m ? ['no_confirmed_version'] : stale ? ['evidence_outside_window'] :
      pending ? ['release_in_progress'] : !m.community.healthy ? ['community_unavailable'] :
        listed ? ['risk_signals'] : [];
    const score = hit ? 100 : listed ? 75 : 0;
    const result = { address, chain: 'sepolia', risk_score: score, screening: {
      schema_version: 'screening.v1', chain: 'sepolia', address, operation: 'screen', asset: null,
      transaction_authorized: false, risk_score: String(score) + '.0',
      action: hit ? 'block' : flags.length ? 'review' : 'allow', reason_codes: flags,
      list_status: !m || stale || pending ? 'unknown' : hit ? 'match' : 'no_match',
      quality: !m || pending ? 'unavailable' : stale ? 'stale' : 'valid',
      registry_flag: Boolean(hit), community_listed: listed,
      sources: [...(hit?.sources ?? [])].sort(), covered_sources: Object.keys(m?.sources ?? {}).sort(),
      degraded: Boolean(!m || pending || stale || !m.community.healthy),
      data_version: release?.version ?? null, policy_version: '3'.repeat(64),
      evidence_at: m?.evidence_at ?? null, expires_at: m?.expires_at ?? null,
      root: m?.root ?? null, block_number: snapshot?.block_number ?? null, block_hash: snapshot?.block_hash ?? null,
    } };
    mutate(result);
    if (result.screening && !result.screening.decision_digest) result.screening.decision_digest = digest(result.screening);
    return Response.json(result);
  });
  return seen;
}

test('scoped checks follow actual current identities after a previous sample leaves or changes lists', async t => {
  for (const promoted of [false, true]) {
    const ctx = context({ promoted });
    const seen = responses(t, ctx);
    assert.equal((await checkPublic(ctx)).pass, true);
    const report = await verifyDailyRuntime({ dryRun: false }, { ...ctx, chain: async () => ({ pass: true }) });
    assert.equal(report.pass, true);
    assert.equal(report.checks[1].details.version, ctx.release.version);
    assert.ok(seen.has(risky) && seen.has(member) && seen.has(ZERO));
    assert.ok(seen.has(SCAM) && seen.has(SANCTIONED));
    t.mock.restoreAll();
  }
});

test('valid-looking old scores and a recomputed digest cannot hide a different version, identity, or unsafe decision', async t => {
  const ctx = context();
  let mutate;
  responses(t, ctx, row => mutate(row, row.screening));
  for (mutate of [
    row => { delete row.screening; }, row => { row.chain = 'ethereum'; }, row => { row.address = member; },
    (_, s) => { s.schema_version = 'other'; }, (_, s) => { s.decision_digest = '0'.repeat(64); },
    (_, s) => { s.data_version = '9'.repeat(64); }, (_, s) => { s.root = '0x' + '1'.repeat(64); },
    (_, s) => { s.block_hash = '0x' + 'b'.repeat(64); }, (_, s) => { s.block_number++; },
    (_, s) => { s.address = ZERO; }, (_, s) => { s.chain = 'mainnet'; }, (_, s) => { s.asset = 'native'; },
    (_, s) => { s.operation = 'transfer'; }, (_, s) => { s.transaction_authorized = true; },
    (_, s) => { s.risk_score = 75; }, (_, s) => { s.risk_score = '42'; },
    (_, s) => { s.covered_sources = ['ofac']; }, (_, s) => { s.evidence_at = stamp(-5); },
    (_, s) => { s.expires_at = stamp(60); }, (_, s) => { s.policy_version = null; },
    (_, s) => { s.policy_version = 42; },
    (_, s) => { if (s.address === risky) { s.degraded = true; s.reason_codes = ['invented']; } },
    (_, s) => { if (s.address === member) s.action = 'review'; },
    (_, s) => { if (s.address === risky) s.action = 'allow'; },
    (_, s) => { if (s.address === risky) s.reason_codes = []; },
    (_, s) => { if (s.address === ZERO) s.reason_codes = ['community_unavailable']; },
    (_, s) => { if (s.address === member) s.sources = ['ofac']; },
    (_, s) => { if (s.address === risky) s.community_listed = false; },
  ]) {
    const report = await verifyDailyRuntime({ dryRun: false }, { ...ctx, chain: async () => ({ pass: true }) });
    assert.equal(report.pass, false, mutate.toString());
    assert.equal(report.checks[1].pass, false);
  }
});

test('bootstrap preflight checks the scoped protocol without assuming a list or historical score', async t => {
  const seen = responses(t, {});
  await preflight(checkPublic, async () => ({ previous: null, prepared: [] }));
  assert.deepEqual([...seen], [ZERO]);
  t.mock.restoreAll();
  responses(t, {}, row => { delete row.screening; });
  await assert.rejects(preflight(checkPublic, async () => ({ previous: null, prepared: [] })), /public/);
});

function backendFor(ctx) {
  return async () => ({
    previous: ctx.release ? { ...ctx.release, ...ctx.snapshot } : null,
    prepared: ctx.pending ? [{}] : [],
  });
}

test('bootstrap and refresh cannot mask policy issues even with a valid digest and a safe action', async t => {
  for (const ctx of [{}, context(), context({ expired: true }), context({ pending: true })]) {
    let issue;
    responses(t, ctx, ({ screening }) => {
      // Keep a block on an official match, or degrade the bootstrap sample to review.
      if (screening.address !== (ctx.release ? member : ZERO)) return;
      screening.degraded = true;
      screening.reason_codes.push(issue);
    });
    for (issue of [
      'unexecutable_rule', 'missing_required_rules', 'rules_truncated', 'invalid_rule_weight',
      'policy_unavailable', 'policy_read_failed', 'policy_changed', 'evaluation_failed', 'registry_disabled',
    ]) {
      await assert.rejects(preflight(checkPublic, backendFor(ctx)), /public/, issue);
    }
    t.mock.restoreAll();
  }
});

test('every preflight needs a real policy version, even before the first data release', async t => {
  for (const ctx of [{}, context({ expired: true }), context({ pending: true })]) {
    let version;
    responses(t, ctx, ({ screening }) => { screening.policy_version = version; });
    for (version of [null, undefined, '', '   ', 42, 'draft', 'g'.repeat(64), ['3'.repeat(64)]]) {
      await assert.rejects(preflight(checkPublic, backendFor(ctx)), /public/, String(version));
    }
    t.mock.restoreAll();
  }
});

test('preflight refuses policy read errors and policy drift across valid samples', async t => {
  t.mock.method(global, 'fetch', async () => Response.json({}, { status: 503 }));
  await assert.rejects(preflight(checkPublic, backendFor({})), /HTTP 503/);
  t.mock.restoreAll();
  const ctx = context({ pending: true });
  responses(t, ctx, ({ screening }) => {
    if (screening.address === member) screening.policy_version = '4'.repeat(64);
  });
  await assert.rejects(preflight(checkPublic, backendFor(ctx)), /public/);
});

test('preflight accepts known data fallbacks alongside an executable policy', async t => {
  responses(t, {}, ({ screening }) => {
    screening.registry_flag = null;
    screening.reason_codes.push('rpc_unavailable', 'address_history_unavailable');
  });
  await preflight(checkPublic, backendFor({}));
  t.mock.restoreAll();
  const ctx = context({ expired: true, pending: true });
  responses(t, ctx, ({ screening }) => {
    screening.quality = 'stale';
    screening.reason_codes.push('release_in_progress', 'community_unavailable');
  });
  await preflight(checkPublic, backendFor(ctx));
  assert.equal((await checkPublic(ctx)).pass, false);
});

test('an expired or interrupted release can be refreshed only when preflight reports that exact safe degradation', async t => {
  for (const options of [{ expired: true }, { pending: true }]) {
    const ctx = context(options);
    const backend = backendFor(ctx);
    responses(t, ctx);
    await preflight(checkPublic, backend);
    assert.equal((await checkPublic(ctx)).pass, false);
    t.mock.restoreAll();
    responses(t, ctx, row => { row.screening.action = 'allow'; });
    await assert.rejects(preflight(checkPublic, backend), /public/);
    t.mock.restoreAll();
  }
});

test('community degradation requires an explicit reason and cannot authorize a clean sample', async t => {
  const ctx = context({ unhealthy: true });
  responses(t, ctx);
  assert.equal((await checkPublic(ctx)).pass, true);
  t.mock.restoreAll();
  responses(t, ctx, row => { row.screening.reason_codes = ['risk_signals']; });
  assert.equal((await checkPublic(ctx)).pass, false);
});

test('a legacy local diagnostic cannot serve as publication proof in Actions', async t => {
  t.mock.property(process, 'env', { GITHUB_ACTIONS: 'true' });
  t.mock.method(global, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/stats')) return Response.json({ risk_addresses_total: 139, risk_addresses_high: 139 });
    const address = searchParams.get('address');
    return Response.json({ risk_score: address === SANCTIONED ? 100 : address === SCAM ? 75 : 0 });
  });
  const opts = { legacyLocal: true, chain: async () => ({ pass: true }) };
  assert.equal((await verifyDailyRuntime({ dryRun: false }, opts)).pass, false);
  process.env.GITHUB_ACTIONS = 'false';
  assert.equal((await verifyDailyRuntime({ dryRun: false }, opts)).pass, true);
  assert.equal((await verifyDailyRuntime({ dryRun: false }, { ...opts, ...context() })).pass, false);
});
