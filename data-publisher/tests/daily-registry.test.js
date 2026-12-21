const { encodeBytes32String: tag, getIcapAddress } = require('ethers');

const registry = require('../../packages/config/deployments.json').networks.sepolia.current.RiskRegistry;
const other = '0x0000000000000000000000000000000000000001';
const mockPublisherConfig = {};
const mockTasks = [];
const mockRunBatch = jest.fn();
const mockError = jest.fn();
let mockCollector, mockPublisher;

jest.mock('../dist/src/config', () => ({
  config: {
    publisher: mockPublisherConfig, cluster: { instanceId: 'fixture' },
    scheduler: { fullSync: '0 2 * * *', incrementalSync: '0 */4 * * *' },
  },
}));
jest.mock('../dist/src/logger', () => ({
  __esModule: true, default: { info: jest.fn(), error: mockError, warn: jest.fn() },
}));
jest.mock('../dist/src/batch-collector', () => ({ runBatchSync: mockRunBatch }));
jest.mock('../dist/src/collector', () => ({ DataCollector: jest.fn(() => mockCollector) }));
jest.mock('../dist/src/publisher', () => ({ BlockchainPublisher: jest.fn(() => mockPublisher) }));
jest.mock('node-cron', () => ({
  __esModule: true,
  default: {
    validate: () => true,
    createTask: (_rule, action) => {
      mockTasks.push(action);
      return { start: jest.fn(), stop: jest.fn() };
    },
  },
}));

const { BatchScheduler } = require('../dist/src/batch-scheduler');
const { JobScheduler } = require('../dist/src/scheduler');
const { DataProcessor } = require('../dist/src/processor');

beforeEach(() => {
  jest.clearAllMocks();
  mockTasks.length = 0;
  Object.assign(mockPublisherConfig, { chainId: 11155111, riskRegistryAddress: registry, dryRun: false });
  mockRunBatch.mockResolvedValue({ published: 0, failed: 0 });
});

test.each([registry, registry.toLowerCase(), registry.slice(2), getIcapAddress(registry), '0xinvalid'])(
  'automatic OFAC batch refuses reserved or invalid Sepolia target %s',
  async riskRegistryAddress => {
    mockPublisherConfig.riskRegistryAddress = riskRegistryAddress;
    new BatchScheduler().start();
    await mockTasks[0]();
    expect(mockRunBatch).not.toHaveBeenCalled();
    expect(mockError).toHaveBeenCalled();
  }
);

test.each([
  [{ chainId: 1 }, {}],
  [{ riskRegistryAddress: other }, {}],
  [{ dryRun: true }, {}],
  [{}, { dryRun: true }],
])('allows a different target or an effective preview %j %j', async (config, options) => {
  Object.assign(mockPublisherConfig, config);
  new BatchScheduler(undefined, options).start();
  await mockTasks[0]();
  expect(mockRunBatch).toHaveBeenCalledWith(options);
});

test('an explicit live batch option cannot override the automatic registry protection', async () => {
  mockPublisherConfig.dryRun = true;
  new BatchScheduler(undefined, { dryRun: false }).start();
  await mockTasks[0]();
  expect(mockRunBatch).not.toHaveBeenCalled();
});

const row = (digit, source) => ({
  address: '0x' + digit.repeat(40), riskScore: 100, isSanctioned: true, source,
});
const listings = [row('1', 'OFAC-SDN'), row('2', 'OpenSanctions'), row('2', 'Elliptic')];
const independent = row('3', 'Elliptic');

function fixture(records) {
  const collector = { collectAll: async () => records, getCollectionErrors: () => ({}) };
  const publisher = {
    initialize: jest.fn(),
    getOnChainData: async () => new Map(),
    estimateGasCost: jest.fn(async () => ({ eth: 1 })),
    publish: jest.fn(async profiles => profiles.map(() => ({ status: 'success', hash: 'synthetic' }))),
  };
  return { collector, publisher, scheduler: new JobScheduler(collector, new DataProcessor(), publisher) };
}

test.each([0, 1])('scheduled sync %i cannot enqueue a daily profile or issue an empty write', async tick => {
  const { scheduler, publisher } = fixture(listings);
  scheduler.start();
  await mockTasks[tick]();
  expect(publisher.publish).not.toHaveBeenCalled();
  expect(publisher.estimateGasCost).not.toHaveBeenCalled();
  expect(scheduler.getJobs()[0].errors.join(' ')).toMatch(/daily workflow/);
});

test.each([0, 1])('scheduled sync %i keeps other addresses and excludes a merged daily profile', async tick => {
  const { scheduler, publisher } = fixture([...listings, independent]);
  scheduler.start();
  await mockTasks[tick]();
  expect(publisher.publish).toHaveBeenCalledTimes(1);
  expect(publisher.publish.mock.calls[0][0]).toEqual([expect.objectContaining(independent)]);
});

test('direct callers of full and incremental sync keep their existing behavior', async () => {
  const { scheduler, publisher } = fixture(listings);
  await scheduler.runFullSync();
  await scheduler.runIncrementalSync();
  expect(publisher.publish).toHaveBeenCalledTimes(2);
  for (const [batch] of publisher.publish.mock.calls) expect(batch).toHaveLength(2);
});

test.each([{ dryRun: true }, { chainId: 1 }, { riskRegistryAddress: other }])(
  'the scheduler keeps its full batch for %j', async config => {
    Object.assign(mockPublisherConfig, config);
    const { scheduler, publisher } = fixture(listings);
    scheduler.start();
    for (const run of mockTasks) await run();
    expect(publisher.publish).toHaveBeenCalledTimes(2);
    for (const [batch] of publisher.publish.mock.calls) expect(batch).toHaveLength(2);
  }
);

async function runOneShot(records, snapshots = new Map(), results) {
  ({ collector: mockCollector, publisher: mockPublisher } = fixture(records));
  mockPublisher.getOnChainData = async () => snapshots;
  if (results) mockPublisher.publish.mockResolvedValueOnce(results);
  const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
  try {
    jest.isolateModules(() => require('../dist/scripts/batch-sync'));
    await new Promise(resolve => setImmediate(resolve));
    expect(exit).toHaveBeenCalledTimes(1);
    return exit.mock.calls[0][0];
  } finally {
    exit.mockRestore();
  }
}

test('Kubernetes one-shot refuses an all-daily job before starting the signer and queue', async () => {
  expect(await runOneShot(listings)).toBe(1);
  expect(mockPublisher.initialize).not.toHaveBeenCalled();
  expect(mockPublisher.publish).not.toHaveBeenCalled();
  expect(mockError).toHaveBeenCalled();
});

test('Kubernetes one-shot still publishes independent profiles on the same registry', async () => {
  expect(await runOneShot([...listings, independent])).toBe(0);
  expect(mockPublisher.initialize).toHaveBeenCalledTimes(1);
  expect(mockPublisher.publish).toHaveBeenCalledWith([expect.objectContaining(independent)]);
});

test('one-shot selects missing tags and retains its exact score policy', async () => {
  const entries = ['4', '5', '6'].map(digit => ({
    ...row(digit, 'Elliptic'), riskScore: 80, isSanctioned: false, tags: ['exchange'],
  }));
  const snapshots = new Map(entries.map(({ address }, i) => [address, {
    score: i === 1 ? 81 : 80, tier: 3, sanctioned: false, timestamp: 10,
    tagsBytes32: i === 0 ? [tag('country:IR')] : [tag('EXCHANGE'), tag('other')],
  }]));
  expect(await runOneShot(entries, snapshots)).toBe(0);
  expect(mockPublisher.publish).toHaveBeenCalledWith([
    expect.objectContaining({ address: entries[0].address, tagsOnly: true }),
    expect.objectContaining({ address: entries[1].address, riskScore: 80 }),
  ]);
  expect(mockPublisher.publish.mock.calls[0][0][1].tagsOnly).toBeUndefined();
});

test('one-shot does not publish an equivalent tag set or remove labels owned elsewhere', async () => {
  const snapshots = new Map([[independent.address, {
    score: 100, tier: 4, sanctioned: true, timestamp: 10,
    tagsBytes32: [tag('sanctioned'), tag('fatf-blacklist'), tag(' EXCHANGE ')],
  }]]);
  expect(await runOneShot([{ ...independent, tags: ['exchange', 'EXCHANGE'] }], snapshots)).toBe(0);
  expect(mockPublisher.publish).not.toHaveBeenCalled();
});

test.each([
  { status: 'failed', hash: '', queueOutcome: 'refused' },
  { status: 'failed', hash: '', queueOutcome: 'unknown' },
  { status: 'skipped', hash: 'deferred' },
])('one-shot returns non-zero for an unconfirmed tag update (%j)', async result => {
  const snapshots = new Map([[independent.address, {
    score: 100, tier: 4, sanctioned: true, timestamp: 10, tagsBytes32: [tag('sanctioned')],
  }]]);
  const entry = { ...independent, tags: ['new'] };
  expect(await runOneShot([entry], snapshots, [result])).toBe(1);
  expect(mockPublisher.publish).toHaveBeenCalledTimes(1);
  expect(mockPublisher.publish).toHaveBeenCalledWith([expect.objectContaining({ tagsOnly: true })]);
});

test.each([{ dryRun: true }, { chainId: 1 }, { riskRegistryAddress: other }])(
  'Kubernetes one-shot preserves existing behavior for %j', async config => {
    Object.assign(mockPublisherConfig, config);
    expect(await runOneShot(listings)).toBe(0);
    expect(mockPublisher.publish.mock.calls[0][0]).toHaveLength(2);
  }
);
