process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { JobScheduler } = require('../dist/src/scheduler');

function makeMonitor(overrides) {
  return Object.assign(
    {
      recordSync: jest.fn(),
      recordPublish: jest.fn(),
      recordFailure: jest.fn(),
      recordGas: jest.fn(),
      setAddressesTotal: jest.fn(),
      setPendingUpdates: jest.fn(),
      setDataSourceDown: jest.fn(),
    },
    overrides || {}
  );
}

function makeScheduler(results, monitor) {
  const collector = { collectAll: jest.fn(async () => [{ address: '0x01' }]) };
  const processor = { process: () => [{ address: '0x01', riskScore: 10, tier: 1 }] };
  const publisher = {
    estimateGasCost: jest.fn(async () => ({ eth: '0.01' })),
    publish: jest.fn(async () => results),
  };
  return new JobScheduler(collector, processor, publisher, undefined, monitor);
}

describe('audit2026: fides_gas_used must be observed per confirmed transaction', () => {
  it('keeps only outstanding deferrals and pending writes, then clears the next empty round', async () => {
    const results = [
      { hash: '0xabc', status: 'success' },
      { hash: 'dryrun-0xdef', status: 'success' },
      { hash: 'skipped', status: 'skipped' },
      { hash: '', status: 'failed', queueOutcome: 'refused' },
      { hash: '', status: 'failed', queueOutcome: 'unknown' },
      { hash: 'deferred', status: 'skipped' },
      { hash: 'skipped-lock-failed', status: 'skipped' },
      { hash: 'skipped-backend-writing', status: 'skipped' },
      { hash: '0xpending', status: 'pending' },
    ];
    const monitor = makeMonitor();
    const profiles = results.map((_, i) => ({ address: '0x' + String(i + 1).padStart(40, '0') }));
    const collector = { collectAll: jest.fn().mockResolvedValueOnce(profiles).mockResolvedValue([]) };
    const publisher = { estimateGasCost: async () => ({ eth: '0' }), publish: async () => results };
    const scheduler = new JobScheduler(collector, { process: rows => rows }, publisher, undefined, monitor);

    expect(await scheduler.runFullSync()).toMatchObject({ status: 'failed', addressesUpdated: 1 });
    expect(monitor.recordFailure).toHaveBeenCalledWith(2);
    expect(monitor.setPendingUpdates).toHaveBeenCalledWith(9);
    expect(monitor.setPendingUpdates).toHaveBeenLastCalledWith(4);

    expect(await scheduler.runFullSync()).toMatchObject({ status: 'completed', addressesUpdated: 0 });
    expect(monitor.setPendingUpdates).toHaveBeenLastCalledWith(0);
  });

  it('does not retain an in-flight count when publication aborts', async () => {
    const monitor = makeMonitor();
    const scheduler = new JobScheduler(
      { collectAll: async () => [{ address: '0x01' }] },
      { process: rows => rows },
      { estimateGasCost: async () => ({ eth: '0' }), publish: async () => { throw Error('lease lost'); } },
      undefined, monitor
    );
    expect(await scheduler.runFullSync()).toMatchObject({ status: 'failed' });
    expect(monitor.setPendingUpdates).toHaveBeenLastCalledWith(0);
  });

  it.each(['failed', 'skipped'])('clears the previous gauge when the cluster lock is %s', async status => {
    const monitor = makeMonitor();
    const cluster = { acquireLock: async () => {
      if (status === 'failed') throw Error('redis unavailable');
      return false;
    } };
    const scheduler = new JobScheduler({}, {}, {}, cluster, monitor);
    expect(await scheduler.runFullSync()).toMatchObject({ status });
    expect(monitor.setPendingUpdates).toHaveBeenLastCalledWith(0);
  });

  it('observes only successful transactions that report positive gas', async () => {
    const results = [
      { hash: '0xa', status: 'success', gasUsed: BigInt(120000) },
      { hash: '0xb', status: 'success', gasUsed: BigInt(250000) },
      { hash: '0xc', status: 'skipped', gasUsed: BigInt(0) },
      { hash: '0xd', status: 'failed', gasUsed: BigInt(90000) },
      { hash: '0xe', status: 'success' },
      { hash: '0xf', status: 'success', gasUsed: BigInt(0) },
    ];
    const monitor = makeMonitor();
    const scheduler = makeScheduler(results, monitor);

    const job = await scheduler.runFullSync();

    expect(job.status).toBe('failed');
    expect(job.addressesUpdated).toBe(4);
    expect(monitor.recordSync).toHaveBeenCalledWith('full', 'failed', expect.any(Number));
    // Only 0xa and 0xb qualify: skipped/failed/zero-gas/missing-gas are excluded.
    expect(monitor.recordGas).toHaveBeenCalledTimes(2);
    expect(monitor.recordGas.mock.calls.map((c) => c[0])).toEqual([BigInt(120000), BigInt(250000)]);
    expect(monitor.recordPublish).toHaveBeenCalledWith(4);
    expect(monitor.recordFailure).toHaveBeenCalledWith(1);
  });

  it('does not throw when the monitor predates recordGas', async () => {
    const monitor = makeMonitor();
    delete monitor.recordGas;
    const results = [{ hash: '0xa', status: 'success', gasUsed: BigInt(120000) }];
    const scheduler = makeScheduler(results, monitor);

    const job = await scheduler.runFullSync();

    expect(job.status).toBe('completed');
    expect(monitor.recordPublish).toHaveBeenCalledWith(1);
  });

  it('does not count dry-run placeholders as real updates', async () => {
    const monitor = makeMonitor();
    const scheduler = makeScheduler([{ hash: 'dryrun-0x01', status: 'success' }], monitor);
    const job = await scheduler.runFullSync();
    expect(job.status).toBe('completed');
    expect(job.addressesUpdated).toBe(0);
    expect(monitor.recordPublish).not.toHaveBeenCalled();
  });

  it('keeps the sync alive when recordGas throws', async () => {
    const monitor = makeMonitor({
      recordGas: jest.fn(() => {
        throw new Error('metrics backend down');
      }),
    });
    const results = [
      { hash: '0xa', status: 'success', gasUsed: BigInt(120000) },
      { hash: '0xb', status: 'failed', error: 'reverted' },
    ];
    const scheduler = makeScheduler(results, monitor);

    const job = await scheduler.runFullSync();

    expect(job.status).toBe('failed');
    expect(job.errors).toEqual(['reverted']);
    // The counters are recorded before the gas loop, so a throwing gauge cannot lose them.
    expect(monitor.recordPublish).toHaveBeenCalledWith(1);
    expect(monitor.recordFailure).toHaveBeenCalledWith(1);
  });
});
