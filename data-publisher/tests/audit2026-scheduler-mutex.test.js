process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { JobScheduler } = require('../dist/src/scheduler');

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('audit2026: local sync mutex must stay mutually exclusive', () => {
  it('does not start a queued sync while the released waiter is still running', async () => {
    let active = 0;
    let maxActive = 0;
    const gates = [];
    const collector = {
      collectAll: jest.fn(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => gates.push(resolve));
        active -= 1;
        return [];
      }),
    };
    const scheduler = new JobScheduler(collector, { process: () => [] }, {});

    const first = scheduler.runFullSync();
    await tick();
    expect(collector.collectAll).toHaveBeenCalledTimes(1);

    // The second sync has to wait for the local mutex.
    const second = scheduler.runIncrementalSync();
    await tick();
    expect(collector.collectAll).toHaveBeenCalledTimes(1);

    // Release the first sync: the lock is handed over to the waiter.
    gates.shift()();
    await tick();
    await tick();
    expect(collector.collectAll).toHaveBeenCalledTimes(2);

    // A third sync must NOT start while the waiter is still running.
    const third = scheduler.runFullSync();
    await tick();
    await tick();
    expect(collector.collectAll).toHaveBeenCalledTimes(2);

    gates.shift()();
    await tick();
    await tick();
    expect(collector.collectAll).toHaveBeenCalledTimes(3);

    gates.shift()();
    const results = await Promise.all([first, second, third]);
    expect(results.map((job) => job.status)).toEqual(['completed', 'completed', 'completed']);
    // Only one sync may run at a time on the same instance.
    expect(maxActive).toBe(1);
  });

  it('keeps the mutex usable after a job finished', async () => {
    const collector = { collectAll: jest.fn(async () => []) };
    const scheduler = new JobScheduler(collector, { process: () => [] }, {});

    const first = await scheduler.runFullSync();
    expect(first.status).toBe('completed');

    // A second job must be able to acquire the mutex immediately.
    const second = await Promise.race([
      scheduler.runIncrementalSync(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('mutex remained locked')), 200)
      ),
    ]);
    expect(second.status).toBe('completed');
  });
});
