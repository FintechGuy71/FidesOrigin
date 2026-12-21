// [Audit 2026-12-19] publisher.ts called logger.warning(), a method the winston
// logger does not have. Every lock-contention branch therefore threw a
// TypeError instead of running its designed deferral behaviour: a batch blocked
// by the backend failed instead of being queued, a contended address failed
// instead of being requeued, and a queued single update failed into the dead
// letter queue instead of deferring. These tests assert the deferral outcomes.
process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { BlockchainPublisher, DistributedLockManager } = require('../dist/src/publisher');
const { testLock } = require('./publisher-guard-fixture');
const { DeferredUpdateError } = require('../dist/src/deferred');
const { config } = require('../dist/src/config');

const address = (n) => '0x' + n.toString(16).padStart(40, '0');
const profile = (n) => ({
  address: address(n),
  riskScore: 80,
  tier: 3, // RiskTier.HIGH
  tags: ['OFAC_SDN'],
  isSanctioned: true,
  source: 'audit-2026-12-19',
  confidence: 1,
  timestamp: 1700000000000,
});

describe('publisher lock contention deferral', () => {
  const original = { dryRun: config.publisher.dryRun, chainId: config.publisher.chainId };

  beforeEach(() => {
    config.publisher.dryRun = false;
    config.publisher.chainId = 11155111; // sepolia
  });

  afterEach(() => {
    config.publisher.dryRun = original.dryRun;
    config.publisher.chainId = original.chainId;
  });

  function publisherWith(lockManager) {
    const publisher = Object.create(BlockchainPublisher.prototype);
    publisher.isReady = true;
    publisher.lockEnabled = true;
    publisher.lockManager = testLock(lockManager);
    publisher.messageQueue = { publishRiskUpdate: jest.fn(async () => {}) };
    publisher.publishSingle = jest.fn(async () => ({ hash: '0xabc', status: 'success' }));
    return publisher;
  }

  it('gives up a blocking lock acquire once the wait budget is exhausted', async () => {
    const manager = new DistributedLockManager('redis://unused');
    manager.redis = { isOpen: true, set: jest.fn(async () => null) };

    await expect(manager.acquireLock('chain:write', 60, true, 0)).resolves.toBeNull();
  });

  it('queues the whole batch for later while the backend holds the chain write lock', async () => {
    const lockManager = { isLocked: jest.fn(async () => true), acquireLock: jest.fn() };
    const publisher = publisherWith(lockManager);

    const results = await publisher.publish([profile(1), profile(2)]);

    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result).toMatchObject({ hash: 'skipped-backend-writing', status: 'skipped' });
    }
    expect(publisher.publishSingle).not.toHaveBeenCalled();
    expect(lockManager.acquireLock).not.toHaveBeenCalled();
    expect(publisher.messageQueue.publishRiskUpdate).toHaveBeenCalledTimes(2);
    expect(publisher.messageQueue.publishRiskUpdate).toHaveBeenNthCalledWith(
      1,
      address(1),
      80,
      'HIGH',
      'sepolia',
      'publisher-retry',
      { messageId: expect.any(String), isSanctioned: true, tags: ['OFAC_SDN'] }
    );
    expect(publisher.messageQueue.publishRiskUpdate).toHaveBeenNthCalledWith(
      2,
      address(2),
      80,
      'HIGH',
      'sepolia',
      'publisher-retry',
      { messageId: expect.any(String), isSanctioned: true, tags: ['OFAC_SDN'] }
    );
  });

  it('defers an address whose chain write lock cannot be taken', async () => {
    const lockManager = {
      isLocked: jest.fn(async () => false),
      acquireLock: jest.fn(async () => null),
      releaseLock: jest.fn(),
    };
    const publisher = publisherWith(lockManager);

    const results = await publisher.publish([profile(1)]);

    expect(results).toEqual([
      { hash: 'skipped-lock-failed', status: 'skipped', error: expect.any(String) },
    ]);
    expect(publisher.publishSingle).not.toHaveBeenCalled();
    expect(lockManager.releaseLock).not.toHaveBeenCalled();
    expect(publisher.messageQueue.publishRiskUpdate).toHaveBeenCalledTimes(1);
    expect(publisher.messageQueue.publishRiskUpdate).toHaveBeenCalledWith(
      address(1),
      80,
      'HIGH',
      'sepolia',
      'publisher-retry',
      { messageId: expect.any(String), isSanctioned: true, tags: ['OFAC_SDN'], delayMs: 60000 }
    );
  });

  it('defers a queued single publish instead of failing it into the dead letter queue', async () => {
    const lockManager = { isLocked: jest.fn(async () => false), acquireLock: jest.fn(async () => null) };
    const publisher = publisherWith(lockManager);

    const error = await publisher.publishSingleWithLock(profile(1)).catch((e) => e);

    expect(error).toBeInstanceOf(DeferredUpdateError);
    expect(error.retryAfterMs).toBe(60000);
    expect(publisher.publishSingle).not.toHaveBeenCalled();
  });
});
