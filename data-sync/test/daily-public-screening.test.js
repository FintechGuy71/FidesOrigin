'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkPublic, verifyDailyRuntime, ZERO, SANCTIONED, SCAM } = require('../scripts/verify-daily-runtime');
const { preflight } = require('../scripts/check-live-readiness');
const { digest } = require('../src/dailyRelease');

const member = '0x' + '1'.repeat(40);
const risky = '0x' + '2'.repeat(40);
const stamp = seconds => new Date(Date.now() + seconds * 1000).toISOString();
const readOnlyHeaders = { 'X-FidesOrigin-Read-Only': 'true', 'Cache-Control': 'no-store' };

function assertObservation({ pathname, searchParams }, options) {
  assert.ok(pathname.endsWith('/public/risk-observation'));
  assert.deepEqual(searchParams.getAll('read_only'), ['true']);
  assert.equal(searchParams.has('force_refresh'), false);
  assert.equal(searchParams.get('operation'), 'screen');
  assert.equal(options.redirect, 'error');
}
function context({ expired = false, unhealthy = false, promoted = false, pending = false } = {}) {
  const detail = { score: 100, sources: ['ofac', 'hmt'], review: false };
  const manifest = {
    chain: 'sepolia', chain_id: 11155111, root: '0x' + 'a'.repeat(64),
    members: { [member]: detail, ...(promoted ? { [SCAM]: detail } : {}) },
    risk_only: [risky], community: { healthy: !unhealthy, scope: 'historical_only', observed_at: stamp(-3700),
      archive: { address_count: 1, sha256: '4'.repeat(64), updated_at: '2024-02-28T16:32:49Z' } }, complete: true,
    sources: { ofac: { count: promoted ? 2 : 1 }, hmt: { count: promoted ? 2 : 1 }, openSanctions: { count: 0 } },
    review_candidates: [], pending_removals: [],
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
  t.mock.method(global, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/stats')) {
      const m = ctx.release.manifest;
      const total = Object.keys(m.members).length + m.review_candidates.length;
      return Response.json({
        methodology: 'sepolia-attributed-v2', generated_at: stamp(-10), risk_addresses_total: total,
        data_version: ctx.release.version, block_number: ctx.snapshot.block_number, root: m.root,
        official_list_addresses: Object.keys(m.members).length, review_required_addresses: m.review_candidates.length,
        sanctions_addresses: total, risk_addresses_high: Object.values(m.members).filter(r => r.score >= 80).length,
        phishing_addresses: 0, overlap_addresses: 0, sources: {
          ofac: m.sources.ofac.count, uksl: m.sources.hmt.count,
          opensanctions: m.sources.openSanctions.count, scam_sniffer: 0,
        },
        evidence_at: m.evidence_at, expires_at: m.expires_at,
        archive: { source: 'scam_sniffer', status: 'historical', ...m.community.archive,
          checked_at: m.community.healthy ? m.community.observed_at : null },
        ...ctx.stats,
      });
    }
    assertObservation({ pathname, searchParams }, options);
    if (ctx.beforeObservation) await ctx.beforeObservation();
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
        [];
    if (listed) flags.push('scam_sniffer_historical');
    const score = hit ? 100 : 0;
    const result = { address, chain: 'sepolia', risk_score: score, screening: {
      schema_version: 'screening.v1', chain: 'sepolia', address, operation: 'screen', asset: null,
      transaction_authorized: false, risk_score: String(score) + '.0',
      action: hit ? 'block' : flags.length ? 'review' : 'allow', reason_codes: flags,
      list_status: !m || stale || pending ? 'unknown' : hit ? 'match' : 'no_match',
      quality: !m || pending ? 'unavailable' : stale ? 'stale' : 'valid',
      registry_flag: Boolean(hit), community_listed: listed, community_scope: 'historical_only',
      sources: [...(hit?.sources ?? [])].sort(), covered_sources: Object.keys(m?.sources ?? {}).sort(),
      degraded: Boolean(!m || pending || stale || !m.community.healthy),
      data_version: release?.version ?? null, policy_version: '3'.repeat(64),
      evidence_at: m?.evidence_at ?? null, expires_at: m?.expires_at ?? null,
      root: m?.root ?? null, block_number: snapshot?.block_number ?? null, block_hash: snapshot?.block_hash ?? null,
    } };
    mutate(result);
    if (result.screening && !result.screening.decision_digest) result.screening.decision_digest = digest(result.screening);
    return Response.json(result, { headers: ctx.observationHeaders ?? readOnlyHeaders });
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
    (_, s) => { if (s.address === risky) s.community_scope = 'daily'; },
    (r, s) => { if (s.address === risky) { r.risk_score = 75; s.risk_score = '75'; } },
    (_, s) => { if (s.address === risky) s.reason_codes = ['risk_signals']; },
  ]) {
    const report = await verifyDailyRuntime({ dryRun: false }, { ...ctx, chain: async () => ({ pass: true }) });
    assert.equal(report.pass, false, mutate.toString());
    assert.equal(report.checks[1].pass, false);
  }
});

test('daily probes fail closed when the server cannot confirm a non-persisting response', async t => {
  const ctx = {};
  const seen = responses(t, ctx);
  const rejected = [{}, { ...readOnlyHeaders, 'X-FidesOrigin-Read-Only': 'false' },
    ...['public, max-age=60', 'private="x,no-store,y", max-age=60',
      'private="x,\\"a,no-store,y"', 'private="x,no-store,', 'no-store=1']
      .map(value => ({ ...readOnlyHeaders, 'Cache-Control': value }))];
  for (ctx.observationHeaders of rejected) {
    await assert.rejects(checkPublic(ctx), /read-only/i);
  }
  assert.deepEqual([...seen], [ZERO]);
  assert.equal(global.fetch.mock.callCount(), rejected.length);
  Object.assign(ctx, context());
  ctx.observationHeaders = { ...readOnlyHeaders, 'Cache-Control': 'private="x,y", NO-STORE, max-age=0' };
  assert.equal((await checkPublic(ctx)).pass, true);
});

test('post-publication probes bound the simultaneous load on the conflict store', async t => {
  const ctx = context();
  let inFlight = 0;
  let peak = 0;
  ctx.beforeObservation = async () => {
    peak = Math.max(peak, ++inFlight);
    await new Promise(resolve => setImmediate(resolve));
    inFlight--;
  };
  const seen = responses(t, ctx);
  assert.equal((await checkPublic(ctx)).pass, true);
  assert.equal(seen.size, 5);
  assert.ok(peak > 0 && peak <= 2, `concurrent observations: ${peak}`);
});

test('post-publication stats cannot be accepted from another release or with a misleading split', async t => {
  const ctx = context();
  responses(t, ctx);
  for (ctx.stats of [{ data_version: '9'.repeat(64) }, { block_number: 5679 }, { root: '0x' + 'b'.repeat(64) },
    { official_list_addresses: 0, review_required_addresses: 1 }, { review_required_addresses: null },
    { data_version: undefined }, { official_list_addresses: undefined }, { block_number: undefined }]) {
    assert.equal((await checkPublic(ctx)).pass, false, JSON.stringify(ctx.stats));
  }
});

test('daily verification requires each attributed source, even with identical union counts', async t => {
  const ctx = context();
  responses(t, ctx);
  const sources = { ofac: 1, uksl: 1, opensanctions: 0, scam_sniffer: 0 };
  for (const source of ['ofac', 'uksl', 'opensanctions']) {
    for (const value of [undefined, null, 2, String(sources[source])]) {
      ctx.stats = { sources: { ...sources, [source]: value } };
      assert.equal((await checkPublic(ctx)).pass, false, source + ' ' + value);
    }
  }
});

test('post-publication stats cannot mix archive membership into the current total', async t => {
  const ctx = context();
  responses(t, ctx);
  for (ctx.stats of [{ phishing_addresses: 1 }, { risk_addresses_total: 2 },
    { archive: { status: 'live' } }, { sources: { scam_sniffer: 1 } }]) {
    assert.equal((await checkPublic(ctx)).pass, false);
  }
});

test('daily totals count an existing reviewed member and a new candidate separately from official hits', async t => {
  const ctx = context();
  const { manifest } = ctx.release;
  manifest.members['0x' + '3'.repeat(40)] = { score: 90, sources: ['openSanctions'], review: true };
  manifest.members['0x' + '4'.repeat(40)] = { score: 90, sources: ['hmt'], review: true };
  manifest.review_candidates.push('0x' + '5'.repeat(40));
  manifest.sources.hmt.count = 2;
  manifest.sources.openSanctions.count = 2;
  ctx.release.version = digest(manifest);
  ctx.stats = { official_list_addresses: 1, review_required_addresses: 3 };
  responses(t, ctx);
  assert.equal((await checkPublic(ctx)).pass, true);
  ctx.stats = { official_list_addresses: 2, review_required_addresses: 2 };
  assert.equal((await checkPublic(ctx)).pass, false);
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

function registrySignal(row, score = 100) {
  row.risk_score = score;
  row.risk_factors = [{ name: 'registry_risk_signal', score, weight: score / 100 }];
  Object.assign(row.screening, {
    registry_flag: true, known_address: true, triggered_rule_ids: [],
    action: 'block', risk_score: String(score),
  });
  row.screening.reason_codes.push('registry_risk_signal');
}

test('a confirmed UK-only hit remains blocked by the registry without claiming the OFAC rule', async t => {
  const ctx = context();
  ctx.release.manifest.members[member] = { score: 70, sources: ['hmt'], review: false };
  ctx.release.manifest.sources.ofac.count = 0;
  ctx.release.version = digest(ctx.release.manifest);
  let score = 70;
  responses(t, ctx, row => {
    if (row.address === member) registrySignal(row, score);
  });
  await preflight(checkPublic, backendFor(ctx));
  assert.equal((await checkPublic(ctx)).pass, true);
  score = 69;
  assert.equal((await checkPublic(ctx)).pass, false);
});

test('an unconfirmed registry hit blocks even at a lower weight and can coexist with a real rule', async t => {
  for (const ctx of [{}, context({ expired: true }), context({ pending: true })]) {
    responses(t, ctx, row => {
      if (row.address !== (ctx.release ? member : ZERO)) return;
      registrySignal(row, 30);
      row.risk_factors.push({ name: 'reported_address', weight: 1, score: 10 });
      row.screening.triggered_rule_ids.push(7);
      row.risk_score = 40;
      row.screening.risk_score = '40.0';
    });
    await preflight(checkPublic, backendFor(ctx));
    assert.equal((await checkPublic(ctx)).pass, false);
    t.mock.restoreAll();
  }
});

test('an independent registry signal cannot fabricate OFAC attribution, coverage or rule execution', async t => {
  const ctx = context();
  responses(t, ctx, row => { if (row.address === member) registrySignal(row); });
  await assert.rejects(preflight(checkPublic, backendFor(ctx)), /public/);
  assert.equal((await checkPublic(ctx)).pass, false);
  t.mock.restoreAll();

  let change;
  responses(t, {}, row => {
    registrySignal(row);
    change(row.screening, row);
  });
  for (change of [
    s => { s.registry_flag = false; }, s => { s.action = 'review'; }, s => { s.action = 'allow'; },
    s => { s.sources = ['ofac']; }, s => { s.covered_sources = ['ofac']; },
    s => { s.block_hash = ctx.snapshot.block_hash; }, s => { s.triggered_rule_ids = [7]; },
    s => { s.reason_codes.pop(); }, s => { s.reason_codes.push('unexecutable_rule'); },
    s => { s.reason_codes.push('ofac_coverage_unavailable'); },
    (_, row) => { row.risk_factors = []; }, (_, row) => { row.risk_factors[0].weight = 0; },
    (_, row) => { row.risk_factors[0].weight = 0.1; },
    (_, row) => { row.risk_factors[0].score = 30; },
    (_, row) => { row.risk_factors[0].name = 'sanctioned_list'; },
  ]) await assert.rejects(preflight(checkPublic, backendFor({})), /public/, change.toString());
});

function databaseSignal(row, scoped = true) {
  row.tags = ['sanctioned'];
  row.risk_score = 90;
  row.risk_factors = [{ name: scoped ? 'database_risk_signal' : 'sanctioned_list', weight: 0.9, score: 90 }];
  Object.assign(row.screening, {
    registry_flag: null, known_address: true, triggered_rule_ids: scoped ? [] : [9],
    list_status: 'unknown', quality: 'unavailable', degraded: true, action: 'block', risk_score: '90.0',
  });
  row.screening.reason_codes.push('rpc_unavailable', 'database_tag_fallback', 'high_risk_score');
}

test('a real database tag is only a fallback during a failed registry read, never publication proof', async t => {
  for (const ctx of [{}, context()]) {
    for (const scoped of [true, false]) {
      responses(t, ctx, row => {
        if (row.address === (ctx.release ? member : ZERO)) databaseSignal(row, scoped);
      });
      await preflight(checkPublic, backendFor(ctx));
      assert.equal((await checkPublic(ctx)).pass, false);
      t.mock.restoreAll();
    }
  }
});

test('a database signal requires the exact tag, failed read, matching score and no invented rule', async t => {
  let change;
  responses(t, {}, row => {
    databaseSignal(row);
    change(row.screening, row);
  });
  for (change of [
    (_, row) => { row.tags = ['not-sanctioned']; }, (_, row) => { row.risk_factors = []; },
    s => { s.known_address = false; },
    s => { s.registry_flag = false; }, s => { s.action = 'allow'; }, s => { s.action = 'review'; },
    s => { s.reason_codes = s.reason_codes.filter(r => r !== 'database_tag_fallback'); },
    s => { s.reason_codes = s.reason_codes.filter(r => r !== 'rpc_unavailable'); },
    s => { s.reason_codes = s.reason_codes.filter(r => r !== 'high_risk_score'); },
    s => { s.triggered_rule_ids = [9]; }, s => { s.reason_codes.push('registry_risk_signal'); },
  ]) await assert.rejects(preflight(checkPublic, backendFor({})), /public/, change.toString());
});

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
      'ofac_coverage_unavailable', 'database_tag_fallback',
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
  t.mock.method(global, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/stats')) return Response.json({ risk_addresses_total: 139, risk_addresses_high: 139 });
    assertObservation({ pathname, searchParams }, options);
    const address = searchParams.get('address');
    return Response.json({ risk_score: address === SANCTIONED ? 100 : 0,
      screening: { community_scope: 'historical_only', community_listed: address === SCAM, action: 'review',
        reason_codes: ['scam_sniffer_historical'] } }, { headers: readOnlyHeaders });
  });
  const opts = { legacyLocal: true, chain: async () => ({ pass: true }) };
  assert.equal((await verifyDailyRuntime({ dryRun: false }, opts)).pass, false);
  process.env.GITHUB_ACTIONS = 'false';
  assert.equal((await verifyDailyRuntime({ dryRun: false }, opts)).pass, true);
  assert.equal((await verifyDailyRuntime({ dryRun: false }, { ...opts, ...context() })).pass, false);
});
