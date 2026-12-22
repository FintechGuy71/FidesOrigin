const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { verify } = require('./verify-screening-release.cjs');

function mock({ mixedClock, legacy, stale, tampered, noVersion, mismatched, authorized, removed, wrongTransfer, conflictingAdvice, reviewOnly, down, limited, limitedQuery } = {}) {
  const now = Date.now();
  return async raw => {
    if (down) throw Error('literal request URL ' + raw);
    const url = new URL(raw);
    if (url.pathname === '/ready') return Response.json({ status: 'ready' });
    if (url.pathname === '/health') return Response.json({ status: 'healthy' });
    const q = url.searchParams;
    if (q.get('operation') === 'transfer' && !q.has('asset')) {
      if (limited) return Response.json({ error: 'Too many requests' }, { status: 429 });
      return Response.json({ code: 'MISSING_CONTEXT' }, { status: 400 });
    }
    if (limitedQuery) return Response.json({ error: 'Too many requests' }, { status: 429 });
    const s = {
      action: 'review', address: q.get('address'), asset: q.get('asset'), chain: 'sepolia',
      block_hash: '0x' + '1'.repeat(64), block_number: 12345,
      community_listed: false, registry_flag: false, covered_sources: ['ofac', 'hmt', 'openSanctions'],
      data_version: noVersion ? null : (mismatched && url.hostname === 'api.fidesorigin.com' ? 'v2' : 'v1'),
      degraded: Boolean(noVersion),
      evidence_at: new Date(now - (mixedClock && url.hostname === 'api.fidesorigin.com' ? 3000 : 2000)).toISOString(),
      expires_at: new Date(now + (stale ? -1000 : 60000)).toISOString(),
      list_status: (noVersion || reviewOnly) ? 'unknown' : 'no_match', operation: q.get('operation'),
      policy_version: 'p1', quality: noVersion ? 'unavailable' : 'valid',
      reason_codes: noVersion ? ['no_confirmed_version'] : ['risk_signals'],
      risk_score: '75', root: '0x' + '2'.repeat(64), schema_version: 'screening.v1', transaction_authorized: Boolean(authorized),
    };
    if (stale) Object.assign(s, {
      quality: 'stale', list_status: 'unknown', degraded: true, community_listed: null,
      reason_codes: ['evidence_outside_window'],
    });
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
    if (conflictingAdvice && s.operation === 'screen' && url.host === 'api.fidesorigin.com') s.action = 'block';
    const decision_digest = createHash('sha256').update(JSON.stringify(s, Object.keys(s).sort())).digest('hex');
    return Response.json({
      address: s.address, chain: s.chain, risk_score: tampered ? 1 : Number(s.risk_score),
      screening: legacy ? undefined : { ...s, decision_digest },
    }, { headers: { 'X-FidesOrigin-Read-Only': 'true', 'Cache-Control': 'no-store' } });
  };
}

test('read-only deployment probes cover the missing asset, transfer and screen on each observation route', async () => {
  const request = mock();
  const calls = [];
  await verify(async (raw, options) => {
    const url = new URL(raw);
    const q = url.searchParams;
    if (q.has('address')) {
      assert.equal(options.redirect, 'error');
      assert.deepEqual(q.getAll('chainId'), ['11155111']);
      assert.deepEqual(q.getAll('read_only'), ['true']);
      calls.push([url.origin + url.pathname, q.get('operation'), q.get('asset')]);
    }
    return request(raw);
  });
  assert.deepEqual(calls, [
    'https://fidesorigin.com/api/v1/public/risk-observation',
    'https://api.fidesorigin.com/v1/public/risk-observation',
  ].flatMap(path => [[path, 'transfer', null], [path, 'transfer', 'native'], [path, 'screen', null]]));
});

test('read-only deployment probes never fall back after a missing gateway or backend route', async () => {
  for (const missing of [1, 2, 3, 4, 5, 6]) {
    const request = mock();
    const paths = [];
    await assert.rejects(verify(async raw => {
      const url = new URL(raw);
      if (url.searchParams.has('address')) {
        paths.push(url.pathname);
        if (paths.length === missing) return new Response(null, { status: 404 });
      }
      return request(raw);
    }), /observation endpoint unavailable/i);
    assert.equal(paths.length, missing);
    assert.ok(paths.every(path => path.endsWith('/public/risk-observation')));
  }
});

test('read-only deployment probes require a single server confirmation on each successful response', async () => {
  for (const badIndex of [1, 2, 3, 4]) {
    for (const value of [null, 'false', 'true, true', 'true, false']) {
      const request = mock();
      let positive = 0;
      await assert.rejects(verify(async raw => {
        const response = await request(raw);
        if (new URL(raw).searchParams.has('address') && response.ok && ++positive === badIndex) {
          if (value === null) response.headers.delete('X-FidesOrigin-Read-Only');
          else response.headers.set('X-FidesOrigin-Read-Only', value);
        }
        return response;
      }), /read-only.*unconfirmed/i);
      assert.equal(positive, badIndex);
    }
  }
});

test('each successful read-only query requires an explicit no-store directive', async () => {
  for (const badIndex of [1, 2, 3, 4]) {
    for (const value of [null, 'no-cache', 'no-store=false', 'no-store-extra', 'x-no-store',
      'private="foo, no-store, bar"', 'public, "no-store"']) {
      const request = mock();
      let positive = 0;
      await assert.rejects(verify(async raw => {
        const response = await request(raw);
        if (new URL(raw).searchParams.has('address') && response.ok && ++positive === badIndex) {
          if (value === null) response.headers.delete('Cache-Control');
          else response.headers.set('Cache-Control', value);
        }
        return response;
      }), /no-store/i);
      assert.equal(positive, badIndex);
    }
  }
});

test('no-store may be combined with other directives and is unnecessary for missing context', async () => {
  const request = mock();
  const report = await verify(async raw => {
    const response = await request(raw);
    if (new URL(raw).searchParams.has('address') && response.ok)
      response.headers.set('Cache-Control', 'private="foo, bar", No-StOrE , max-age=0');
    else assert.equal(response.headers.get('Cache-Control'), null);
    return response;
  });
  assert.equal(report.observations.length, 4);
});

test('read-only deployment probes require the specific missing-asset rejection on both gateways', async () => {
  for (const host of ['fidesorigin.com', 'api.fidesorigin.com']) {
    for (const [status, code] of [[200, 'MISSING_CONTEXT'], [400, 'INVALID_QUERY'], [422, 'MISSING_CONTEXT']]) {
      const request = mock();
      await assert.rejects(verify(async raw => {
        const url = new URL(raw);
        if (url.host === host && url.searchParams.get('operation') === 'transfer' &&
            !url.searchParams.has('asset')) return Response.json({ code }, { status });
        return request(raw);
      }), /unscoped transfer screening/);
    }
  }
});

test('code deployment and usable release are reported separately', async () => {
  const observed = await verify(mock());
  assert.equal(observed.releaseReady, true);
  assert.deepEqual([...new Set(observed.observations.map(o => o.path))].sort(),
    ['api.fidesorigin.com', 'fidesorigin.com']);
  assert.equal(summarize([await sample(mock())]).protocolReady, 1);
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

test('a rate-limited probe fails with its own cause and never looks like a gateway defect', async () => {
  await assert.rejects(verify(mock({ limited: true })), /rate limited this probe/);
  await assert.rejects(verify(mock({ limitedQuery: true })), /rate limited this probe/);
  await assert.rejects(verify(mock({ limited: true })), (error) => {
    assert.ok(!/accepts unscoped/.test(error.message));
    return true;
  });
});

const { sample, summarize, releaseWindow, probeStatus } = require('./screening-observations.cjs');

test('historical gateway readings stay separate and mixed routes cannot fill a sample', async () => {
  const record = await sample(mock());
  const gateway = record.readings.filter(r => r.path === 'api.fidesorigin.com');
  assert.equal(gateway.length, 2);
  gateway[0].path = 'fidesorigin-api.vercel.app';
  assert.throws(() => summarize([record]));
  gateway[1].path = gateway[0].path;
  assert.equal(summarize([record]).protocolReady, 1);
});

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

test('expired evidence is reported even when the API no longer returns a usable decision', async () => {
  const record = await sample(mock({ stale: true }));
  assert.equal(record.protocolReady, true);
  assert.equal(record.releaseReady, false);
  assert.deepEqual(record.window, { state: 'expired', secondsRemaining: 0 });
  const probes = [record];
  for (const flag of ['noVersion', 'mismatched', 'mixedClock']) {
    probes.push(await sample(mock({ stale: true, [flag]: true })));
  }
  const summary = summarize(probes);
  assert.equal(summary.expired, 1);
  assert.equal(summary.windowUnknown, 3);
  assert.equal(summary.expiryWarnings, 0);
});

test('public observations flag expiry and report missing historical coverage separately', async () => {
  const s = await sample(mock());
  assert.ok(s.window.secondsRemaining > 0 && s.window.secondsRemaining < 120);
  const legacy = { ...s, id: 'from-earlier-revision' };
  delete legacy.window;
  assert.equal(summarize([s,legacy]).expiryWarnings, 1);
  assert.equal(summarize([s,legacy]).windowUnknown, 1);
  assert.equal(probeStatus(legacy, '--watch').exitCode, 2);
  assert.equal(probeStatus(legacy, '--capture').exitCode, 0);
});

test('a scheduled watch requires a fresh release while the deployment probe keeps its protocol gate', async () => {
  const current = await sample(mock());
  current.window = { state: 'current', secondsRemaining: 7200 };
  assert.deepEqual(probeStatus(current, '--watch'), { exitCode: 0, warnings: [] });
  current.window.secondsRemaining--;
  assert.match(probeStatus(current, '--watch').warnings.join(' '), /two hours/);
  assert.equal(probeStatus(current, '--watch').exitCode, 0);

  const late = { ...current, window: { state: 'late', secondsRemaining: 3000 } };
  const expired = await sample(mock({ stale: true }));
  assert.match(probeStatus(late, '--watch').warnings.join(' '), /overdue/);
  assert.match(probeStatus(expired, '--watch').warnings.join(' '), /expired/);
  for (const record of [late, expired, await sample(mock({ mismatched: true }))]) {
    assert.equal(probeStatus(record, '--watch').exitCode, 2);
    assert.equal(probeStatus(record, '--capture').exitCode, 0);
  }
  const unavailable = await sample(mock({ down: true }));
  for (const mode of ['--watch', '--capture']) assert.equal(probeStatus(unavailable, mode).exitCode, 1);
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

test('summaries reject contradictory evidence and never split the same reading across caches', async () => {
  const ready = await sample(mock());
  for (const invalid of [
    { ...ready, window: { state: 'expired', secondsRemaining: 0 } },
    { ...ready, releaseReady: false, window: { state: 'current', secondsRemaining: 99 } },
    { ...ready, protocolReady: false, releaseReady: false, readings: [] },
    { ...ready, readings: [...ready.readings.slice(0, 3), { ...ready.readings[0], cache: 'MISS' }] },
    { ...ready, readings: { length: 4 } },
  ]) assert.throws(() => summarize([invalid]));
  const request = mock();
  const lower = await sample(async url => {
    const response = await request(url);
    response.headers.set('x-vercel-cache', 'hit');
    return response;
  });
  assert.ok(lower.readings.length === 4 && lower.readings.every(row => row.cache === 'HIT'));
});

test('a scheduled watch binds success and failure to a first-attempt run, revision and precise cron', async () => {
  const { watch } = require('./screening-observations.cjs');
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '123', GITHUB_SHA: 'a'.repeat(40), GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin', SCREENING_CRON: '53 7 * * *',
    GITHUB_WORKFLOW_REF: 'FintechGuy71/FidesOrigin/.github/workflows/screening-freshness.yml@refs/heads/main',
    GITHUB_TOKEN: 'never-retain',
  };
  for (const down of [true, false]) {
    const record = await watch(mock({ down }), env);
    assert.equal(record.protocolReady, !down);
    assert.ok(Date.parse(record.watch.finishedAt) >= Date.parse(record.at));
    assert.deepEqual(record.watch, {
      runId: '123', sha: env.GITHUB_SHA, cron: '53 7 * * *', finishedAt: record.watch.finishedAt,
    });
    assert.doesNotMatch(JSON.stringify(record), /never-retain/);
    assert.throws(() => summarize([record, { ...record, id: 'copied' }]));
  }
  for (const change of [{ GITHUB_RUN_ATTEMPT: '2' }, { SCREENING_CRON: '' }, { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_WORKFLOW_REF: 'another' }, { GITHUB_RUN_ID: '../123' }, { GITHUB_SHA: 'secret' }]) {
    await assert.rejects(watch(mock(), { ...env, ...change }));
  }
});

test('only scheduled and dedicated main events can run the two read-only freshness probes and retain their sanitized result', () => {
  const { readFileSync } = require('node:fs');
  const workflow = readFileSync(require.resolve('../.github/workflows/screening-freshness.yml'), 'utf8');
  assert.deepEqual([...workflow.matchAll(/- cron: '([^']+)'/g)].map(m => m[1]), ['53 7 * * *', '47 8 * * *']);
  assert.match(workflow, /permissions:\s+contents: read/);
  assert.match(workflow, /github\.event_name == 'schedule'/);
  assert.match(workflow, /github\.repository == 'FintechGuy71\/FidesOrigin'/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /types: \[screening-watch\]/);
  assert.match(workflow, /SCREENING_CRON: .*github.event.schedule \|\| github.event.client_payload.cron/);
  assert.doesNotMatch(workflow, /secrets\.|: write|pull_request|workflow_dispatch|TOKEN|PRIVATE_KEY/);
  for (const line of workflow.match(/uses: .*/g)) assert.match(line, /@[a-f0-9]{40}(?:\s|$)/);
  assert.deepEqual([...workflow.matchAll(/run: (.*)/g)].map(m => m[1]), [
    'node scripts/screening-observations.cjs --watch screening-observation.json',
    'node scripts/verify-scam-archive.cjs',
  ]);
  assert.match(workflow, /if: always\(\)[\s\S]+actions\/upload-artifact@[\s\S]+path: screening-observation\.json/);
});

// The scheduled job checks out only the files the workflow lists. A module
// that joins that graph without being listed breaks the observation at run
// time, and no pull request notices because the job only runs on a schedule.
// This walks the require graph from the two entry scripts and fails when a
// reachable file is not checked out.
test('the freshness sparse checkout contains every module the two probes require', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/screening-freshness.yml'), 'utf8');
  const listed = new Set(
    (workflow.split('sparse-checkout: |')[1] || '')
      .split('\n')
      .map(line => line.match(/^\s+(\/\S+)\s*$/))
      .filter(Boolean)
      .map(match => match[1])
  );
  assert.ok(listed.size > 0, 'the workflow must declare a sparse checkout');

  const resolve = (from, spec) => {
    const base = path.posix.join(path.posix.dirname(from), spec);
    for (const candidate of [base, base + '.js', base + '.cjs', base + '.json', base + '/index.js']) {
      if (fs.existsSync(path.join(root, candidate))) return candidate;
    }
    throw Error('Unresolved dependency: ' + spec);
  };

  const pending = ['/scripts/screening-observations.cjs', '/scripts/verify-scam-archive.cjs'];
  const seen = new Set();
  const missing = [];
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!listed.has(file)) missing.push(file);
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const match of source.matchAll(/\brequire\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      const target = resolve(file, match[1]);
      pending.push(target);
    }
  }
  assert.deepEqual(missing, []);
});

// Temp directories contain only the API field projection and the exact
// directory layout of already downloaded screening observation artifacts.
function archiveFixture(t) {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'screening-window-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runs = [];
  const at = time => '2026-12-17T' + time + 'Z';
  function add(id, second = false) {
    const time = second ? '08:47' : '07:53';
    const run = {
      id, run_attempt: 1, event: 'schedule', path: '.github/workflows/screening-freshness.yml',
      head_branch: 'main', head_sha: 'a'.repeat(40), repository: 'FintechGuy71/FidesOrigin',
      created_at: at(time + ':05'), updated_at: at(time + ':35'), status: 'completed', conclusion: 'success',
    };
    runs.push(run);
    const dir = path.join(root, 'screening-observation-' + id + '-1');
    fs.mkdirSync(dir);
    const file = path.join(dir, 'screening-observation.json');
    const record = {
      schema: 'screening-probe.v1', id: require('node:crypto').randomUUID(), at: at(time + ':10.000'),
      readings: ['fidesorigin.com', 'fidesorigin-api.vercel.app'].flatMap(p =>
        ['screen', 'transfer'].map(operation => ({ path: p, operation, cache: 'MISS', ms: 100, ageSeconds: 60 }))),
      protocolReady: true, releaseReady: true, window: { state: 'current', secondsRemaining: 80000 },
      watch: { runId: String(id), sha: run.head_sha, cron: second ? '47 8 * * *' : '53 7 * * *',
        finishedAt: at(time + ':30.000') },
    };
    const save = () => fs.writeFileSync(file, JSON.stringify(record));
    save();
    return { run, record, save, file };
  }
  function report(from = '2026-12-17', through = '2026-12-17', total = runs.length) {
    fs.writeFileSync(path.join(root, 'runs.json'), JSON.stringify({ total_count: total, runs }));
    return require('./screening-window.cjs').buildWindow(from, through, root, Date.parse(at('09:18:00')));
  }
  return { root, add, runs, report };
}

test('closed UTC slots retain a failed probe in availability but exclude it from latency', t => {
  const { add, report } = archiveFixture(t);
  add(91);
  const failure = add(92, true);
  failure.run.conclusion = 'failure';
  Object.assign(failure.record, { protocolReady: false, releaseReady: false, readings: [] });
  delete failure.record.window;
  failure.save();
  const snapshot = report();
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.coveragePercent, 100);
  assert.equal(snapshot.metrics.protocolReadyPercent, 50);
  assert.equal(snapshot.metrics.releaseReadyPercent, 50);
  assert.equal(snapshot.metrics.currentPercent, 50);
  assert.equal(snapshot.observed.unavailable, 1);
  assert.equal(snapshot.observed.groups.length, 4);
  assert.ok(snapshot.observed.groups.every(g => g.samples === 1 && g.p99ms === 100));
  assert.equal(snapshot.slots[1].signal, 'protocol-failure');
  assert.equal(snapshot.slots[1].lagSeconds, 10);
  assert.match(snapshot.slots[1].sha256, /^[a-f0-9]{64}$/);
  assert.equal(snapshot.needsReview, true);
  assert.deepEqual(report(), snapshot);
});

test('partial inventories, old samples and a delayed morning probe cannot certify a full window', t => {
  const { add, report } = archiveFixture(t);
  assert.equal(report().coveragePercent, 0);
  assert.equal(report().metrics, null);
  assert.throws(() => report('2026-12-17', '2026-12-18'));
  assert.throws(() => report('2026-11-17', '2026-12-17'));
  const first = add(93);
  const second = add(94, true);
  assert.equal(report().needsReview, false);
  assert.equal(report('2026-12-16').coveragePercent, 50);
  assert.equal(report('2026-12-17', '2026-12-17', 3).metrics, null);
  delete first.record.watch;
  first.save();
  let result = report();
  assert.equal(result.coveragePercent, 50);
  assert.equal(result.legacy.probes, 1);
  assert.equal(result.exceptions[0].signal, 'current');
  assert.equal(result.exceptions[0].conclusion, 'success');
  assert.equal(result.observed.probes, 1);
  assert.equal(result.metrics, null);
  assert.equal(result.slots[0].state, 'unobserved');
  first.record.watch = { ...second.record.watch, cron: '53 7 * * *', runId: '93' };
  first.record.at = '2026-12-17T08:47:02.000Z';
  first.run.updated_at = '2026-12-17T08:47:39Z';
  first.save();
  const signal = probeStatus(first.record, '--watch');
  assert.equal(signal.exitCode, 0);
  assert.match(signal.warnings.join(' '), /observation window/);
  result = report();
  assert.equal(result.slots[0].state, 'delayed');
  assert.equal(result.slots[1].runId, 94);
  assert.equal(result.coveragePercent, 50);
  assert.equal(result.metrics, null);
  second.record.watch.finishedAt = '2026-12-17T09:17:00.000Z';
  second.record.at = '2026-12-17T09:16:55.000Z';
  second.run.updated_at = '2026-12-17T09:17:01Z';
  second.save();
  assert.equal(report().coveragePercent, 0);
});

test('a failed action without a sample and an interrupted run need distinct investigations', t => {
  const { add, report } = archiveFixture(t);
  const failed = add(95), interrupted = add(96, true);
  failed.run.conclusion = 'failure';
  require('node:fs').unlinkSync(failed.file);
  interrupted.run.conclusion = 'timed_out';
  const result = report();
  assert.equal(result.metrics, null);
  assert.deepEqual(result.exceptions.map(r => [r.issue, r.conclusion]), [
    ['missing-sample', 'failure'], ['incomplete-run', 'timed_out'],
  ]);
});

test('duplicate slots, run IDs and reused probe IDs exclude every conflicting copy', t => {
  const { add, report, runs } = archiveFixture(t);
  const first = add(101);
  const second = add(102, true);
  runs.push({ ...first.run });
  let result = report();
  assert.equal(result.metrics, null);
  assert.equal(result.observed.probes, 1);
  assert.equal(result.exceptions[0].issue, 'duplicate-run');
  runs.pop();
  const id = first.record.id;
  first.record.id = second.record.id;
  first.save();
  result = report();
  assert.equal(result.coveragePercent, 0);
  assert.equal(result.observed, null);
  assert.ok(result.exceptions.every(row => row.issue === 'duplicate-probe'));
  first.record.id = id;
  first.save();
  add(103);
  result = report();
  assert.equal(result.slots[0].state, 'duplicate');
  assert.equal(result.observed.probes, 1);
  assert.equal(result.complete, false);
  assert.equal(result.metrics, null);
});

test('overdue evidence, a near expiry and mismatched Actions failure signals are distinct', t => {
  const { add, report } = archiveFixture(t);
  const late = add(121), warning = add(122, true);
  late.record.window = { state: 'late', secondsRemaining: 4800 };
  for (const reading of late.record.readings) reading.ageSeconds = 87000;
  late.run.conclusion = 'failure';
  late.save();
  warning.record.window.secondsRemaining = 3000;
  warning.save();
  const result = report();
  assert.equal(result.complete, true);
  assert.equal(result.metrics.currentPercent, 50);
  assert.equal(result.metrics.releaseReadyPercent, 100);
  assert.equal(result.observed.expiryWarnings, 2);
  assert.equal(result.observed.late, 1);
  assert.deepEqual(result.slots.map(s => s.signal), ['overdue', 'expiring']);
  assert.deepEqual(result.slots.map(s => s.expectedExitCode), [2, 0]);
  late.run.conclusion = 'success';
  warning.run.conclusion = 'failure';
  const inconsistent = report();
  assert.equal(inconsistent.complete, false);
  assert.equal(inconsistent.metrics, null);
  assert.ok(inconsistent.slots.every(s => s.state === 'outcome-mismatch'));
  assert.equal(inconsistent.needsReview, true);
});

test('wrong runs and broken samples cannot lend a time slot, alert or private content to the report', t => {
  const { add, report } = archiveFixture(t);
  const first = add(130);
  add(131, true);
  const originalRun = structuredClone(first.run);
  const originalRecord = structuredClone(first.record);
  function incomplete() {
    const result = report();
    assert.equal(result.metrics, null);
    assert.equal(result.coveragePercent, 50);
    assert.equal(result.exceptions.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /sensitive/);
  }
  for (const patch of [
    { path: '.github/workflows/production-ui-verification.yml' }, { run_attempt: 2 }, { event: 'push' },
    { head_branch: 'other' }, { head_sha: 'b'.repeat(40) }, { created_at: '2026-12-17T07:53:11Z' },
    { created_at: '2026-12-17T07:52:59Z' }, { updated_at: '2026-12-17T07:53:20Z' },
    { repository: 'other/project' }, { id: '../../sensitive' }, { conclusion: 'sensitive' },
    { status: 'in_progress', conclusion: null },
  ]) {
    Object.assign(first.run, patch);
    incomplete();
    Object.assign(first.run, originalRun);
  }
  for (const patch of [
    { at: '2026-12-17T07:53:05' }, { window: undefined }, { id: 'sensitive' },
    { readings: [] }, { watch: { ...originalRecord.watch, runId: '131' } },
    { window: { state: 'awaiting', secondsRemaining: 3000 } },
    { window: { state: 'current', secondsRemaining: 999999 } },
    { readings: originalRecord.readings.map(row => ({ ...row, ms: 200000 })) },
    { readings: originalRecord.readings.map(row => ({ ...row, cache: 'sensitive' })) },
    { readings: originalRecord.readings.map(row => ({ ...row, ageSeconds: 86000 })) },
    { readings: originalRecord.readings.map((row, index) => ({ ...row, ageSeconds: index ? 600 : 60 })) },
    { secret: 'sensitive' },
  ]) {
    Object.assign(first.record, patch);
    first.save();
    incomplete();
    Object.assign(first.record, originalRecord);
  }
});

test('the offline CLI reads only expected regular JSON files and scrubs failures', t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { root, add, report } = archiveFixture(t);
  const { file, save } = add(201);
  add(202, true);
  report();
  const run = (command = './screening-window.cjs', args = ['2026-12-17', '2026-12-17', root]) =>
    require('node:child_process').spawnSync(process.execPath, [require.resolve(command), ...args],
      { encoding: 'utf8', env: { NODE_V8_COVERAGE: undefined } });
  fs.writeFileSync(path.join(root, 'unrelated.zip'), 'sensitive');
  assert.equal(run().status, 0);
  fs.unlinkSync(file);
  assert.equal(report().exceptions[0].issue, 'missing-sample');
  const other = path.join(root, 'sensitive');
  fs.writeFileSync(other, 'private');
  fs.linkSync(other, file);
  assert.equal(report().exceptions[0].issue, 'invalid-sample');
  fs.unlinkSync(file);
  save();
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('{', '{"protocolReady":false,'));
  assert.equal(report().exceptions[0].issue, 'invalid-sample');
  fs.writeFileSync(file, '{"sensitive":');
  const invalid = run();
  assert.equal(invalid.status, 2);
  assert.equal(JSON.parse(invalid.stdout).metrics, null);
  const raw = run('./screening-observations.cjs', ['--summary', file]);
  assert.equal(raw.status, 1);
  fs.writeFileSync(path.join(root, 'runs.json'), '{"sensitive":');
  const broken = run();
  assert.equal(broken.status, 1);
  for (const result of [invalid, raw, broken]) {
    assert.doesNotMatch(result.stdout + result.stderr, /sensitive|screening-window-|[A-Z]:\\|Error:/);
  }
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

test('an independent archive check detects changed membership even at equal counts and rejects stale evidence', async t => {
  const { verifyArchive } = require('./verify-scam-archive.cjs');
  const values = ['0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40)];
  const now = Date.now();
  const at = ms => new Date(now + ms).toISOString();
  const stats = {
    methodology: 'sepolia-attributed-v2', risk_addresses_total: 1, sanctions_addresses: 1,
    phishing_addresses: 0, overlap_addresses: 0, sources: { scam_sniffer: 0 },
    archive: {
      source: 'scam_sniffer', status: 'historical', checked_at: at(-2000), updated_at: '2024-02-28T16:32:49Z',
      sha256: require('node:crypto').createHash('sha256').update(values.join('\n')).digest('hex'), address_count: 2,
    },
    evidence_at: at(-1000), expires_at: at(3600000),
  };
  let rows = [...values].reverse();
  const get = async url => Response.json(url.includes('fidesorigin.com') ? stats : rows);
  const result = await verifyArchive(get, now);
  assert.equal(result.archive_count, 2);
  assert.equal(JSON.stringify(result).includes(values[0]), false);
  await t.test('the archive watch allows a cold stats retry while keeping both source deadlines', async t => {
    const budgets = new Map();
    t.mock.method(AbortSignal, 'timeout', ms => {
      const { signal } = new AbortController();
      budgets.set(signal, ms);
      return signal;
    });
    const seen = {};
    const checked = await verifyArchive(async (url, { signal }) => {
      const host = new URL(url).hostname;
      seen[host] = budgets.get(signal);
      if (host === 'raw.githubusercontent.com') throw Error('Try the contents API');
      if (host === 'fidesorigin.com' && seen[host] <= 52_000) throw Error('Gateway still retrying');
      return get(url);
    }, now);
    assert.deepEqual(checked, result);
    assert.deepEqual(seen, {
      'raw.githubusercontent.com': 35_000, 'api.github.com': 35_000, 'fidesorigin.com': 60_000,
    });
  });
  for (rows of [[values[0], '0x' + 'c'.repeat(40)], [values[0], values[0]], [], ['invalid']]) {
    await assert.rejects(verifyArchive(get, now));
  }
  rows = values;
  await assert.rejects(verifyArchive(get, now + 3600001));
  stats.archive.checked_at = null;
  await assert.rejects(verifyArchive(get, now));
});

function asWorker(fixture) {
  fixture.run.event = 'repository_dispatch';
  fixture.record.watch.source = 'cloudflare-worker';
  fixture.record.watch.scheduledAt = fixture.run.created_at.slice(0,16) + ':00.000Z';
  fixture.save();
  return fixture;
}

test('a registered dispatch is bound to its original UTC slot, run, action and source', async t => {
  const { watch } = require('./screening-observations.cjs');
  const fs = require('node:fs');
  const { root } = archiveFixture(t);
  const file = require('node:path').join(root, 'event.json');
  const cron = '53 7 * * *', scheduled_at = '2026-12-17T07:53:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-17T07:54:00Z') });
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'repository_dispatch', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '323', GITHUB_SHA: 'b'.repeat(40), GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin', SCREENING_CRON: cron, GITHUB_EVENT_PATH: file,
    GITHUB_WORKFLOW_REF: 'FintechGuy71/FidesOrigin/.github/workflows/screening-freshness.yml@refs/heads/main',
  };
  const send = (delta = {}, action = 'screening-watch') => fs.writeFileSync(file, JSON.stringify({
    action, client_payload: { cron, source: 'cloudflare-worker', scheduled_at, ...delta },
  }));
  send();
  const result = await watch(mock(), env);
  assert.equal(result.watch.source, 'cloudflare-worker');
  assert.equal(result.watch.scheduledAt, scheduled_at);
  assert.match(result.releaseFingerprint, /^[0-9a-f]{64}$/);
  let requests = 0;
  const probe = () => watch(async () => { requests++; }, env);
  for (const patch of [{ source: 'manual' }, { cron: '47 8 * * *' }, { scheduled_at: null },
    { scheduled_at: '2026-12-16T07:53:00.000Z' }, { scheduled_at: '2026-12-17T07:53:01.000Z' },
    { rehearsal: true }]) {
    send(patch);
    await assert.rejects(probe());
  }
  send({}, 'daily-wake');
  await assert.rejects(probe());
  send();
  t.mock.timers.setTime(Date.parse('2026-12-17T08:47:00Z'));
  await assert.rejects(probe());
  assert.equal(requests, 0);
});

test('independent watches keep every receipt and count a slot only once even when native arrives late', t => {
  const { add, report } = archiveFixture(t);
  const late = add(211);
  late.record.at = '2026-12-17T08:50:00.000Z';
  late.record.watch.finishedAt = '2026-12-17T08:50:05.000Z';
  late.run.updated_at = '2026-12-17T08:51:00Z';
  late.run.created_at = '2026-12-17T08:49:58Z';
  late.save();
  const first = asWorker(add(212));
  asWorker(add(213, true));
  add(214,true);
  let result = report();
  assert.equal(result.needsReview, false);
  assert.equal(result.coveragePercent, 100);
  assert.equal(result.observed.probes, 2);
  assert.equal(result.slots[0].runId, 212);
  assert.equal(result.slots[0].receipts.find(r => r.runId === 211).state, 'delayed');
  assert.equal(result.slots[1].receipts.length, 2);
  first.record.watch.scheduledAt = '2026-12-16T07:53:00.000Z';
  first.save();
  result = report();
  assert.equal(result.needsReview, true);
  assert.equal(result.coveragePercent, 50);
});

test('a successful backup never hides failing, conflicting or repeated samples', t => {
  const { add, report } = archiveFixture(t);
  const native = add(221);
  const worker = asWorker(add(222));
  asWorker(add(223, true));
  native.record.releaseFingerprint = 'a'.repeat(64);
  worker.record.releaseFingerprint = 'b'.repeat(64);
  native.save(); worker.save();
  assert.equal(report().slots[0].state, 'conflict');
  assert.equal(report().needsReview, true);
  native.record.releaseFingerprint = worker.record.releaseFingerprint;
  native.run.conclusion = 'failure';
  native.save();
  assert.equal(report().needsReview, true);
  native.run.conclusion = 'success';
  assert.equal(report().needsReview, false);
  asWorker(add(224));
  assert.equal(report().needsReview, true);
});

test('the exact sparse checkout loads both probes and the summary parser without the full repository', t => {
  const fs = require('node:fs'), path = require('node:path');
  const { root } = archiveFixture(t);
  const source = path.join(__dirname, '..');
  const yaml = fs.readFileSync(path.join(source, '.github/workflows/screening-freshness.yml'), 'utf8');
  const files = [...yaml.matchAll(/^\s+\/([\w./-]+)\s*$/gm)].map(m => m[1]);
  assert.ok(files.length > 0);
  for (const name of files) {
    assert.ok(!name.includes('..'));
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.copyFileSync(path.join(source, name), path.join(root, name));
  }
  fs.writeFileSync(path.join(root,'probe.json'), '{"ok":true}');
  const run = require('node:child_process').spawnSync(process.execPath, ['-e',
    "require('./scripts/verify-scam-archive.cjs'); require('./scripts/screening-observations.cjs').readEvidence('probe.json')"],
  { cwd: root, encoding: 'utf8', env: { NODE_PATH: '' } });
  assert.equal(run.status, 0, run.stderr);
});
