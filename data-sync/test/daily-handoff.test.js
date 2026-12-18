'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { digest, planDailyRelease } = require('../src/dailyRelease');
const { buildMerkleTree } = require('../src/merkleBuilder');
const { seal, readStage } = require('../src/dailyHandoff');

const entries = [{
  address: '0x' + 'a'.repeat(40), riskScore: 100, tier: 4,
  sources: ['OFAC_SDN_ADVANCED', 'HMT_OFSI', 'OPEN_SANCTIONS'], tags: ['sanctioned'],
}];
function fixture(t) {
  const env = {
    GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin',
    GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_ACTIONS: 'true', DAILY_CRON: '17 7 * * *',
    GITHUB_WORKFLOW_REF: 'FintechGuy71/FidesOrigin/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
    GITHUB_RUN_ID: '1234', GITHUB_SHA: 'a'.repeat(40),
    RUNNER_TEMP: fs.mkdtempSync(path.join(os.tmpdir(), 'daily-stage-')),
  };
  env.GITHUB_OUTPUT = path.join(env.RUNNER_TEMP, 'outputs');
  t.after(() => fs.rmSync(env.RUNNER_TEMP, { recursive: true, force: true }));
  const release = planDailyRelease({
    entries, root: buildMerkleTree(entries).root, evidenceAt: new Date().toISOString(),
    runId: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA, changed: [], initialProfiles: new Map(),
    review: [], removed: [], pending: [], riskOnly: [],
    online: { ofac: true, hmt: true, openSanctions: true },
  });
  const summary = {
    dryRun: false, sources: { ofac: 1 }, chainalysisCache: { status: 'missing', matched: 0 },
    delist: { delisted: 1, addresses: [entries[0].address], results: [{ error: 'private-detail' }] },
    sourceHealth: { ofac: true, hmt: true, openSanctions: true },
    chainDiff: { finalStateDiffCount: 0, finalStateReadErrors: 0 },
    stats: { merged: 1 }, backendDb: { status: 'pending_finality' },
  };
  seal({ release, journal: [], entries, summary }, env);
  const output = fs.readFileSync(env.GITHUB_OUTPUT, 'utf8');
  assert.match(output, /^handoff=[0-9a-f]{64}\n$/);
  env.DAILY_HANDOFF_SHA256 = output.trim().split('=')[1];
  return { env, release };
}

test('private handoff is bound to the first approved live run and original journal', t => {
  const { env, release } = fixture(t);
  const stage = readStage(env, []);
  assert.equal(stage.release.version, release.version);
  assert.equal(stage.acceptance.backendDb.status, 'pending_finality');
  assert.equal(stage.acceptance.chainalysisCache.gap, true);
  assert.equal(stage.acceptance.delist.failed, 1);
  assert.doesNotMatch(JSON.stringify(stage.acceptance), /0x[a-f0-9]{40}|private-detail/);
  assert.equal(stage.journal_digest, digest([]));
  for (const change of [
    { GITHUB_SHA: 'b'.repeat(40) }, { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_EVENT_NAME: 'push' },
    { DAILY_HANDOFF_SHA256: '' }, { SYNC_PRIVATE_KEY: 'should-never-be-here' },
  ]) assert.throws(() => readStage({ ...env, ...change }, []));
  assert.throws(() => readStage(env, [{ phase: 'intent' }]), /journal/);
});

test('an interrupted batch is reconciled with the original signed hash before a fresh plan', async () => {
  const { reconcile } = require('../scripts/prepare-daily');
  const intent = {
    phase: 'intent', kind: 'delist', nonce: 7, maximumWei: '1234',
    dataHash: '0x' + 'a'.repeat(64), attemptedAt: '2026-12-14T10:00:00Z',
  };
  const signed = { ...intent, phase: 'signed', hash: '0x' + 'b'.repeat(64) };
  const prior = { manifest: { removed: [entries[0].address], pending_removals: [] }, journal: [intent, signed] };
  const history = { prepared: [prior] };
  await assert.rejects(reconcile(history, async () => { throw Error('unknown receipt'); }), /unknown receipt/);
  let requested;
  const { prior: addresses, receipts } = await reconcile(history, async rows => {
    requested = rows;
    return [{ hash: rows[0].hash, recovery_only: true }];
  });
  assert.deepEqual(requested, [signed]);
  assert.equal(receipts[0].verified[0].hash, signed.hash);
  assert.deepEqual(addresses, [entries[0].address]);
  prior.journal.pop();
  await assert.rejects(reconcile(history, async () => assert.fail('unchecked hash')), /outcome unknown/);
});

test('the keyless publisher refuses a changed proof before opening any database connection', async t => {
  const { publishDaily } = require('../scripts/publish-daily');
  const { env } = fixture(t);
  let connections = 0;
  t.mock.method(require('pg').Client.prototype, 'connect', async () => { connections++; });
  await assert.rejects(publishDaily({ ...env, DAILY_PROOF_SHA256: digest({}) }, [], { forged: true }),
    /proof/);
  assert.equal(connections, 0);
});
