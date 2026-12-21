'use strict';

jest.mock('../dist/src/config', () => ({
  config: {
    publisher: { riskRegistryAddress: '0x' + '11'.repeat(20), dryRun: false, chainId: 1, batchSize: 8, txInterval: 0, gasLimit: 200000 },
    cluster: { instanceId: 'fixture' }, fatf: { only: false },
  },
}));
jest.mock('../dist/src/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn(), debug: jest.fn() },
}));

const { encodeBytes32String: tag } = require('ethers');
const { ErrorReply } = require('redis');
const { BlockchainPublisher } = require('../dist/src/publisher');
const { testLock, enqueueGuard } = require('./publisher-guard-fixture');
const transactionHash = '0x' + 'ab'.repeat(32);
const { DataProcessor } = require('../dist/src/processor');
const { JobScheduler } = require('../dist/src/scheduler');
const { MessageQueue } = require('../dist/src/message-queue');
const { config } = require('../dist/src/config');

const address = '0x' + '22'.repeat(20);
const opaque = '0x' + 'ff'.repeat(32);

// Exercise the actual collector output -> processor -> scheduler -> publisher
// path. Only the input source, RPC, lock and Redis are local substitutes.
function fixture(input = {}, stored = {}) {
  const row = { address, source: 'Elliptic', riskScore: 80, tags: ['new'], isSanctioned: false, ...input };
  const chain = { score: 80, tier: 3, tags: [], sanctioned: false, ...stored };
  const redis = { ...enqueueGuard(), xAdd: jest.fn().mockResolvedValue('1-1'), zAdd: jest.fn().mockResolvedValue(1) };
  const queue = new MessageQueue();
  queue.redis = redis;
  const contract = {
    getRiskProfile: jest.fn(async () => [chain.score, chain.tier, [...chain.tags], 0, chain.sanctioned]),
    riskProfiles: jest.fn(async () => [chain.score, address, 0, chain.tier, 100, chain.sanctioned, true]),
    updateRiskProfile: jest.fn(async (_address, score, tier, tags, sanctioned) => ({
      hash: transactionHash,
      async wait() {
        Object.assign(chain, { score, tier, tags, sanctioned });
        return { status: 1, hash: transactionHash, gasUsed: 1n, blockNumber: 42 };
      },
    })),
  };
  const lockManager = testLock({
    isLocked: jest.fn().mockResolvedValue(false),
    acquireLock: jest.fn().mockResolvedValue('lease'),
    releaseLock: jest.fn().mockResolvedValue(true),
  });
  const publisher = Object.assign(Object.create(BlockchainPublisher.prototype), {
    isReady: true, lockEnabled: true, lockManager, contract, messageQueue: queue,
    provider: { getFeeData: async () => ({ gasPrice: 1n }) },
  });
  const collector = { collectAll: async () => [row], getCollectionErrors: () => ({}) };
  const scheduler = new JobScheduler(collector, new DataProcessor(), publisher);
  return { scheduler, publisher, collector, row, chain, lockManager, contract, redis };
}

it('rediscovers a tag-only refusal once and preserves all unrelated bytes32 fields', async () => {
  const prior = [tag('existing'), tag('country:IR'), tag('fatf-greylist'), tag('entity:Alice'), opaque];
  const { scheduler, chain, contract, lockManager, redis } = fixture(
    { tags: [' EXISTING ', 'new', 'NEW'] }, { tags: prior }
  );
  lockManager.isLocked.mockResolvedValueOnce(true);
  redis.xAdd.mockRejectedValueOnce(new ErrorReply('NOPERM XADD denied'));

  expect(await scheduler.runFullSync()).toMatchObject({ status: 'failed', addressesUpdated: 0 });
  expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'completed', addressesUpdated: 1 });
  expect(chain.tags).toEqual([...prior, tag('new')]);
  expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'completed', addressesUpdated: 0 });
  expect(contract.updateRiskProfile).toHaveBeenCalledTimes(1);
  expect(lockManager.releaseLock).toHaveBeenCalledWith('chain:write', 'lease');
});

it('keeps a tag-only dry run read-only even when the backend holds the lock', async () => {
  const { scheduler, contract, lockManager, redis } = fixture();
  lockManager.isLocked.mockResolvedValue(true);
  config.publisher.dryRun = true;
  try {
    expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'completed', addressesUpdated: 0 });
    expect(contract.getRiskProfile).toHaveBeenCalledWith(address);
    expect(contract.updateRiskProfile).not.toHaveBeenCalled();
    expect(lockManager.acquireLock).not.toHaveBeenCalled();
    expect(redis.xAdd).not.toHaveBeenCalled();
    expect(redis.zAdd).not.toHaveBeenCalled();
  } finally {
    config.publisher.dryRun = false;
  }
});

it.each([[80, 80], [85, 80], [86, 86]])(
  'honors the incremental threshold for score %i while adding a tag',
  async (score, expected) => {
    const { scheduler, chain } = fixture({ riskScore: score, tier: 3 }, { score: 80 });
    expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'completed', addressesUpdated: 1 });
    expect(chain).toMatchObject({ score: expected, tier: 3, tags: [tag('new')] });
  }
);

it('refuses to apply a stale tag-only update if the risk changed while waiting for the lock', async () => {
  const { scheduler, chain, lockManager, contract } = fixture();
  lockManager.acquireLock.mockImplementationOnce(async () => {
    chain.score = 90;
    return 'lease';
  });
  expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'failed', addressesUpdated: 0 });
  expect(contract.updateRiskProfile).not.toHaveBeenCalled();
  expect(chain.score).toBe(90);
});

it('keeps the tag-only restriction when the queue delivers the update later', async () => {
  const { scheduler, publisher, lockManager, redis, chain, contract } = fixture({ riskScore: 85 });
  lockManager.isLocked.mockResolvedValueOnce(true);
  await scheduler.runIncrementalSync();
  const queued = JSON.parse(redis.xAdd.mock.calls[0][2].data);
  expect(queued.payload).toMatchObject({ score: 80, tier: 'HIGH', tagsOnly: true, tags: ['new'] });

  let handler;
  publisher.messageQueue = { onMessage(_type, listener) { handler = listener; }, async startSubscriber() {} };
  await publisher.setupMessageQueueSubscriber();
  chain.score = 95;
  chain.tier = 4;
  await expect(handler(queued)).rejects.toThrow(/changed/i);
  expect(contract.updateRiskProfile).not.toHaveBeenCalled();
});

it.each([
  ['backend', {}],
  ['publisher-retry', { tags: [] }],
  ['publisher-retry', { isSanctioned: undefined }],
  ['publisher-retry', { score: 80.5 }],
  ['publisher-retry', { tagsOnly: 'yes' }],
])('rejects incomplete or misrouted tag-only instructions from %s (%j)', async (source, overrides) => {
  const { publisher, contract, lockManager } = fixture();
  let handler;
  publisher.messageQueue = { onMessage(_type, fn) { handler = fn; }, async startSubscriber() {} };
  await publisher.setupMessageQueueSubscriber();
  const payload = {
    address, chain: 'ethereum', score: 80, tier: 'HIGH', tagsOnly: true, tags: ['new'],
    isSanctioned: false, ...overrides,
  };
  await expect(handler({ source, payload })).rejects.toThrow(/invalid tag-only/i);
  expect(lockManager.acquireLock).not.toHaveBeenCalled();
  expect(contract.updateRiskProfile).not.toHaveBeenCalled();
});

it.each([
  [80, ['EXCHANGE', 'scam', ' SCAM ']],
  [85, [' scam ', 'exchange']],
  [80, []],
  [80, undefined],
])('skips an equivalent or incomplete feed at score %i with tags %p', async (riskScore, tags) => {
  const prior = [tag('SCAM'), tag('exchange'), tag('country:IR'), opaque];
  const { scheduler, contract, redis } = fixture({ riskScore, tags }, { tags: prior });
  expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'completed', addressesUpdated: 0 });
  expect(contract.updateRiskProfile).not.toHaveBeenCalled();
  expect(redis.xAdd).not.toHaveBeenCalled();
});

it.each(['runFullSync', 'runIncrementalSync'])(
  '%s keeps existing sanctions when a feed no longer supplies evidence', async run => {
    const prior = [tag('sanctioned'), tag('OFAC_SDN'), tag('fatf-greylist')];
    const { scheduler, contract, chain } = fixture(
      { isSanctioned: undefined }, { tags: prior, score: 100, tier: 4, sanctioned: true }
    );
    expect(await scheduler[run]()).toMatchObject({ status: 'failed', addressesUpdated: 0 });
    expect(chain).toMatchObject({ tags: prior, score: 100, tier: 4, sanctioned: true });
    expect(contract.updateRiskProfile).not.toHaveBeenCalled();
  }
);

it('checks the merged tag limit before submitting without evicting existing labels', async () => {
  const prior = Array.from({ length: 10 }, (_, i) => tag('existing-' + i));
  const { scheduler, contract, chain } = fixture({}, { tags: prior });
  expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'failed', addressesUpdated: 0 });
  expect(contract.updateRiskProfile).not.toHaveBeenCalled();
  expect(chain.tags).toEqual(prior);
});

it.each([['backend', 80], ['lease', 86]])(
  'does not enqueue a known overflow while waiting for the %s lock', async (lock, riskScore) => {
    const prior = Array.from({ length: 10 }, (_, i) => tag('old-' + i));
    const { scheduler, lockManager, redis, contract } = fixture({ riskScore }, { tags: prior });
    lockManager.isLocked.mockResolvedValue(lock === 'backend');
    lockManager.acquireLock.mockResolvedValue(null);
    const job = await scheduler.runIncrementalSync();
    expect(job).toMatchObject({ status: 'failed', addressesUpdated: 0 });
    expect(job.errors[0]).toMatch(/tag limit exceeded/i);
    expect(contract.getRiskProfile).toHaveBeenCalledTimes(1);
    expect(contract.updateRiskProfile).not.toHaveBeenCalled();
    expect(redis.xAdd).not.toHaveBeenCalled();
    expect(redis.zAdd).not.toHaveBeenCalled();
  }
);

it('defers a normalized ten-tag profile and leaves the final decision to the consumer', async () => {
  const prior = Array.from({ length: 9 }, (_, i) => tag('old-' + i));
  const { scheduler, lockManager, redis, contract } = fixture({ tags: ['OLD-1', 'new'] }, { tags: prior });
  lockManager.isLocked.mockResolvedValue(true);
  expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'completed', addressesUpdated: 0 });
  expect(redis.xAdd).toHaveBeenCalledTimes(1);
  expect(contract.updateRiskProfile).not.toHaveBeenCalled();
  expect(JSON.parse(redis.xAdd.mock.calls[0][2].data).payload).toMatchObject({
    tags: ['old-1', 'new'], tagsOnly: true,
  });
});

it.each([false, true])('rejects only an oversized input without publishing or queueing a partial list (locked=%s)', async locked => {
  const overLimit = Array.from({ length: 11 }, (_, i) => 'label-' + i);
  const { scheduler, contract, redis, lockManager, collector, row } = fixture({ tags: overLimit });
  const other = '0x' + '33'.repeat(20);
  collector.collectAll = async () => [row, { ...row, address: other, tags: ['ok'] }];
  lockManager.isLocked.mockResolvedValue(locked);
  const job = await scheduler.runIncrementalSync();
  expect(job).toMatchObject({ status: 'failed', addressesUpdated: locked ? 0 : 1 });
  expect(job.errors).toHaveLength(1);
  expect(job.errors[0]).toContain(address);
  if (locked) {
    expect(contract.updateRiskProfile).not.toHaveBeenCalled();
    expect(redis.xAdd).toHaveBeenCalledTimes(1);
    expect(JSON.parse(redis.xAdd.mock.calls[0][2].data).payload.address).toBe(other);
  } else {
    expect(contract.updateRiskProfile).toHaveBeenCalledTimes(1);
    expect(contract.updateRiskProfile.mock.calls[0][0]).toBe(other);
  }
});

it('counts distinct normalized labels before applying the contract limit', async () => {
  const prior = Array.from({ length: 9 }, (_, i) => tag('existing-' + i));
  const tags = [...Array(10).fill(' Existing-1 '), 'new'];
  const { scheduler, chain } = fixture({ tags }, { tags: prior });
  expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'completed', addressesUpdated: 1 });
  expect(chain.tags).toEqual([...prior, tag('new')]);
});

it.each([
  [80, 3, undefined, 0, false],
  [80, 3, ['0xabcd'], 0, false],
  [80, 3, [], 0, undefined],
  [NaN, 3, [], 0, false],
  [80, 3, [], null, false],
])('refuses incomplete chain evidence for score %p and tier %p', async (...tuple) => {
  const { scheduler, contract } = fixture();
  contract.getRiskProfile.mockResolvedValue(tuple);
  expect(await scheduler.runIncrementalSync()).toMatchObject({ status: 'failed', addressesUpdated: 0 });
  expect(contract.updateRiskProfile).not.toHaveBeenCalled();
});
