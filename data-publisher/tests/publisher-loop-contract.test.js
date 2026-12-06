process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { BlockchainPublisher } = require('../dist/src/publisher');

afterEach(() => {
  jest.useRealTimers();
});

describe('publisher queue loop contract', () => {
  async function setup() {
    const queue = {
      handler: null,
      started: 0,
      onMessage(type, handler) {
        expect(type).toBe('risk_update');
        this.handler = handler;
      },
      async startSubscriber() { this.started++; },
    };
    const publisher = Object.create(BlockchainPublisher.prototype);
    publisher.messageQueue = queue;
    publisher.publishSingleWithLock = jest.fn(async () => ({ status: 'success', hash: '0xabc' }));
    await publisher.setupMessageQueueSubscriber();
    return { publisher, handler: queue.handler };
  }

  it('acks publisher completion notifications without another chain write', async () => {
    const { publisher, handler } = await setup();
    await handler({
      type: 'risk_update',
      source: 'publisher',
      payload: { address: '0x' + '11'.repeat(20), score: 80, tier: 'HIGH' },
    });
    expect(publisher.publishSingleWithLock).not.toHaveBeenCalled();
  });

  it('processes a valid backend command once', async () => {
    const { publisher, handler } = await setup();
    await handler({
      type: 'risk_update',
      source: 'backend',
      message_id: 'm1',
      payload: { address: '0x' + '11'.repeat(20), score: 80.4, tier: 'HIGH' },
    });
    expect(publisher.publishSingleWithLock).toHaveBeenCalledTimes(1);
    expect(publisher.publishSingleWithLock.mock.calls[0][0].riskScore).toBe(80);
  });

  it.each([
    { address: 'not-an-address', score: 80, tier: 'HIGH' },
    { address: '0x' + '11'.repeat(20), score: Number.NaN, tier: 'HIGH' },
    { address: '0x' + '11'.repeat(20), score: 101, tier: 'HIGH' },
    { address: '0x' + '11'.repeat(20), score: 80, tier: 'NOT_A_TIER' },
  ])('rejects malformed command without a chain write: %p', async payload => {
    const { publisher, handler } = await setup();
    await expect(handler({
      type: 'risk_update', source: 'backend', message_id: 'bad', payload,
    })).rejects.toThrow();
    expect(publisher.publishSingleWithLock).not.toHaveBeenCalled();
  });
});


describe('publisher lifecycle loops', () => {
  it('renews short TTL locks and wrong tokens cannot stop the watchdog', async () => {
    jest.useFakeTimers();
    const { DistributedLockManager } = require('../dist/src/publisher');
    const manager = new DistributedLockManager('redis://unused');
    const redis = {
      isOpen: true,
      value: null,
      set: jest.fn(async (_key, value) => { redis.value = value; return 'OK'; }),
      eval: jest.fn(async (_script, options) => {
        if (options.arguments[0] !== redis.value) return 0;
        if (_script.includes('redis.call("del"')) redis.value = null;
        return 1;
      }),
      quit: jest.fn(async () => { redis.isOpen = false; }),
    };
    manager.redis = redis;
    const token = await manager.acquireLock('chain:write', 1, false);
    expect(token).toContain('-');
    expect(await manager.releaseLock('chain:write', 'wrong-token')).toBe(false);
    expect(manager.watchdogTimers.has('chain:write')).toBe(true);

    await jest.advanceTimersByTimeAsync(333);
    expect(redis.eval).toHaveBeenCalled();
    expect(redis.eval.mock.calls.some(([, options]) => options.arguments[0] === token)).toBe(true);
    expect(await manager.releaseLock('chain:write', token)).toBe(true);
    expect(manager.watchdogTimers.size).toBe(0);
    await manager.close();
    jest.useRealTimers();
  });

  it('deferred count reporting deduplicates starts and close waits for in-flight work', async () => {
    let finish;
    const deferredCount = jest.fn(() => new Promise(resolve => { finish = resolve; }));
    const publisher = Object.create(BlockchainPublisher.prototype);
    publisher.riskOracle = { deferredCount, target: '0x1' };
    publisher.deferredCountReporting = false;
    publisher.deferredCountTimer = null;
    publisher.deferredCountPoll = null;
    publisher.lockManager = { close: jest.fn(async () => {}) };
    publisher.messageQueue = { close: jest.fn(async () => {}) };
    const monitor = { setOracleDeferredCount: jest.fn() };

    publisher.startDeferredCountReporting(monitor);
    publisher.startDeferredCountReporting(monitor);
    expect(deferredCount).toHaveBeenCalledTimes(1);
    const closing = publisher.close();
    await new Promise(resolve => setImmediate(resolve));
    expect(publisher.lockManager.close).not.toHaveBeenCalled();
    finish(2n);
    await closing;
    expect(monitor.setOracleDeferredCount).toHaveBeenCalledWith(2);
    expect(publisher.lockManager.close).toHaveBeenCalledTimes(1);
    expect(publisher.messageQueue.close).toHaveBeenCalledTimes(1);
    expect(publisher.deferredCountTimer).toBeNull();
  });
});
