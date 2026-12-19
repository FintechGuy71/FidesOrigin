// [Audit 2026-12-19] publish() reported a deferral even when the message queue
// refused the message. Three branches enqueue the profile for a later attempt
// and swallow the enqueue error:
//   1. the backend holds the chain write lock (whole batch),
//   2. the chain write lock cannot be acquired for one address,
//   3. the contract answered with the frequency-limit deferral.
// In all three the returned TxResult still said "queued for later" with status
// 'skipped', so the caller (src/scheduler.ts, scripts/batch-sync.ts) counted the
// update as deferred, the sync job stayed 'completed' and no failure metric was
// recorded — while the profile was neither written on chain nor queued. These
// tests assert that a refused enqueue is reported as a failure instead.
process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { BlockchainPublisher } = require('../dist/src/publisher');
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

const QUEUE_ERROR = 'redis: stream write failed';

describe('publisher reports a refused queue write as a failure', () => {
  const original = {
    dryRun: config.publisher.dryRun,
    chainId: config.publisher.chainId,
    txInterval: config.publisher.txInterval,
  };

  beforeEach(() => {
    config.publisher.dryRun = false;
    config.publisher.chainId = 11155111; // sepolia
    config.publisher.txInterval = 0; // keep the batch loop instant
  });

  afterEach(() => {
    config.publisher.dryRun = original.dryRun;
    config.publisher.chainId = original.chainId;
    config.publisher.txInterval = original.txInterval;
  });

  function publisherWith(lockManager, publishRiskUpdate, publishSingle) {
    const publisher = Object.create(BlockchainPublisher.prototype);
    publisher.isReady = true;
    publisher.lockEnabled = true;
    publisher.lockManager = lockManager;
    publisher.messageQueue = { publishRiskUpdate };
    publisher.publishSingle =
      publishSingle || jest.fn(async () => ({ hash: '0xabc', status: 'success' }));
    return publisher;
  }

  it('fails only the profiles the queue refused while the backend holds the chain write lock', async () => {
    const lockManager = { isLocked: jest.fn(async () => true), acquireLock: jest.fn() };
    const publishRiskUpdate = jest.fn(async (addr) => {
      if (addr === address(2)) throw new Error(QUEUE_ERROR);
      return '1-1';
    });
    const publisher = publisherWith(lockManager, publishRiskUpdate);

    const results = await publisher.publish([profile(1), profile(2)]);

    expect(results).toHaveLength(2);
    // The profile the queue accepted keeps the deferral result it always had.
    expect(results[0]).toEqual({
      hash: 'skipped-backend-writing',
      status: 'skipped',
      error: 'Backend is writing to chain, queued for later',
    });
    // The refused profile was neither written nor queued: it must be a failure.
    expect(results[1]).toMatchObject({ hash: '', status: 'failed' });
    expect(results[1].error).toContain('could not be queued');
    expect(results[1].error).toContain(QUEUE_ERROR);
    expect(publisher.publishSingle).not.toHaveBeenCalled();
    expect(lockManager.acquireLock).not.toHaveBeenCalled();
    // One refused profile must not stop the rest of the batch from being queued.
    expect(publishRiskUpdate).toHaveBeenCalledTimes(2);
  });

  it('fails a contended address whose requeue the queue refused', async () => {
    const lockManager = {
      isLocked: jest.fn(async () => false),
      acquireLock: jest.fn(async () => null),
      releaseLock: jest.fn(),
    };
    const publishRiskUpdate = jest.fn(async () => {
      throw new Error(QUEUE_ERROR);
    });
    const publisher = publisherWith(lockManager, publishRiskUpdate);

    const results = await publisher.publish([profile(1)]);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ hash: '', status: 'failed' });
    expect(results[0].error).toContain('chain write lock');
    expect(results[0].error).toContain('could not be requeued');
    expect(results[0].error).toContain(QUEUE_ERROR);
    expect(publisher.publishSingle).not.toHaveBeenCalled();
    expect(lockManager.releaseLock).not.toHaveBeenCalled();
    expect(publishRiskUpdate).toHaveBeenCalledTimes(1);
  });

  it('fails a contract frequency-limit deferral whose requeue the queue refused', async () => {
    const lockManager = {
      isLocked: jest.fn(async () => false),
      acquireLock: jest.fn(async () => 'token'),
      releaseLock: jest.fn(async () => true),
    };
    const publishRiskUpdate = jest.fn(async () => {
      throw new Error(QUEUE_ERROR);
    });
    const publishSingle = jest.fn(async () => {
      throw new DeferredUpdateError(
        `Contract rejected ${address(1)}: UpdateTooFrequent`,
        3_720_000
      );
    });
    const publisher = publisherWith(lockManager, publishRiskUpdate, publishSingle);

    const results = await publisher.publish([profile(1)]);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ hash: '', status: 'failed' });
    expect(results[0].error).toContain('UpdateTooFrequent');
    expect(results[0].error).toContain('could not be requeued');
    expect(results[0].error).toContain(QUEUE_ERROR);
    // The write lock is still released for the address that never wrote.
    expect(lockManager.releaseLock).toHaveBeenCalledWith('chain:write', 'token');
  });
});
