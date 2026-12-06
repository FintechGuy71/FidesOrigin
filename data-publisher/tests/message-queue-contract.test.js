process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);
const { MessageQueue } = require('../dist/src/message-queue');

function redisFake() {
  return {
    calls: [],
    retryCounts: new Map(),
    async xGroupCreate(...args) { this.calls.push(['xGroupCreate', ...args]); },
    async xAck(...args) { this.calls.push(['xAck', ...args]); return 1; },
    async lPush(...args) { this.calls.push(['lPush', ...args]); return 1; },
    async lTrim(...args) { this.calls.push(['lTrim', ...args]); return true; },
    async del(...args) { this.calls.push(['del', ...args]); this.retryCounts.delete(args[0]); return 1; },
    async eval(_script, { keys }) {
      this.calls.push(['eval', keys[0]]);
      const count = (this.retryCounts.get(keys[0]) || 0) + 1;
      this.retryCounts.set(keys[0], count);
      return count;
    },
  };
}

describe('message queue reliability contract', () => {
  it('uses the shared stream and reads backlog', async () => {
    const redis = redisFake();
    const queue = new MessageQueue();
    queue.redis = redis;
    await queue.ensureConsumerGroup();
    expect(redis.calls[0]).toEqual([
      'xGroupCreate', 'fides:stream:risk_updates', 'fides:cg:publisher', '0', { MKSTREAM: true },
    ]);
  });

  it('acks successful processing exactly once', async () => {
    const redis = redisFake();
    const queue = new MessageQueue();
    queue.redis = redis;
    queue.onMessage('risk_update', async () => {});
    await queue.handleStreamMessage('1-1', {
      data: JSON.stringify({ type: 'risk_update', payload: {}, message_id: 'm1' }),
    });
    expect(redis.calls.filter(([name]) => name === 'xAck')).toHaveLength(1);
  });

  it('does not let an early handler success ACK a later failure', async () => {
    const redis = redisFake();
    const queue = new MessageQueue();
    queue.redis = redis;
    const calls = [];
    queue.onMessage('risk_update', async () => { calls.push('first'); });
    queue.onMessage('risk_update', async () => { calls.push('second'); throw new Error('failed'); });
    await queue.handleStreamMessage('1-2', {
      data: JSON.stringify({ type: 'risk_update', payload: {}, message_id: 'm1b' }),
    });
    expect(calls).toEqual(['first', 'second']);
    expect(redis.calls.filter(([name]) => name === 'xAck')).toHaveLength(0);
  });

  it('persists reclaimed attempts and sends exhausted work to DLQ', async () => {
    const redis = redisFake();
    const queue = new MessageQueue();
    queue.redis = redis;
    let attempts = 0;
    queue.onMessage('risk_update', async () => { attempts++; throw new Error('publish failed'); });
    const fields = {
      data: JSON.stringify({ type: 'risk_update', payload: {}, message_id: 'm2' }),
    };
    await queue.handleStreamMessage('2-1', fields);
    await queue.handleStreamMessage('2-1', fields, true);
    await queue.handleStreamMessage('2-1', fields, true);
    expect(attempts).toBe(3);
    expect(redis.calls.some(([name]) => name === 'lPush')).toBe(false);

    await queue.handleStreamMessage('2-1', fields, true);
    expect(attempts).toBe(3);
    expect(redis.calls.some(([name]) => name === 'lPush')).toBe(true);
    expect(redis.calls.filter(([name]) => name === 'xAck')).toHaveLength(1);
    expect(redis.retryCounts.size).toBe(0);
  });

  it('poison-acks non-object envelopes without logging payload data', async () => {
    const redis = redisFake();
    const queue = new MessageQueue();
    queue.redis = redis;
    await queue.handleStreamMessage('bad-1', { data: '[]' });
    expect(redis.calls.filter(([name]) => name === 'xAck')).toHaveLength(1);
  });

  it('serializes overlapping timer polls and records progress', async () => {
    const queue = new MessageQueue();
    queue.isRunning = true;
    queue.redis = { isOpen: true };
    queue.subscriberStartedAt = Date.now();
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    queue.pollStream = async () => {
      calls++;
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 20));
      active--;
    };
    await Promise.all([
      queue.pollSerialized(), queue.pollSerialized(), queue.pollSerialized(),
    ]);
    expect(calls).toBe(1);
    expect(maxActive).toBe(1);
    expect(queue.lastPollSuccess).toBeGreaterThan(0);
    expect(queue.isHealthy()).toBe(true);
  });

  it('reports unhealthy when polling has stopped making progress', () => {
    const queue = new MessageQueue();
    queue.isRunning = true;
    queue.redis = { isOpen: true };
    queue.subscriberStartedAt = Date.now() - 20000;
    queue.lastPollSuccess = Date.now() - 20000;
    queue.lastPollError = 'stalled';
    expect(queue.isHealthy()).toBe(false);
  });

  it('removes a stopped consumer only when it has no pending messages', async () => {
    const calls = [];
    const queue = new MessageQueue();
    queue.isRunning = true;
    queue.isPolling = false;
    queue.redis = {
      isOpen: true,
      async xPendingRange(...args) { calls.push(['xPendingRange', ...args]); return []; },
      async xGroupDelConsumer(...args) { calls.push(['xGroupDelConsumer', ...args]); return 1; },
    };
    await queue.stopSubscriber();
    const removal = calls.find(([name]) => name === 'xGroupDelConsumer');
    expect(removal).toBeDefined();
    expect(removal[1]).toBe('fides:stream:risk_updates');
    expect(removal[2]).toBe('fides:cg:publisher');
    expect(removal[3]).toMatch(/^consumer-/);
  });

  it('removes only idle zero-pending consumers and preserves active or pending work', async () => {
    const removed = [];
    const queue = new MessageQueue();
    queue.redis = {
      async xInfoConsumers() {
        return [
          { name: 'stale-safe', pending: 0, idle: 120000 },
          { name: 'stale-with-work', pending: 1, idle: 120000 },
          { name: 'active-other', pending: 0, idle: 1000 },
        ];
      },
      async xGroupDelConsumer(stream, group, name) { removed.push({ stream, group, name }); return 1; },
    };
    await queue.removeStaleConsumers();
    expect(removed).toHaveLength(1);
    expect(removed[0].name).toBe('stale-safe');
  });

  it('close waits for an in-flight poll before closing Redis', async () => {
    const queue = new MessageQueue();
    queue.isRunning = true;
    let finish;
    let quit = false;
    queue.redis = {
      isOpen: true,
      async quit() { quit = true; },
      async xPendingRange() { return []; },
      async xGroupDelConsumer() { return 1; },
    };
    queue.pollStream = () => new Promise(resolve => { finish = resolve; });
    const polling = queue.pollSerialized();
    const closing = queue.close();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(quit).toBe(false);
    finish();
    await Promise.all([polling, closing]);
    expect(quit).toBe(true);
  });
});


describe('message queue health timing', () => {
  it('does not mark a normal long chain transaction as stalled at ten seconds', () => {
    const queue = new MessageQueue();
    queue.isRunning = true;
    queue.isPolling = true;
    queue.redis = { isOpen: true };
    queue.subscriberStartedAt = Date.now() - 20000;
    queue.lastPollSuccess = Date.now() - 20000;
    expect(queue.isHealthy()).toBe(true);
    queue.lastPollSuccess = Date.now() - 181000;
    queue.subscriberStartedAt = queue.lastPollSuccess;
    expect(queue.isHealthy()).toBe(false);
  });
});
