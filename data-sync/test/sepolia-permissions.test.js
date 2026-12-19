'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Interface, ZeroAddress, ZeroHash, encodeBytes32String, id, Transaction, Wallet } = require('ethers');
const { checkContext, makePlan } = require('../src/sepoliaPermissions');
const backend = require('../scripts/push-to-backend-db');
const owner = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
const risk = '0x953f985f38f94d6159c0600d1f15D543895cE896';
const merkle = '0x31A034efbe22eDc1a78ceb37F52BA869D869c33B';
const config = { chainId: 11155111, riskRegistryAddress: risk, merkleRegistryAddress: merkle };
const env = {
  GITHUB_ACTIONS: 'true',
  DAILY_CRON: '17 7 * * *',
  DRY_RUN: 'false', CREATED_AT: '2026-12-18T07:17:00Z',
  GITHUB_RUN_ID: '304', GITHUB_SHA: 'b'.repeat(40),
  GITHUB_REPOSITORY: 'FintechGuy71/FidesOrigin',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF:
    'FintechGuy71/FidesOrigin/.github/workflows/daily-sanctions-sync.yml@refs/heads/main',
  GITHUB_EVENT_NAME: 'schedule',
  GITHUB_RUN_ATTEMPT: '1',
};

const claim = {
  chain: 'sepolia', run_id: '304', day: '2026-12-18', status: 'started',
  started_at: new Date('2026-12-18T07:18:00Z'), finished_at: null, version: null,
  stamp: new Date('2026-12-18T07:19:00Z'),
};
test.beforeEach(t => {
  t.mock.method(backend, 'withBackend', read => read({ query: async () => ({ rows: [claim] }) }));
});

test('only the first main workflow attempt on Sepolia may use the original operator', () => {
  checkContext(env, config, owner);
  for (const cron of ['17 7 * * *', '17 8 * * *', '17 9 * * *', '17 10 * * *',
    '17 11 * * *', '17 12 * * *', '17 13 * * *', '17 14 * * *']) {
    checkContext({ ...env, DAILY_CRON: cron }, config, owner.toLowerCase());
  }
  for (const changes of [
    { GITHUB_ACTIONS: 'false' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch', MANUAL_LIVE: 'true' },
    { DAILY_CRON: undefined },
    { DAILY_CRON: '17 7 * * * ' },
    { DAILY_CRON: '17 3 * * 1' },
    { GITHUB_REPOSITORY: 'fork/repo' },
    { GITHUB_REF: 'refs/heads/topic' },
    { GITHUB_WORKFLOW_REF: 'another' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_RUN_ATTEMPT: '2' },
  ]) {
    assert.throws(() => checkContext({ ...env, ...changes }, config, owner));
  }
  for (const changes of [
    { chainId: 1 },
    { riskRegistryAddress: merkle },
    { merkleRegistryAddress: risk },
  ]) {
    assert.throws(() => checkContext(env, { ...config, ...changes }, owner));
  }
  assert.throws(() => checkContext(env, config, ZeroAddress));
});

const abi = new Interface([
  'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
  'function updateRiskProfile(address,uint8,uint8,bytes32[],bool)',
  'function updateMerkleRootFromOracle(bytes32)',
  'function grantRole(bytes32,address)',
]);
const root = id('reviewed tree');
const account = '0x' + '1'.repeat(40);
const removed = '0x' + '2'.repeat(40);
const entries = [{ address: account, riskScore: 100, tier: 4, source: 'OFAC_SDN_ADVANCED' }];
const batch = {
  to: risk,
  data: abi.encodeFunctionData('batchUpdateRiskProfiles', [
    [account],
    [100],
    [4],
    [true],
    [['OFAC_SDN_ADVANCED', 'sanctioned'].map(encodeBytes32String)],
  ]),
};
const publish = { to: merkle, data: abi.encodeFunctionData('updateMerkleRootFromOracle', [root]) };
const delist = {
  to: risk,
  data: abi.encodeFunctionData('updateRiskProfile', [removed, 0, 0, [], false]),
};

test('only canonical data from this run is eligible, including individually approved removals', () => {
  const plan = makePlan(entries, root);
  assert.equal(plan.check(batch), 'profiles');
  assert.equal(plan.check(publish), 'merkle');
  assert.throws(() => plan.check(delist));
  plan.allowRemoval(removed);
  assert.equal(plan.check(delist), 'delist');
  assert.throws(() => plan.allowRemoval(account));
  assert.throws(() => makePlan(entries, ZeroHash));
  for (const request of [
    { ...batch, to: merkle },
    { ...publish, to: risk },
    { ...batch, value: 1n },
    { ...batch, data: batch.data + '00' },
    { ...batch, authorizationList: [] },
    { ...batch, chainId: 1 },
    { ...batch, nonce: 0 },
    { ...batch, data: batch.data.replace('1'.repeat(40), '2'.repeat(40)) },
    { ...batch, data: batch.data.replace('64'.padStart(64, '0'), '63'.padStart(64, '0')) },
    { ...publish, data: abi.encodeFunctionData('updateMerkleRootFromOracle', [id('other')]) },
    { to: risk, data: abi.encodeFunctionData('grantRole', [ZeroHash, removed]) },
    { ...delist, data: abi.encodeFunctionData('updateRiskProfile', [removed, 80, 3, [], false]) },
    { to: owner, data: '0x', value: 1n },
  ])
    assert.throws(() => plan.check(request), 'unexpected approval');
});

const { createDailyRunner } = require('../src/sepoliaPermissions');

function mockOperator(overrides = {}) {
  const wallet = Wallet.createRandom();
  const sent = [],
    recorded = [],
    calls = [];
  const provider = {
    async getBlock(tag) {
      assert.equal(tag, 'latest');
      return { timestamp: 10000 };
    },
    async getNetwork() {
      return { chainId: 11155111n };
    },
    async getTransactionCount() {
      return 5;
    },
    async getFeeData() {
      return { maxFeePerGas: 3000000n, maxPriorityFeePerGas: 2n };
    },
    async estimateGas() {
      return 95000n;
    },
    async call(tx) {
      calls.push(tx);
      return '0x';
    },
    async broadcastTransaction(raw) {
      const tx = Transaction.from(raw);
      assert.equal(recorded.at(-1)?.phase, 'signed');
      assert.equal(recorded.at(-1)?.hash, tx.hash, 'hash already durable before RPC');
      sent.push(tx);
      return tx;
    },
    ...overrides,
  };
  const signer = {
    provider,
    async getAddress() {
      return owner;
    },
    async signTransaction(tx) {
      return wallet.signTransaction({ ...tx, from: undefined });
    },
  };
  const record = (row) => recorded.push(row);
  return { signer, sent, calls, recorded, record };
}

test('a lost shared lock between simulation and signature stops the run without an intent', async () => {
  const op = mockOperator();
  const p = await createDailyRunner(op.signer, env, config, op.record, async () => {
    assert.equal(op.calls.length, 1);
    throw Error('lost lock');
  });
  p.setPlan(entries, root);
  await assert.rejects(p.runner.sendTransaction(publish), /lock/);
  await assert.rejects(p.runner.sendTransaction(publish), /stopped/);
  assert.deepEqual(op.sent, []);
  assert.deepEqual(op.recorded, []);
});

test('a settled or expired claim stops signing or broadcast and cannot be retried', async t => {
  t.mock.getter(Transaction.prototype, 'from', () => owner);
  for (const phase of ['intent', 'signed']) {
    const op = mockOperator();
    let signatures = 0;
    const sign = op.signer.signTransaction;
    op.signer.signTransaction = tx => { signatures++; return sign(tx); };
    backend.withBackend.mock.mockImplementation(read => read({
      async query() {
        if (op.recorded.at(-1)?.phase !== phase) return { rows: [claim] };
        const change = phase === 'intent'
          ? { status: 'failed', finished_at: claim.stamp }
          : { stamp: new Date('2026-12-19T00:00:00Z') };
        return { rows: [{ ...claim, ...change }] };
      },
    }));
    const p = await createDailyRunner(op.signer, env, config, op.record, async () => {});
    p.setPlan(entries, root);
    await assert.rejects(p.runner.sendTransaction(publish), { code: 'SEPOLIA_POLICY' });
    await assert.rejects(p.runner.sendTransaction(publish), /stopped/);
    assert.equal(signatures, phase === 'intent' ? 0 : 1);
    assert.equal(op.recorded.at(-1).phase, phase);
    assert.equal(op.sent.length, 0);
  }
});

test('the actual ethers contract runner simulates a zero-value plan, records a public hash and refuses replay', async t => {
  t.mock.getter(Transaction.prototype, 'from', () => owner);
  const { Contract } = require('ethers');
  const op = mockOperator();
  const p = await createDailyRunner(op.signer, env, config, op.record, async () => {});
  await assert.rejects(p.runner.sendTransaction(batch), /no plan/);
  p.setPlan(entries, root);
  const contract = new Contract(merkle, abi, p.runner);
  const tx = await contract.updateMerkleRootFromOracle(root, { gasLimit: 100000n });
  assert.equal(tx.hash, op.sent[0].hash);
  assert.equal(op.sent.length, 1);
  assert.equal(op.sent[0].value, 0n);
  assert.equal(op.sent[0].chainId, 11155111n);
  assert.equal(op.calls[0].data, publish.data);
  assert.equal(op.recorded[0].kind, 'merkle');
  assert.equal(op.recorded[0].phase, 'intent');
  assert.equal(op.recorded[1].hash, tx.hash);
  assert.deepEqual(op.recorded.map(row => row.phase), ['intent', 'signed', 'submitted']);
  await assert.rejects(p.runner.sendTransaction(publish));
  await assert.rejects(p.runner.signMessage('not allowed'));
  assert.equal(op.sent.length, 1);
});

test('wrong network, stale nonce, high fees or failed simulation never reach broadcast', async () => {
  for (const bad of [
    { getNetwork: async () => ({ chainId: 1n }) },
    { getTransactionCount: async (_, tag) => (tag === 'pending' ? 6 : 5) },
    { getFeeData: async () => ({ maxFeePerGas: 1000000001n, maxPriorityFeePerGas: 2n }) },
    {
      call: async () => {
        throw new Error('reverted');
      },
    },
  ]) {
    const op = mockOperator(bad);
    const p = await createDailyRunner(op.signer, env, config, op.record, async () => {});
    p.setPlan(entries, root);
    await assert.rejects(p.runner.sendTransaction({ ...batch, gasLimit: 12000000n }));
    assert.equal(op.sent.length, 0);
  }
});

test('an uncertain submission stops the run without exposing a transport error or retrying', async t => {
  t.mock.getter(Transaction.prototype, 'from', () => owner);
  const op = mockOperator();
  op.signer.provider.broadcastTransaction = async raw => {
    op.sent.push(Transaction.from(raw).hash);
    throw new Error('internal error details');
  };
  const p = await createDailyRunner(op.signer, env, config, op.record, async () => {});
  p.setPlan(entries, root);
  await assert.rejects(p.runner.sendTransaction(batch), /broadcast outcome unknown/);
  await assert.rejects(p.runner.sendTransaction(publish), /stopped/);
  assert.equal(op.sent.length, 1);
  assert.equal(op.recorded.length, 2);
  assert.equal(op.recorded[0].nonce, 5);
  assert.equal(op.recorded[1].hash, op.sent[0]);
  assert.equal(op.recorded[1].phase, 'signed');
  assert.ok(!JSON.stringify(op.recorded).includes('serialized'));
});

test('a receipt wait timeout must never resubmit a batch', async () => {
  const { writeBatchWithRetry, normalizeTarget } = require('../src/chainProfileSync');
  let calls = 0;
  const contract = {
    async batchUpdateRiskProfiles() {
      calls++;
      return {
        hash: id('pending'),
        async wait() {
          throw new Error('timeout');
        },
      };
    },
  };
  contract.batchUpdateRiskProfiles.estimateGas = async () => 11000000n;
  const result = await writeBatchWithRetry(
    contract,
    [{ entry: entries[0], target: normalizeTarget(entries[0]) }],
    { retry: { attempts: 3, baseDelayMs: 1, maxDelayMs: 1 } }
  );
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.hash, id('pending'));
});

const { syncProfilesToChain } = require('../src/chainProfileSync');
const { checkSources } = require('../src/sepoliaPermissions');
test('production profiles stop on a failed read or the first missing receipt', async () => {
  let submitted = 0;
  const contract = {
    async getRiskProfile() {
      throw Error('network down');
    },
    async batchUpdateRiskProfiles() {
      submitted++;
      return {
        hash: id('submitted'),
        wait: async () => {
          throw Error('unknown outcome');
        },
      };
    },
  };
  contract.batchUpdateRiskProfiles.estimateGas = async () => 100000n;
  const opts = { failClosed: true, batchSize: 1, verifyWrite: false };
  await assert.rejects(syncProfilesToChain(contract, entries, opts), /read/);
  assert.equal(submitted, 0);
  contract.getRiskProfile = async () => ({});
  const result = await syncProfilesToChain(
    contract,
    [...entries, { ...entries[0], address: removed }],
    opts
  );
  assert.equal(submitted, 1);
  assert.equal(result.ok, false);
});

test('sanctions sources must pass completeness checks before publishing, scam data stays separate', () => {
  const ok = { consistencyOk: true, accepted: 123 };
  const sources = { ofac: ok, hmt: ok, openSanctions: ok, scamSniffer: { consistencyOk: false } };
  checkSources(sources);
  for (const name of ['ofac', 'hmt', 'openSanctions']) {
    assert.throws(() => checkSources({ ...sources, [name]: { consistencyOk: false } }));
    assert.throws(() => checkSources({ ...sources, [name]: undefined }));
  }
});

test('live batches cannot retry a lost RPC response or copy provider data into logs', async () => {
  const { writeBatchWithRetry, normalizeTarget } = require('../src/chainProfileSync');
  const output = [];
  let writes = 0;
  const contract = {
    async batchUpdateRiskProfiles() {
      writes++;
      throw Error('untrusted-provider-body');
    },
  };
  contract.batchUpdateRiskProfiles.estimateGas = async () => 100000n;
  const result = await writeBatchWithRetry(contract,
    [{ entry: entries[0], target: normalizeTarget(entries[0]) }],
    { failClosed: true, retry: { attempts: 3, baseDelayMs: 1, maxDelayMs: 1 }, onLog: msg => output.push(msg) });
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 1);
  assert.equal(writes, 1);
  assert.doesNotMatch(JSON.stringify({ output, result }), /untrusted-provider-body/);
});

test('daily root and removal errors never forward the provider body', async t => {
  const { DailySyncService } = require('../scripts/daily-sync');
  const output = [];
  t.mock.method(console, 'error', msg => output.push(msg));
  const service = new DailySyncService();
  const fail = async () => { throw Error('untrusted-provider-body'); };
  service.wallet = {};
  service.permissions = {};
  service.merkleContract = { merkleRoot: fail };
  service.contract = { getSanctionedAddresses: fail };
  service.primarySourceOk = service.hmtSourceOk = service.openSanctionsOk = true;
  const result = await service.syncMerkleRoot({ root: id('test') });
  assert.ok(result.error);
  assert.equal((await service.syncDelisted(entries, false)).reason, 'read-failed');
  assert.doesNotMatch(JSON.stringify({ output, result }), /untrusted-provider-body/);
});

test('a failed delisting stops further submissions and never clears backend data', async t => {
  t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
  const { DailySyncService } = require('../scripts/daily-sync');
  const service = new DailySyncService();
  service.wallet = {};
  service.permissions = { allowRemoval() {} };
  service.primarySourceOk = service.hmtSourceOk = service.openSanctionsOk = true;
  let calls = 0;
  service.contract = {
    async getSanctionedAddresses() {
      return [account, removed, '0x' + '3'.repeat(40)];
    },
    async getRiskProfile() {
      return [0, 0, [], 0];
    },
    async updateRiskProfile() {
      calls++;
      throw Error('unknown outcome');
    },
  };
  const result = await service.syncDelisted(entries, false);
  assert.equal(result.ok, false);
  assert.deepEqual(result.addresses, []);
  assert.equal(calls, 1);
});

test('the maximum fee for every operation counts toward the same budget', async t => {
  t.mock.getter(Transaction.prototype, 'from', () => owner);
  const targets = [1, 2, 3, 4].map((n) => ({
    ...entries[0],
    address: '0x' + String(n).repeat(40),
  }));
  const op = mockOperator({
    getFeeData: async () => ({ maxFeePerGas: 1000000000n, maxPriorityFeePerGas: 2n }),
  });
  const p = await createDailyRunner(op.signer, env, config, op.record, async () => {});
  p.setPlan(targets, root);
  await assert.rejects(p.runner.sendTransaction({ ...publish, gasLimit: 1000001n }), /gas limit/);
  await assert.rejects(p.runner.sendTransaction({ ...batch, gasLimit: 16000001n }), /gas limit/);
  for (const t of targets.slice(0, 3)) {
    await p.runner.sendTransaction({
      ...batch,
      data: batch.data.replace(account.slice(2), t.address.slice(2)),
      gasLimit: 16000000n,
    });
  }
  await assert.rejects(
    p.runner.sendTransaction({
      ...batch,
      data: batch.data.replace(account.slice(2), targets[3].address.slice(2)),
      gasLimit: 2000001n,
    }),
    /budget/
  );
  assert.equal(op.sent.length, 3);
});

test('production batches require complete events before the next submission', async () => {
  const { writeBatchWithRetry, normalizeTarget } = require('../src/chainProfileSync');
  const contract = {
    async batchUpdateRiskProfiles() {
      return {
        hash: id('batch'),
        wait: async () => ({ hash: id('batch'), status: 1, blockNumber: 1, gasUsed: 1n, logs: [] }),
      };
    },
  };
  contract.batchUpdateRiskProfiles.estimateGas = async () => 100000n;
  const result = await writeBatchWithRetry(
    contract,
    [{ entry: entries[0], target: normalizeTarget(entries[0]) }],
    { failClosed: true }
  );
  assert.equal(result.ok, false);
  assert.equal(result.hash, id('batch'));
  assert.equal(result.attempts, 1);
});

test('a signed call waits for durable acknowledgement and a fresh lease before posting', async t => {
  t.mock.getter(Transaction.prototype, 'from', () => owner);
  for (const failure of ['journal', 'lease', 'payload']) {
    const op = mockOperator();
    const originalSign = op.signer.signTransaction;
    if (failure === 'payload') {
      op.signer.signTransaction = tx => originalSign({ ...tx, nonce: tx.nonce + 1 });
    }
    const p = await createDailyRunner(op.signer, env, config, async row => {
      await Promise.resolve();
      if (failure === 'journal' && row.phase === 'signed') throw Error('write failed');
      op.record(row);
    }, async () => {
      if (failure === 'lease' && op.recorded.at(-1)?.phase === 'signed') throw Error('lock lost');
    });
    p.setPlan(entries, root);
    await assert.rejects(p.runner.sendTransaction(publish), /before broadcast/);
    await assert.rejects(p.runner.sendTransaction(publish), /stopped/);
    assert.equal(op.sent.length, 0);
  }
});

test('a wallet signing for a different account cannot broadcast a valid-looking call', async () => {
  const op = mockOperator();
  const p = await createDailyRunner(op.signer, env, config, op.record, async () => {});
  p.setPlan(entries, root);
  await assert.rejects(p.runner.sendTransaction(publish), /before broadcast/);
  assert.equal(op.sent.length, 0);
  assert.deepEqual(op.recorded.map(row => row.phase), ['intent']);
});

test('a complete daily plan that exceeds the shared fee cap fails before the first signature', async () => {
  const { estimatePlan } = require('../src/sepoliaPermissions');
  const op = mockOperator({
    estimateGas: async () => 12000000n,
    getFeeData: async () => ({ maxFeePerGas: 1000000000n, maxPriorityFeePerGas: 1n }),
  });
  const rows = [1, 2, 3, 4].map(n => ({ ...entries[0], address: '0x' + String(n).repeat(40) }));
  const manifest = { root, changed: rows.map(row => row.address), removed: [], repair: [] };
  const initial = new Map(rows.map(row => [row.address, { exists: false, lastUpdated: 0 }]));
  await assert.rejects(estimatePlan(op.signer.provider, manifest, root, rows, initial, 1), /budget/);
  assert.deepEqual(op.sent, []);
  assert.deepEqual(op.recorded, []);
});

test('the prepared call set binds the current nonce, exact input and original signing scope', async t => {
  const { estimatePlan } = require('../src/sepoliaPermissions');
  const op = mockOperator();
  const manifest = { root, changed: [account], removed: [removed], repair: [] };
  const initial = new Map([[account, { exists: false, lastUpdated: 0 }]]);
  const calls = await estimatePlan(op.signer.provider, manifest, id('previous'), entries, initial, 50);
  assert.deepEqual(calls.map(call => [call.kind, call.nonce]), [['profiles', 5], ['merkle', 6], ['delist', 7]]);
  t.mock.getter(Transaction.prototype, 'from', () => owner);
  const p = await createDailyRunner(op.signer, env, config, op.record, async () => {});
  p.setPlan(entries, root, new Map(), calls);
  await assert.rejects(p.runner.sendTransaction(publish), /planned call/);
  assert.equal(op.recorded.length, 0);
  await p.runner.sendTransaction(batch);
  assert.equal(op.sent.length, 1);
  await assert.rejects(p.runner.sendTransaction(publish), /nonce/);
  assert.equal(op.sent.length, 1);
});

test('cooldown in the last changed batch stops the entire plan using chain time before estimating gas', async () => {
  const { estimatePlan } = require('../src/sepoliaPermissions');
  const rows = [...entries, { ...entries[0], address: removed }];
  const manifest = { root, changed: [account, removed], removed: [], repair: [] };
  let estimates = 0;
  const op = mockOperator({ estimateGas: async () => { estimates++; return 90000n; } });
  const initial = new Map([[account, { exists: false, lastUpdated: 0 }]]);
  const plan = () => estimatePlan(op.signer.provider, manifest, root, rows, initial, 1);
  await assert.rejects(plan(), /profile timestamp/);
  initial.set(removed, { exists: true, lastUpdated: 6401 });
  await assert.rejects(plan(), /cooldown/);
  assert.equal(estimates, 0);
  assert.deepEqual(op.recorded, []);
  initial.get(removed).lastUpdated = 6400;
  assert.equal((await plan()).length, 2);
  op.signer.provider.getBlock = async () => null;
  await assert.rejects(plan(), /chain timestamp/);
});
