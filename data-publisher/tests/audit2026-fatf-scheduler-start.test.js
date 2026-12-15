process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);
process.env.FATF_ENABLED = 'true';
process.env.FATF_DRY_RUN = 'true';
process.env.CHAIN_ID = '11155111';

const mockStart = jest.fn();
const mockStop = jest.fn();
const mockCreateTask = jest.fn(() => ({ start: mockStart, stop: mockStop }));
const mockValidate = jest.fn(() => true);

jest.mock('node-cron', () => ({
  __esModule: true,
  default: {
    validate: mockValidate,
    createTask: mockCreateTask,
    schedule: jest.fn(() => ({ start: mockStart, stop: mockStop })),
  },
}));

const { FATFScheduler } = require('../dist/src/fatf-scheduler');
const { config } = require('../dist/src/config');

const stubs = () => ({
  fatfCollector: { collectOnline: jest.fn() },
  openSanctions: { collectCryptoAddresses: jest.fn() },
  enricher: { enrich: jest.fn() },
});

describe('audit2026: FATF weekly cron must actually be scheduled', () => {
  beforeEach(() => {
    mockStart.mockClear();
    mockStop.mockClear();
    mockCreateTask.mockClear();
  });

  it('calls start() on the task returned by createTask()', () => {
    const scheduler = new FATFScheduler(stubs());

    scheduler.start();

    // node-cron v4 的 createTask() 只构造任务；不调用 start() 时每周任务永不触发，
    // 而日志仍会打印 "FATFScheduler: started"（假就绪信号）。
    expect(mockCreateTask).toHaveBeenCalledTimes(1);
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  it('does not schedule live Sepolia FATF jobs in a regular queue publisher', () => {
    const previous = config.fatf.dryRun;
    try {
      config.fatf.dryRun = false;
      new FATFScheduler(stubs()).start();
      expect(mockCreateTask).not.toHaveBeenCalled();
    } finally {
      config.fatf.dryRun = previous;
    }
  });

  it('stops the very same task instance', async () => {
    const scheduler = new FATFScheduler(stubs());

    scheduler.start();
    await scheduler.stop();

    expect(mockStop).toHaveBeenCalledTimes(1);
  });

  it('does not create a second task when start() is called twice', () => {
    const scheduler = new FATFScheduler(stubs());

    scheduler.start();
    scheduler.start();

    expect(mockCreateTask).toHaveBeenCalledTimes(1);
    expect(mockStart).toHaveBeenCalledTimes(1);
  });
});
