process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const { MonitorServer } = require('../dist/src/monitor');

describe('monitor background loop lifecycle', () => {
  it('deduplicates overlapping runs of the same task', async () => {
    const monitor = Object.create(MonitorServer.prototype);
    monitor.backgroundTaskInFlight = new Map();
    let finish;
    const task = jest.fn(() => new Promise(resolve => { finish = resolve; }));
    const first = monitor.runBackgroundTask('test', task);
    const second = monitor.runBackgroundTask('test', task);
    expect(second).toBe(first);
    await Promise.resolve();
    expect(task).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(monitor.backgroundTaskInFlight.size).toBe(0);
  });

  it('stop waits for in-flight work and then closes the server', async () => {
    const monitor = Object.create(MonitorServer.prototype);
    monitor.backgroundTimers = [];
    monitor.backgroundTaskInFlight = new Map();
    let finishTask;
    const task = monitor.runBackgroundTask('test', () => new Promise(resolve => { finishTask = resolve; }));
    const close = jest.fn(callback => callback());
    monitor.server = { close, closeIdleConnections: jest.fn(), closeAllConnections: jest.fn() };

    const stopping = monitor.stop();
    await new Promise(resolve => setImmediate(resolve));
    expect(close).not.toHaveBeenCalled();
    finishTask();
    await Promise.all([task, stopping]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(monitor.server).toBeUndefined();
  });
});
