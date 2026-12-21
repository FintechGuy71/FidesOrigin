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
const { testLock, enqueueGuard } = require('./publisher-guard-fixture');
const { DeferredUpdateError } = require('../dist/src/deferred');
const { MessageQueue } = require('../dist/src/message-queue');
const { ErrorReply, SocketClosedUnexpectedlyError } = require('redis');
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
    publisher.lockManager = testLock(lockManager);
    publisher.messageQueue = { publishRiskUpdate };
    publisher.publishSingle =
      publishSingle || jest.fn(async () => ({ hash: '0xabc', status: 'success' }));
    return publisher;
  }

  it('fails only the profiles the queue refused while the backend holds the chain write lock', async () => {
    const lockManager = { isLocked: jest.fn(async () => true), acquireLock: jest.fn() };
    const publishRiskUpdate = jest.fn(async (addr) => {
      if (addr === address(2)) throw new ErrorReply(QUEUE_ERROR);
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
    expect(results[1]).toMatchObject({ hash: '', status: 'failed', queueOutcome: 'refused' });
    expect(results[1].error).toContain('could not be queued');
    expect(results[1].error).toContain(QUEUE_ERROR);
    expect(publisher.publishSingle).not.toHaveBeenCalled();
    expect(lockManager.acquireLock).not.toHaveBeenCalled();
    // One refused profile must not stop the rest of the batch from being queued.
    expect(publishRiskUpdate).toHaveBeenCalledTimes(2);
  });

  it.each([1, 2, 3].flatMap(index => [[index, 'unknown'], [index, 'refused']]))(
  'keeps every profile in order when XADD %i is %s', async (index, queueOutcome) => {
    const attempts = [];
    const publisher = Object.create(BlockchainPublisher.prototype);
    publisher.isReady = true;
    publisher.lockEnabled = true;
    publisher.lockManager = testLock({ isLocked: async () => true });
    publisher.messageQueue = new MessageQueue();
    publisher.messageQueue.redis = { ...enqueueGuard(),
      async xAdd(_stream, _id, { data }) {
        const { payload } = JSON.parse(data);
        attempts.push(payload.address);
        if (attempts.length === index) {
          if (queueOutcome === 'refused') throw new ErrorReply('NOPERM XADD denied');
          throw new SocketClosedUnexpectedlyError();
        }
        return '1-' + attempts.length;
      },
    };
    const results = await publisher.publish([profile(1), profile(2), profile(3)]);
    expect(attempts).toEqual([address(1), address(2), address(3)]);
    expect(results).toHaveLength(3);
    for (const [i, result] of results.entries()) {
      if (i !== index - 1) {
        expect(result.status).toBe('skipped');
      } else {
        expect(result).toMatchObject({ hash: '', status: 'failed', queueOutcome });
        expect(result.error).toContain(address(index));
        if (queueOutcome === 'refused') {
          expect(result.error).toMatch(/NOPERM.*no retry is scheduled/);
        } else {
          expect(result.error).toMatch(/unknown.*reconcile/i);
          expect(result.error).not.toMatch(/no retry is scheduled|queued for later/);
        }
      }
    }
  });

  it.each([0, 1])('counts a confirmed ZADD reply %i as a deferral', async reply => {
    const publisher = publisherWith({ isLocked: async () => false, acquireLock: async () => null });
    publisher.messageQueue = new MessageQueue();
    publisher.messageQueue.redis = { ...enqueueGuard(), zAdd: jest.fn().mockResolvedValue(reply) };
    const [result] = await publisher.publish([profile(1)]);
    expect(result).toMatchObject({ hash: 'skipped-lock-failed', status: 'skipped' });
    expect(publisher.messageQueue.redis.zAdd).toHaveBeenCalledTimes(1);
  });

  it.each([null, undefined, 'disconnected', new Error('response lost')])(
    'does not replay a delayed update with an uncertain receipt (%p)', async error => {
      const publishRiskUpdate = jest.fn().mockRejectedValue(error);
      const publisher = publisherWith({
        isLocked: async () => false, acquireLock: async () => null,
      }, publishRiskUpdate);
      const [result] = await publisher.publish([profile(1)]);
      expect(result).toMatchObject({ status: 'failed', queueOutcome: 'unknown' });
      expect(result.error).toMatch(/unknown.*reconcile/i);
      expect(result.error).not.toMatch(/no retry is scheduled|undefined/);
      expect(publishRiskUpdate).toHaveBeenCalledTimes(1);
    }
  );

  it.each([['xAdd', null], ['xAdd', ''], ['xAdd', 'bad-id'], ['zAdd', null], ['zAdd', 2]])(
    'does not report a deferral without a valid %s reply (%p)', async (command, reply) => {
      const publisher = publisherWith({
        isLocked: async () => command === 'xAdd',
        acquireLock: async () => null,
      });
      publisher.messageQueue = new MessageQueue();
      const write = jest.fn().mockResolvedValue(reply);
      publisher.messageQueue.redis = { ...enqueueGuard(), [command]: write };
      const [result] = await publisher.publish([profile(1)]);
      expect(result).toMatchObject({ hash: '', status: 'failed', queueOutcome: 'unknown' });
      expect(write).toHaveBeenCalledTimes(1);
    }
  );

  it('fails a contended address whose requeue the queue refused', async () => {
    const lockManager = {
      isLocked: jest.fn(async () => false),
      acquireLock: jest.fn(async () => null),
      releaseLock: jest.fn(),
    };
    const publishRiskUpdate = jest.fn(async () => {
      throw new ErrorReply(QUEUE_ERROR);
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

  it('never promises a retry when Redis refuses a real frequency-window deferral', async () => {
    const publisher = Object.create(BlockchainPublisher.prototype);
    const redis = { ...enqueueGuard(), zAdd: jest.fn().mockRejectedValue(new ErrorReply('NOPERM ZADD denied')) };
    publisher.messageQueue = new MessageQueue();
    publisher.messageQueue.redis = redis;
    publisher.isReady = true;
    publisher.lockEnabled = true;
    publisher.lockManager = testLock({
      isLocked: async () => false,
      acquireLock: async () => 'lease',
      releaseLock: jest.fn().mockResolvedValue(true),
    });
    publisher.contract = {
      getRiskProfile: async () => [50, 2, [], Math.floor(Date.now() / 1000), false],
      updateRiskProfile: jest.fn(),
    };

    const [result] = await publisher.publish([profile(1)]);

    expect(result).toMatchObject({ status: 'failed', hash: '' });
    expect(result.error).toMatch(/frequency window/);
    expect(result.error).toMatch(/no retry is scheduled/);
    expect(result.error).not.toMatch(/retrying in|will retry/);
    expect(redis.zAdd).toHaveBeenCalledTimes(1);
    expect(publisher.contract.updateRiskProfile).not.toHaveBeenCalled();
    expect(publisher.lockManager.releaseLock).toHaveBeenCalledWith('chain:write', 'lease');
  });

  it('fails a contract frequency-limit deferral whose requeue the queue refused', async () => {
    const lockManager = {
      isLocked: jest.fn(async () => false),
      acquireLock: jest.fn(async () => 'token'),
      releaseLock: jest.fn(async () => true),
    };
    const publishRiskUpdate = jest.fn(async () => {
      throw new ErrorReply(QUEUE_ERROR);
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
