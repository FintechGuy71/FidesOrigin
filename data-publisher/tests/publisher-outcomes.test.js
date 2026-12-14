// Regression tests use in-memory fakes only. No wallet, network or timer.
jest.mock('../dist/src/config', () => ({
  config: {
    publisher: { dryRun: false, gasLimit: 300000, batchSize: 10, txInterval: 0 },
    fatf: { dryRun: false, gasLimit: 270000 },
  },
}));
jest.mock('../dist/src/kms-key-manager', () => ({ createKeyManager: jest.fn() }));
jest.mock('../dist/src/logger', () => ({
  info: jest.fn(), log: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn(),
}));
jest.mock('ethers', () => ({
  ...jest.requireActual('ethers'),
  JsonRpcProvider: jest.fn(),
  Contract: jest.fn(),
}));

const { FATFPublisher } = require('../dist/src/fatf-publisher');
const { FATFScheduler } = require('../dist/src/fatf-scheduler');
const { createKeyManager } = require('../dist/src/kms-key-manager');
const address = n => '0x' + n.toString(16).padStart(40, '0');
const record = (n) => ({ address: address(n), boostedTier: 'CRITICAL' });

function publisher(opts = {}) {
  const p = new FATFPublisher(opts);
  p.contract.getRiskProfile = jest.fn(async () => ({ lastUpdated: 0n }));
  p.contract.updateRiskProfile = Object.assign(jest.fn(async () => ({
    hash: 'mock', wait: jest.fn(async () => ({ status: 1 })),
  })), { staticCall: jest.fn() });
  p.provider.getFeeData = jest.fn(async () => ({}));
  return p;
}

const one = () => new Map([[address(1), record(1)]]);

test.each(['execution reverted', 'RPC unavailable'])('blocks a failed preflight (%s)', async reason => {
  const p = publisher();
  const update = p.contract.updateRiskProfile;
  update.staticCall.mockRejectedValueOnce(new Error(reason));
  const [result] = await p.publish(one());
  expect(result).toMatchObject({ status: 'failed', txHash: '' });
  expect(result.error).toContain('preflight failed at gas limit 270000');
  expect(p.provider.getFeeData).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

test('preflights identical arguments with a bounded gas limit', async () => {
  const p = publisher({ gasLimit: 400000 });
  const update = p.contract.updateRiskProfile;
  expect((await p.publish(one()))[0].status).toBe('success');
  expect(update.staticCall.mock.calls).toEqual(update.mock.calls);
  expect(update.mock.calls[0].at(-1)).toEqual({ gasLimit: 270000 });
  expect(update.staticCall.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0]);
});

test('a dry run requires neither signing nor RPC, even with a conflicting option', async () => {
  const { config } = require('../dist/src/config');
  config.fatf.dryRun = true;
  const p = publisher({ dryRun: false });
  config.fatf.dryRun = false;
  await p.initialize();
  expect((await p.publish(one()))[0].status).toBe('dry-run');
  expect(createKeyManager).not.toHaveBeenCalled();
  expect(p.contract.getRiskProfile).not.toHaveBeenCalled();
  expect(p.contract.updateRiskProfile.staticCall).not.toHaveBeenCalled();
  expect(p.contract.updateRiskProfile).not.toHaveBeenCalled();
});

async function run(statuses, rewrite = rows => rows) {
  const rows = statuses.map((status, i) => ({ address: address(i + 1), status }));
  const scheduler = new FATFScheduler({
    fatfCollector: { collectOnline: async () => [] },
    openSanctions: { collectCryptoAddresses: async () => [record(1)] },
    enricher: { enrich: () => new Map(rows.map((r, i) => [r.address, record(i + 1)])) },
    publisher: { publish: async () => rewrite(rows) },
  });
  return scheduler.runPipeline();
}

test('a batch with 117 failures and 10 skips is reported as failed', async () => {
  const report = await run([...Array(117).fill('failed'), ...Array(10).fill('skipped')]);
  expect(report).toMatchObject({ status: 'failed', published: 0, failed: 117, skipped: 10, simulated: 0 });
  expect(report.error).toContain('117');
});

test('separates confirmed, failed, skipped and simulated results', async () => {
  expect(await run(['success', 'failed', 'skipped', 'dry-run'])).toMatchObject({
    status: 'failed', published: 1, failed: 1, skipped: 1, simulated: 1,
  });
  expect(await run(['success'])).toMatchObject({ status: 'success', published: 1 });
  expect(await run(['dry-run'])).toMatchObject({ status: 'success', published: 0, simulated: 1 });
  expect(await run(['skipped'])).toMatchObject({ status: 'skipped', published: 0 });
});

test('incomplete, extra or duplicate results cannot be a successful weekly run', async () => {
  for (const rewrite of [r => r.slice(1), r => [...r, r[0]], r => [r[0], r[0]]]) {
    const report = await run(['success', 'success'], rewrite);
    expect(report.status).toBe('failed');
    expect(report.error).toContain('do not match');
  }
});
