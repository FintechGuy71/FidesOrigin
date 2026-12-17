'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { requireBackend } = require('../scripts/push-to-backend-db');
const { preflight } = require('../scripts/check-live-readiness');
const options = { BACKEND_DATABASE_URL: 'postgresql://localhost/unused' };

test('the database must exist, be writable and support the required privileges before a live run', async () => {
  const log = [];
  const client = {
    connect: async () => log.push('connected'),
    query: async (sql) => {
      log.push(sql);
      if (sql.includes('FROM daily_sync_releases')) return { rows: [] };
      return { rows: [{ releases: true, outbox: true, writable: true }] };
    },
    end: async () => log.push('closed'),
  };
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
test('a failing public sample or database blocks the signing step', async () => {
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
test('live preflight receives no signing secret and is skipped for previews', () => {
  const workflow = readFileSync(
    require.resolve('../../.github/workflows/daily-sanctions-sync.yml'),
    'utf8'
  );
  const before = workflow.indexOf('- name: Check live dependencies');
  const after = workflow.indexOf('- name: Run daily sync');
  assert.ok(before > 0 && before < after);
  const step = workflow.slice(before, after);
  assert.match(step, /github.event_name == 'schedule'/);
  assert.match(step, /github.event.inputs.dry_run == 'false'/);
  assert.doesNotMatch(step, /PRIVATE_KEY|SYNC_PRIVATE|ALLOW_LOCAL_SIGNER/);
  assert.match(step, /node scripts\/check-live-readiness.js/);
});

test('a manual preview uses a public endpoint and receives no shared Redis or RPC secrets', () => {
  const workflow = readFileSync(require.resolve('../../.github/workflows/daily-sanctions-sync.yml'), 'utf8');
  const rpc = workflow.split('\n').find(line => line.trim().startsWith('RPC_URL:'));
  assert.ok(rpc.includes("(github.event_name == 'schedule' || github.event.inputs.dry_run == 'false') && secrets.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com'"));
  const shared = workflow.split('\n').find(line => line.trim().startsWith('CHAIN_WRITE_REDIS_URL:'));
  assert.match(shared, /\(github.event_name == 'schedule' \|\| github.event.inputs.dry_run == 'false'\) && secrets\.CHAIN_WRITE_REDIS_URL \|\| ''/);
});

test('the live job reserves 15 minutes for setup, tests and archive upload', () => {
  const workflow = readFileSync(require.resolve('../../.github/workflows/daily-sanctions-sync.yml'), 'utf8');
  const job = Number(workflow.match(/^    timeout-minutes: (\d+)/m)[1]);
  const steps = [...workflow.matchAll(/^        timeout-minutes: (\d+)/gm)].map(match => Number(match[1]));
  assert.deepEqual(steps, [1, 3, 27, 30, 8, 2]);
  assert.equal(job - steps.reduce((sum, limit) => sum + limit, 0), 15);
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

test('only a successful live finality check can reach keyless database publication', () => {
  const workflow = readFileSync(require.resolve('../../.github/workflows/daily-sanctions-sync.yml'), 'utf8');
  const steps = workflow.split(/^      - name: /m);
  const finality = steps.find(s => s.includes('node scripts/verify-daily-finality.js'));
  const publish = steps.find(s => s.includes('node scripts/publish-daily.js'));
  assert.ok(publish && steps.indexOf(publish) > steps.indexOf(finality));
  assert.ok(!finality.includes('secrets.'));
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
