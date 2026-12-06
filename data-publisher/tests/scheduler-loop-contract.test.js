process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { JobScheduler } = require('../dist/src/scheduler');
const { ClusterCoordinator } = require('../dist/src/cluster-coordinator');

function schedulerFixture(cluster) {
  const collector = { collectAll: jest.fn(async () => []) };
  const processor = { process: jest.fn(() => []) };
  const publisher = {};
  return { scheduler: new JobScheduler(collector, processor, publisher, cluster), collector };
}

describe('scheduler loop failure safety', () => {
  it('releases the local mutex when distributed lock acquisition throws', async () => {
    const cluster = {
      acquireLock: jest.fn()
        .mockRejectedValueOnce(new Error('Redis unavailable'))
        .mockResolvedValueOnce(false),
      releaseLock: jest.fn(async () => {}),
    };
    const { scheduler } = schedulerFixture(cluster);

    const first = await scheduler.runFullSync();
    expect(first.status).toBe('failed');
    expect(first.errors[0]).toContain('Redis unavailable');

    const second = await Promise.race([
      scheduler.runIncrementalSync(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('mutex remained locked')), 100)),
    ]);
    expect(second.status).toBe('skipped');
    expect(cluster.acquireLock).toHaveBeenCalledTimes(2);
  });

  it('releases a successfully acquired cluster lock on an empty result', async () => {
    const cluster = {
      acquireLock: jest.fn(async () => true),
      releaseLock: jest.fn(async () => {}),
    };
    const { scheduler } = schedulerFixture(cluster);
    const job = await scheduler.runFullSync();
    expect(job.status).toBe('completed');
    expect(cluster.releaseLock).toHaveBeenCalledWith('sync:full');
  });
});

describe('cluster lock loop ownership', () => {
  function coordinator() {
    const instance = new ClusterCoordinator({
      enabled: true,
      redisUrl: 'redis://localhost:6379',
      lockPrefix: 'test:loop',
      lockTtl: 3000,
      instanceId: 'node-a',
      heartbeatInterval: 1000,
    });
    return instance;
  }

  it('uses a unique token and atomic exact-token renewal', async () => {
    jest.useFakeTimers();
    const instance = coordinator();
    const calls = [];
    instance.client = {
      set: jest.fn(async () => 'OK'),
      eval: jest.fn(async (...args) => { calls.push(args); return 1; }),
    };
    expect(await instance.acquireLock('sync:full')).toBe(true);
    const token = instance.lockTokens.get('sync:full');
    expect(token).toMatch(/^node-a:[0-9a-f-]{36}$/);

    await jest.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(1);
    expect(calls[0][1].arguments[0]).toBe(token);
    await instance.releaseLock('sync:full');
    expect(instance.lockTokens.size).toBe(0);
    jest.useRealTimers();
  });

  it('does not renew or release a lock after ownership is lost', async () => {
    jest.useFakeTimers();
    const instance = coordinator();
    instance.client = {
      set: jest.fn(async () => 'OK'),
      eval: jest.fn(async () => 0),
    };
    await instance.acquireLock('sync:full');
    await jest.advanceTimersByTimeAsync(1000);
    expect(instance.lockTokens.size).toBe(0);
    const calls = instance.client.eval.mock.calls.length;
    await instance.releaseLock('sync:full');
    expect(instance.client.eval.mock.calls.length).toBe(calls);
    jest.useRealTimers();
  });

  it('writes heartbeat immediately and never overlaps a slow heartbeat', async () => {
    jest.useFakeTimers();
    const instance = coordinator();
    let resolveFirst;
    const set = jest.fn()
      .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
      .mockResolvedValue('OK');
    instance.client = { set };
    instance.startHeartbeat();
    expect(set).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(5000);
    expect(set).toHaveBeenCalledTimes(1);
    resolveFirst('OK');
    await Promise.resolve();
    await jest.advanceTimersByTimeAsync(1000);
    expect(set).toHaveBeenCalledTimes(2);
    instance.stopHeartbeat();
    jest.useRealTimers();
  });

  it('returns no partition when this instance has no active heartbeat', async () => {
    const instance = coordinator();
    instance.client = {
      async *scanIterator() { yield 'test:loop:heartbeat:node-b'; },
      mGet: jest.fn(async () => [Date.now().toString()]),
    };
    expect(await instance.getAddressPartition(['a', 'b'])).toEqual([]);
  });
});


describe('scheduler graceful stop', () => {
  it('waits for the active job before releasing shutdown', async () => {
    let finishCollection;
    const collector = {
      collectAll: jest.fn(() => new Promise(resolve => { finishCollection = resolve; })),
    };
    const scheduler = new JobScheduler(collector, {}, {});
    const running = scheduler.runFullSync();
    await new Promise(resolve => setImmediate(resolve));
    let stopped = false;
    const stopping = scheduler.stop().then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve));
    expect(stopped).toBe(false);
    finishCollection([]);
    expect((await running).status).toBe('completed');
    await stopping;
    expect(stopped).toBe(true);
  });
});
