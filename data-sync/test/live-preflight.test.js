'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const workflow = readFileSync(require.resolve('../../.github/workflows/daily-sanctions-sync.yml'), 'utf8');
const options = { BACKEND_DATABASE_URL: 'postgresql://localhost/unused' };

test('the database must exist, be writable and support the required privileges before a live run', async () => {
  const { requireBackend } = require('../scripts/push-to-backend-db');
  const log = [];
  const client = Object.assign(new EventEmitter(), {
    connect: async () => log.push('connected'),
    query: async (sql) => {
      log.push(sql);
      if (sql.includes('FROM daily_sync_releases')) return { rows: [] };
      return { rows: [{ releases: true, outbox: true, writable: true }] };
    },
    end: async () => log.push('closed'),
  });
  await assert.rejects(
    requireBackend({}, () => client),
    /configured/
  );
  assert.deepEqual(log, []);
  await requireBackend(options, () => client);
  assert.equal(log[0], 'connected');
  assert.equal(log.at(-1), 'closed');
  assert.match(log[1], /^\s*SELECT/i);
  assert.match(log[1], /has_table_privilege/);
  assert.match(log[1], /transaction_read_only/);
  client.query = async () => ({ rows: [{ releases: false, outbox: false, writable: true }] });
  await assert.rejects(requireBackend(options, () => client), /not ready/);
  client.query = async () => ({ rows: [{ releases: true, outbox: true, writable: false }] });
  await assert.rejects(
    requireBackend(options, () => client),
    /not ready/
  );
  client.query = async () => {
    throw Error('sensitive database error');
  };
  await assert.rejects(
    requireBackend(options, () => client),
    (error) => !error.message.includes('sensitive')
  );
  assert.equal(log.at(-1), 'closed');
});

test('readiness rejects an idle client failure and redacts driver shutdown errors', async () => {
  const { requireBackend } = require('../scripts/push-to-backend-db');
  for (const fault of ['idle', 'close']) {
    let closed = 0;
    const client = Object.assign(new EventEmitter(), {
      async connect() {},
      async query(sql) {
        if (sql.includes('FROM daily_sync_releases')) {
          if (fault === 'idle') this.emit('error', Error('raw diagnostic'));
          return { rows: [] };
        }
        return { rows: [{ releases: true, outbox: true, writable: true }] };
      },
      async end() {
        closed++;
        if (fault === 'close') throw Error('raw diagnostic');
      },
    });
    // Capture real unhandled errors separately from the readiness failure.
    const escaped = [];
    const emit = client.emit;
    client.emit = function (...args) {
      try { return emit.apply(this, args); } catch (error) { escaped.push(error); }
    };
    await assert.rejects(requireBackend(options, () => client), e =>
      /not ready/.test(e.message) && !e.message.includes('raw diagnostic'));
    assert.deepEqual(escaped, []);
    assert.equal(closed, 1);
  }
});

test('closing an unresponsive backend is bounded and the operation is never replayed', async t => {
  const { withBackend } = require('../scripts/push-to-backend-db');
  const client = require('pg').Client.prototype;
  t.mock.property(process, 'env', options);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  t.mock.method(client, 'connect', async function () {
    this.connection.stream.destroy = () => events.push('destroy');
  });
  t.mock.method(client, 'end', () => {
    events.push('end');
    return new Promise(() => {});
  });
  const result = withBackend(async () => events.push('operation'));
  const rejected = assert.rejects(result, /Backend publication history/);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['operation', 'end']);
  t.mock.timers.tick(4999);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['operation', 'end']);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['operation', 'end', 'destroy']);
  await rejected;
});
test('a failing public sample or database blocks the signing step', async () => {
  const { preflight } = require('../scripts/check-live-readiness');
  const ok = async () => ({ pass: true });
  await assert.rejects(
    preflight(async () => ({ pass: false }), ok),
    /public/
  );
  await assert.rejects(
    preflight(ok, async () => {
      throw Error('unavailable');
    }),
    /unavailable/
  );
  await preflight(ok, ok);
});
test('daily workflow limits live work to the approved hourly wake-ups, and rejects manual writes before checkout', () => {
  assert.deepEqual([...workflow.matchAll(/- cron: '([^']+)'/g)].map(m => m[1]),
    [
      '17 7 * * *', '17 8 * * *', '17 9 * * *', '17 10 * * *',
      '17 11 * * *', '17 12 * * *', '17 13 * * *', '17 14 * * *',
    ]);
  assert.match(workflow, /dry_run:\s+description:[^\n]+\s+required: false\s+default: true\s+type: boolean/);
  assert.match(workflow, /group: fidesorigin-daily-sanctions-sync\s+cancel-in-progress: false\s+queue: max/);
  const jobs = workflow.split(/^  sync:$/m);
  const refusal = jobs[0].split('  reject-manual-write:')[1];
  assert.match(refusal, /if: github\.event_name == 'workflow_dispatch' && inputs\.dry_run != true/);
  assert.match(refusal, /permissions: \{\}/);
  assert.match(refusal, /::error::[\s\S]+exit 1/);
  assert.doesNotMatch(refusal, /uses:|secrets\.|github\.token/);
  const start = jobs[1].split('runs-on:')[0].replace(/\s+/g, ' ');
  assert.ok(start.includes("github.repository == 'FintechGuy71/FidesOrigin' && github.ref == 'refs/heads/main' &&"));
  assert.ok(start.includes("((github.event_name == 'schedule' && github.run_attempt == '1') ||"));
  assert.ok(start.includes("(github.event_name == 'repository_dispatch' && github.event.action == 'daily-wake' && github.run_attempt == '1') ||"));
  assert.ok(start.includes("(github.event_name == 'workflow_dispatch' && inputs.dry_run == true))"));
  assert.doesNotMatch(workflow, /MANUAL_LIVE/);
});

test('live preflight receives no signing secret and is skipped for previews', () => {
  const steps = workflow.split(/^      - name: /m);
  const clock = steps.find(s => s.startsWith('Verify live run creation time'));
  const claim = steps.find(s => s.startsWith('Reserve one daily attempt'));
  const check = steps.find(s => s.startsWith('Check live dependencies'));
  const run = steps.find(s => s.startsWith('Run daily sync'));
  assert.ok(steps.indexOf(clock) < steps.indexOf(claim) && steps.indexOf(claim) < steps.indexOf(check));
  assert.ok(steps.indexOf(check) < steps.indexOf(run));
  for (const step of [clock, claim, check]) assert.doesNotMatch(step, /PRIVATE_KEY|SYNC_PRIVATE|ALLOW_LOCAL_SIGNER/);
  assert.match(clock, /^        if: steps\.gate\.outputs\.wake == 'true'$/m);
  assert.match(claim, /^        if: steps\.gate\.outputs\.live == 'true'$/m);
  assert.match(check, /^        if: steps\.gate\.outputs\.live == 'true' && steps\.claim\.outputs\.admitted == 'true'$/m);
  assert.match(check, /node scripts\/check-live-readiness.js/);
  assert.ok(workflow.includes("DAILY_CRON: ${{ github.event.schedule || github.event.client_payload.cron || '' }}"));
  const clockOutput = 'CREATED_AT: ${{ steps.clock.outputs.created }}';
  for (const step of [claim, run]) assert.ok(step.includes(clockOutput));
});

test('a manual preview uses a public endpoint and receives no shared Redis or RPC secrets', () => {
  const steps = workflow.split(/^      - name: /m);
  const cache = steps.find(s => s.startsWith('Restore/Save data-sync cache'));
  const tests = steps.find(s => s.startsWith('Run data-sync tests'));
  const run = steps.find(s => s.startsWith('Run daily sync'));
  const live = "steps.gate.outputs.live == 'true' && steps.claim.outputs.admitted == 'true'";
  for (const step of [cache, tests, run]) {
    assert.equal(step.match(/^        if: (.+)$/m)[1],
      "(" + live + ") || steps.gate.outputs.live != 'true'");
  }
  assert.ok(cache.includes("steps.gate.outputs.live == 'true' && 'sanctions-cache' || 'sanctions-preview'"));
  assert.doesNotMatch(cache + tests, /secrets\./);
  for (const [key, secret, fallback] of [
    ['RPC_URL', 'SEPOLIA_RPC', 'https://ethereum-sepolia-rpc.publicnode.com'],
    ['CHAIN_WRITE_REDIS_URL', 'CHAIN_WRITE_REDIS_URL', ''],
    ['BACKEND_DATABASE_URL', 'BACKEND_DATABASE_URL', ''],
    ['SYNC_PRIVATE_KEY', 'DEPLOYER_PRIVATE_KEY', ''],
  ]) {
    const line = run.split('\n').find(s => s.trim().startsWith(key + ':'));
    assert.equal(line.trim(), key + ': ${{ ' + live + ' && secrets.' + secret + " || '" + fallback + "' }}");
  }
  assert.ok(run.includes('ALLOW_LOCAL_SIGNER: ${{ ' + live + ' }}'));
  assert.ok(run.includes("DRY_RUN: ${{ steps.gate.outputs.live != 'true' || steps.claim.outputs.admitted != 'true' }}"));
  assert.match(run, /if \[ "\$DRY_RUN" = "false" \]; then\s+node scripts\/daily-sync\.js\s+else\s+node scripts\/daily-sync\.js --dry-run/);
});

test('the live job reserves 15 minutes for setup, tests and archive upload', () => {
  const job = Number(workflow.match(/^    timeout-minutes: (\d+)/m)[1]);
  const steps = [...workflow.matchAll(/^        timeout-minutes: (\d+)/gm)].map(match => Number(match[1]));
  const [priorCheck, redisSetup, ...publication] = steps;
  assert.match(workflow, /id: published\s+if: steps\.gate\.outputs\.live == 'true'\s+timeout-minutes: 1/);
  assert.match(workflow, /id: redis\s+if: steps\.published\.outputs\.found != 'true'\s+timeout-minutes: 4\s+run: node scripts\/redis-runner.cjs start/);
  assert.equal(priorCheck, 1);
  assert.equal(redisSetup, 4);
  assert.deepEqual(publication, [1, 3, 27, 30, 8, 2]);
  assert.equal(job - publication.reduce((sum, limit) => sum + limit, 0), 15);
  assert.ok(job - steps.reduce((sum, limit) => sum + limit, 0) >= 10);
});

test('an empty database error or a missing write receipt cannot pass a live job', async t => {
  const { DailySyncService } = require('../scripts/daily-sync');
  const { ChainWriteLock } = require('../src/services/chainWriteLock');
  const { SOURCE_REGISTRY } = require('../src/provenance');
  const address = '0x' + '1'.repeat(40);
  const service = new DailySyncService();
  for (const source of SOURCE_REGISTRY) {
    service[source.method] = async () => source.id === 'ofac'
      ? [{ address, source: 'OFAC_SDN_ADVANCED', riskScore: 100 }] : [];
  }
  Object.assign(service, {
    init: async () => {},
    primarySourceOk: true, hmtSourceOk: true, openSanctionsOk: true, scamSnifferOk: true, chainalysisOk: true,
    loadChainalysisCache: () => [], validateSource: (_, rows) => rows,
    buildMerkleTree: () => ({ count: 1 }), saveDatabase: () => {}, writeLog: () => {},
    syncToChain: async () => ({ ok: true }), syncMerkleRoot: async () => ({ unchanged: true }),
    syncDelisted: async () => ({ addresses: [] }),
  });
  t.mock.method(ChainWriteLock.prototype, 'runExclusive', fn => fn());
  t.mock.method(require('../src/alertManager'), 'sendAlert', async () => {});
  t.mock.method(require('../scripts/verify-daily-runtime'), 'verifyDailyRuntime', async () => ({ pass: true }));
  let mode;
  t.mock.method(require('../scripts/push-to-backend-db'), 'pushToBackendDb', async entries => {
    if (mode === 'empty') throw new AggregateError([new Error('unreachable')]);
    if (mode === 'missing') return undefined;
    return entries.length ? { upserted: entries.length, delisted: 0 } : { skipped: true, reason: 'empty' };
  });
  for (mode of ['empty', 'missing', 'ok']) {
    const result = await service.run(false);
    assert.equal(result.backendDb.status, mode === 'ok' ? 'success' : 'failed');
  }
});

test('a dry run can preview cached OFAC profiles without Redis, but a live run must stop before writes', async t => {
  const { DailySyncService } = require('../scripts/daily-sync');
  const { ChainWriteLock } = require('../src/services/chainWriteLock');
  const { SOURCE_REGISTRY } = require('../src/provenance');
  const address = '0x' + '1'.repeat(40);
  const service = new DailySyncService();
  const originalEnv = process.env;
  process.env = { ...originalEnv, CHAIN_WRITE_REDIS_URL: 'redis://shared.invalid', REDIS_URL: 'redis://local.invalid' };
  t.after(() => { process.env = originalEnv; });
  t.mock.method(ChainWriteLock.prototype, 'connect', async () => assert.fail('preview attempted Redis'));
  t.mock.method(require('../src/alertManager'), 'sendAlert', async () => {});
  // Isolate upstreams and disk while running the normal merge, diff and dry-run checks.
  for (const source of SOURCE_REGISTRY) {
    service[source.method] = async () => source.id === 'ofac'
      ? [{ address, source: 'OFAC_SDN_ADVANCED', riskScore: 100 }] : [];
  }
  Object.assign(service, {
    init: async () => {},
    contract: { getRiskProfile: async () => [0n, 0n, [], 0n, false], getSanctionedAddresses: async () => [] },
    primarySourceOk: true, hmtSourceOk: true, openSanctionsOk: true, scamSnifferOk: true, chainalysisOk: true,
    loadChainalysisCache: () => [],
    validateSource: (_, rows) => rows,
    buildMerkleTree: () => ({ count: 1 }),
    saveDatabase: () => {},
    writeLog: () => {},
  });
  const result = await service.run(true);
  assert.equal(result.chain.toWrite, 1);
  assert.equal(result.backendDb.status, 'not_run');

  service.fetchOpenSanctions = async () => [
    { address: '0x' + '2'.repeat(40), source: 'OPEN_SANCTIONS', riskScore: 100 },
  ];
  const review = await service.run(true);
  assert.equal(review.reviewCandidates, 1);
  assert.equal(review.stats.merged, 1);
  assert.equal(review.chain.toWrite, 1);
  assert.equal(review.backendDb.status, 'not_run');
  service.fetchOpenSanctions = async () => [];

  service.primarySourceOk = false;
  service.loadLocalCache = () => [];
  service.fetchOFAC = async () => [{ address, source: 'OFAC_SDN_ADVANCED_STATIC', riskScore: 100 }];
  const preview = await service.run(true);
  assert.equal(preview.chain.toWrite, 1);
  assert.equal(preview.sourceHealth.ofac, false);
  await assert.rejects(service.run(false), /online OFAC/);
});

test('daily workflow archives a status record even when the schedule is skipped or the claim fails', () => {
  const steps = workflow.split(/^      - name: /m);
  const finish = steps.find(s => s.startsWith('Record daily attempt outcome'));
  const evidence = steps.find(s => s.startsWith('Record wake evidence'));
  const upload = steps.find(s => s.includes('actions/upload-artifact@'));
  assert.ok(finish && evidence && steps.indexOf(finish) < steps.indexOf(evidence) &&
    steps.indexOf(evidence) < steps.indexOf(upload));
  assert.match(finish, /id: finish/);
  assert.match(finish, /^        if: always\(\) && steps\.gate\.outputs\.live == 'true' && steps\.claim\.outputs\.admitted == 'true' && steps\.receipt\.outcome == 'success'$/m);
  assert.match(evidence, /^        if: always\(\) && \(steps\.gate\.outputs\.wake == 'true' \|\| steps\.gate\.outcome == 'failure'\)$/m);
  assert.doesNotMatch(evidence, /secrets\.|github\.token|PRIVATE_KEY|DATABASE_URL|toJSON\(/i);
  for (const id of ['clock', 'claim', 'daily', 'finality', 'activate', 'finish']) {
    assert.ok(evidence.includes('steps.' + id + '.outcome'));
  }
  assert.ok(evidence.includes('steps.claim.outputs.admitted'));
  assert.match(upload, /^        if: always\(\)$/m);
  for (const step of [evidence, upload]) assert.ok(step.includes('data-sync/logs/daily-wake.json'));
});

test('only a successful live finality check can reach keyless database publication', () => {
  const steps = workflow.split(/^      - name: /m);
  const finality = steps.find(s => s.includes('node scripts/verify-daily-finality.js'));
  const publish = steps.find(s => s.includes('node scripts/publish-daily.js'));
  assert.ok(publish && steps.indexOf(publish) > steps.indexOf(finality));
  assert.ok(!finality.includes('secrets.'));
  for (const step of [finality, publish]) {
    assert.ok(step.includes("steps.gate.outputs.live == 'true' && steps.claim.outputs.admitted == 'true'"));
  }
  assert.doesNotMatch(workflow, /github\.event\.inputs\.dry_run/);
  assert.match(publish, /steps\.daily\.outcome == 'success'/);
  assert.match(publish, /steps\.finality\.outcome == 'success'/);
  assert.match(publish, /steps\.daily\.outputs\.handoff/);
  assert.match(publish, /steps\.finality\.outputs\.proof/);
  assert.match(publish, /secrets\.BACKEND_DATABASE_URL/);
  assert.doesNotMatch(publish, /PRIVATE_KEY|SYNC_PRIVATE|ALLOW_LOCAL_SIGNER/);
  assert.equal(workflow.match(/secrets\.DEPLOYER_PRIVATE_KEY/g)?.length, 1);
  const upload = steps.find(s => s.includes('actions/upload-artifact@'));
  assert.match(upload, /daily-publication\.json/);
  assert.ok(upload.includes('data-sync/logs/sync-${{ github.run_id }}.json'));
  assert.doesNotMatch(upload, /logs\/sync-\*/);
  assert.doesNotMatch(upload, /RUNNER_TEMP|cache\/|logs\/\s*\n/);
});
