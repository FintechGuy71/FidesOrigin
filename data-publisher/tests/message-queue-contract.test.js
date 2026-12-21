process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);
const { MessageQueue } = require('../dist/src/message-queue');
const { DeferredUpdateError } = require('../dist/src/deferred');
const { ErrorReply } = require('redis');

function redisFake() {
  return {
    calls: [],
    retryCounts: new Map(),
    async xGroupCreate(...args) { this.calls.push(['xGroupCreate', ...args]); },
    async xAck(...args) { this.calls.push(['xAck', ...args]); return 1; },
    async lPush(...args) { this.calls.push(['lPush', ...args]); return 1; },
    async lTrim(...args) { this.calls.push(['lTrim', ...args]); return true; },
    async del(keys) {
      this.calls.push(['del', keys]);
      for (const key of [keys].flat()) this.retryCounts.delete(key);
      return 1;
    },
    async set(key, value, options) {
      this.calls.push(['set', key, value, options]);
      if (options.XX && !this.retryCounts.has(key)) return null;
      this.retryCounts.set(key, value);
      return 'OK';
    },
    async eval(_script, { keys, arguments: args }) {
      this.calls.push(['eval', keys[0]]);
      if (keys[1] === 'fides:mq:dlq') {
        this.calls.push(['lPush', keys[1], args[3]], ['lTrim', keys[1], 0, 999]);
        this.calls.push(['xAck', keys[0], args[0], args[2]]);
        return 1;
      }
      const held = this.retryCounts.get(keys[1]);
      if (held && held !== 'spent') return held;
      const count = (this.retryCounts.get(keys[0]) || 0) + 1;
      this.retryCounts.set(keys[0], count);
      if (keys[1]) this.retryCounts.set(keys[1], count);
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

  it.each(['success', 'lost reply', 'invalid reply', 'not owned', 'refused', 'unknown'])(
    'hands an owned delivery to the deferred queue without replay (%s)', async outcome => {
      const queue = new MessageQueue();
      const streamId = '2-8';
      const envelope = { type: 'risk_update', payload: { tags: ['watch'] }, message_id: 'delivery-8' };
      const redis = redisFake();
      const deferred = [];
      let pending = true;
      redis.zAdd = jest.fn(async (_key, { value }) => {
        deferred.push(value);
        throw Error('lost reply');
      });
      redis.eval = jest.fn(async (_script, { arguments: args }) => {
        if (outcome === 'not owned') return 0;
        if (outcome === 'refused') throw new ErrorReply('NOPERM XACK denied');
        if (outcome === 'unknown') throw Error('connection down');
        if (!pending) return 1;
        deferred.push(args[4]);
        pending = false;
        if (outcome === 'lost reply') throw Error('lost reply');
        return outcome === 'invalid reply' ? null : 1;
      });
      queue.redis = redis;
      const handler = jest.fn().mockRejectedValue(new DeferredUpdateError('waiting', 60000));
      queue.onMessage('risk_update', handler);
      await queue.handleStreamMessage(streamId, { data: JSON.stringify(envelope) });
      const moved = ['success', 'lost reply', 'invalid reply'].includes(outcome);
      const uncertain = ['lost reply', 'invalid reply', 'unknown'].includes(outcome);
      expect(pending).toBe(!moved);
      expect(deferred).toEqual(moved ? [JSON.stringify(envelope)] : []);
      expect(redis.zAdd).not.toHaveBeenCalled();
      expect(redis.eval).toHaveBeenCalledTimes(uncertain ? 2 : 1);
      const [transfer, params] = redis.eval.mock.calls[0];
      expect(params.keys).toEqual(['fides:stream:risk_updates', 'fides:mq:deferred']);
      expect(params.arguments).toEqual([
        'fides:cg:publisher', expect.stringMatching(/^consumer-/), streamId,
        expect.stringMatching(/^\d+$/), JSON.stringify(envelope),
      ]);
      if (uncertain) {
        const [verification, proof] = redis.eval.mock.calls[1];
        expect(proof).toEqual(params);
        expect(verification).not.toBe(transfer);
        expect(verification).not.toMatch(/ZADD|XACK/i);
      }
      expect(handler).toHaveBeenCalledTimes(1);
      expect(redis.calls.filter(([name]) => ['xAck', 'lPush'].includes(name))).toEqual([]);
      expect(redis.calls.some(([name]) => name === 'del')).toBe(moved);
    }
  );

  it('does not append a deferred message twice after a lost Redis reply', async () => {
    jest.useFakeTimers();
    const queue = new MessageQueue();
    const deferred = ['serialized-message'];
    const delivered = [];
    const redis = Object.assign(redisFake(), {
      xInfoConsumers: async () => [],
      xReadGroup: async () => null,
      xAutoClaim: async () => ({ messages: [] }),
      zRangeByScore: async () => [...deferred],
      async xAdd(_key, _id, { data }) {
        delivered.push(data);
        throw Error('lost reply');
      },
      zRem: async () => deferred.pop(),
      // The Redis boundary exposes just one reply for a server-side move.
      eval: jest.fn(async () => {
        if (!deferred.length) return 0;
        delivered.push(deferred.shift());
        throw Error('lost reply');
      }),
    });
    queue.redis = redis;
    try {
      await queue.startSubscriber();
      await jest.advanceTimersByTimeAsync(10000);
      expect(delivered).toEqual(['serialized-message']);
      expect(redis.eval).toHaveBeenCalledTimes(2);
      expect(redis.eval.mock.calls[0][1]).toEqual({
        keys: ['fides:mq:deferred', 'fides:stream:risk_updates'],
        arguments: [expect.any(String), '50', '10000'],
      });
    } finally {
      await queue.stopSubscriber();
      jest.useRealTimers();
    }
  });

  it.each([new Error('counter unavailable'), null, false, '1', 0, -1, 1.5, NaN, Infinity, 2 ** 53])(
    'keeps a valid message pending through an unavailable or invalid reclaim counter (%p)',
    async reply => {
      jest.useFakeTimers();
      const queue = new MessageQueue();
      const redis = redisFake();
      const delivery = { id: '5-1', message: { data: JSON.stringify({
        type: 'risk_update', payload: { score: 90 }, message_id: 'retry-1', source: 'publisher-retry',
      }) } };
      const delivered = () => redis.calls.some(([name]) => name === 'xAck');
      const count = jest.fn(redis.eval.bind(redis)).mockImplementationOnce(async () => {
        if (reply instanceof Error) throw reply;
        return reply;
      });
      const transfer = jest.fn().mockRejectedValue(new ErrorReply('NOPERM ZADD denied'));
      let pending = false;
      Object.assign(redis, {
        xInfoConsumers: async () => [],
        xReadGroup: jest.fn().mockImplementationOnce(async () => {
          pending = true;
          return [{ messages: [delivery] }];
        }),
        xAutoClaim: async () => ({ messages: pending && !delivered() ? [delivery] : [] }),
        eval: (lua, args) => args.keys[0] === 'fides:stream:risk_updates'
          ? transfer(lua, args) : count(lua, args),
      });
      queue.redis = redis;
      const handler = jest.fn().mockRejectedValueOnce(new DeferredUpdateError('lock busy', 60000));
      queue.onMessage('risk_update', handler);
      try {
        await queue.startSubscriber();
        await jest.advanceTimersByTimeAsync(2000);
        expect(transfer).toHaveBeenCalledTimes(1);
        expect(count).toHaveBeenCalledTimes(1);
        expect(handler).toHaveBeenCalledTimes(1);
        expect(redis.calls.filter(([name]) => ['xAck', 'del', 'lPush'].includes(name))).toEqual([]);

        await jest.advanceTimersByTimeAsync(2000);
        expect(handler).toHaveBeenCalledTimes(2);
        expect(handler.mock.calls[1][0]).toMatchObject({ message_id: 'retry-1', retry_count: 1 });
        expect(redis.calls.filter(([name]) => name === 'xAck')).toHaveLength(1);
        expect(redis.calls.some(([name]) => name === 'lPush')).toBe(false);
        expect(redis.retryCounts.size).toBe(0);
      } finally {
        await queue.stopSubscriber();
        jest.useRealTimers();
      }
    }
  );

  it.each(['unhandled', 'exhausted'])('moves %s messages to DLQ only while owned', async kind => {
    const queue = new MessageQueue();
    const redis = redisFake();
    const streamId = '6-3';
    const envelope = { type: 'risk_update', payload: { tagsOnly: true }, message_id: 'm6' };
    const handler = jest.fn();
    if (kind === 'exhausted') {
      queue.onMessage(envelope.type, handler);
      envelope.retry_count = 3;
    }
    redis.eval = jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    queue.redis = redis;
    const fields = { message: JSON.stringify(envelope) };
    await queue.handleStreamMessage(streamId, fields);
    await queue.handleStreamMessage(streamId, fields);
    expect(handler).not.toHaveBeenCalled();
    expect(redis.eval).toHaveBeenCalledTimes(2);
    const [transfer, params] = redis.eval.mock.calls[0];
    expect(params.keys).toEqual(['fides:stream:risk_updates', 'fides:mq:dlq']);
    expect(params.arguments).toEqual([
      'fides:cg:publisher', expect.stringMatching(/^consumer-/), streamId, expect.any(String),
    ]);
    expect(JSON.parse(params.arguments[3])).toEqual({
      message: envelope, failed_at: expect.any(Number),
      reason: kind === 'exhausted' ? 'Max processing attempts exceeded' : 'No handler registered',
    });
    const [checks, writes] = transfer.split("redis.call('LPUSH'");
    expect(checks).toContain("redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)");
    expect(checks).toContain('pending[1][1] ~= ARGV[3]');
    expect(checks).toContain('pending[1][2] ~= ARGV[2]');
    for (const cmd of ['LPUSH', 'LTRIM', 'XACK']) expect(checks).toContain(`redis.acl_check_cmd('${cmd}'`);
    expect(writes).toMatch(/redis\.call\('LTRIM'[\s\S]+redis\.call\('XACK'/);
    expect(redis.calls.map(([name]) => name)).toEqual(['del']);
  });

  it.each(['LPUSH', 'LTRIM', 'XACK'])('leaves an unhandled delivery pending if %s is denied', async command => {
    const queue = new MessageQueue();
    const redis = redisFake();
    const envelope = { type: 'unknown', payload: { score: 12 } };
    redis.eval = jest.fn().mockRejectedValueOnce(new ErrorReply('NOPERM ' + command)).mockResolvedValueOnce(1);
    queue.redis = redis;
    const fields = { data: JSON.stringify(envelope) };
    await queue.handleStreamMessage('6-4', fields);
    expect(redis.calls).toEqual([]);
    expect(redis.eval).toHaveBeenCalledTimes(1);
    await queue.handleStreamMessage('6-4', fields, true);
    expect(redis.eval).toHaveBeenCalledTimes(2);
    expect(JSON.parse(redis.eval.mock.calls[1][1].arguments[3]).message).toEqual(envelope);
    expect(redis.calls.map(([name]) => name)).toEqual(['del']);
  });

  it.each(['lost reply', 'invalid reply', 'pending', 'missing entry', 'unavailable'])(
    'reconciles a DLQ transfer by exact record without a second write (%s)', async outcome => {
      const queue = new MessageQueue();
      const redis = redisFake();
      queue.redis = redis;
      const handler = jest.fn();
      queue.onMessage('risk_update', handler);
      const envelope = { type: 'risk_update', payload: {}, retry_count: 3 };
      const confirmed = ['lost reply', 'invalid reply'].includes(outcome);
      redis.eval = jest.fn().mockImplementationOnce(async () => {
        if (outcome === 'invalid reply') return null;
        throw new Error('lost reply');
      }).mockImplementationOnce(async () => {
        if (outcome === 'unavailable') throw new Error('disconnected');
        return confirmed ? 1 : 0;
      });
      await queue.handleStreamMessage('6-5', { data: JSON.stringify(envelope) });
      expect(handler).not.toHaveBeenCalled();
      expect(redis.eval).toHaveBeenCalledTimes(2);
      const [read, params] = redis.eval.mock.calls[1];
      expect(params).toEqual(redis.eval.mock.calls[0][1]);
      expect(read).toContain("redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)");
      expect(read).toContain("redis.call('LPOS', KEYS[2], ARGV[4]");
      expect(read).not.toMatch(/LPUSH|LTRIM|XACK|DEL/i);
      expect(redis.calls.map(([name]) => name)).toEqual(confirmed ? ['del'] : []);
    }
  );

  it('keeps manual DLQ insertion independent of stream acknowledgement', async () => {
    const queue = new MessageQueue();
    const redis = redisFake();
    queue.redis = redis;
    const message = { type: 'legacy', payload: {} };
    await queue.sendToDLQ(message, 'x'.repeat(600));
    expect(redis.calls.map(([name]) => name)).toEqual(['lPush', 'lTrim']);
    expect(JSON.parse(redis.calls[0][2])).toEqual({
      message, reason: 'x'.repeat(500), failed_at: expect.any(Number),
    });
    expect(redis.calls[1]).toEqual(['lTrim', 'fides:mq:dlq', 0, 999]);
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

  it('does not spend two retries when Redis committed the counter but both replies were lost', async () => {
    const queue = new MessageQueue();
    const redis = redisFake();
    const streamId = '9-7';
    const key = queue.retryKey(streamId);
    const fields = { data: JSON.stringify({ type: 'risk_update', message_id: 'm9', payload: {} }) };
    const commit = redis.eval.bind(redis);
    let failures = 2;
    redis.eval = async (...args) => {
      const count = await commit(...args);
      if (failures-- > 0) throw Error('reply lost after commit');
      return count;
    };
    queue.redis = redis;
    const handler = jest.fn().mockRejectedValueOnce(Error('temporary handler failure'));
    queue.onMessage('risk_update', handler);
    await queue.handleStreamMessage(streamId, fields);
    for (let i = 0; i < 2; i++) await queue.handleStreamMessage(streamId, fields, true);
    expect(redis.retryCounts.get(key)).toBe(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(redis.calls.filter(([name]) => ['xAck', 'del', 'lPush'].includes(name))).toEqual([]);
    await queue.handleStreamMessage(streamId, fields, true);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls[1][0].retry_count).toBe(1);
    expect(redis.calls.filter(([name]) => name === 'xAck')).toHaveLength(1);
    expect(redis.calls.some(([name]) => name === 'lPush')).toBe(false);
    expect(redis.retryCounts.size).toBe(0);
  });

  it('honors the retry budget even if Redis refuses to delete retry metadata', async () => {
    const queue = new MessageQueue();
    const redis = redisFake();
    redis.del = jest.fn().mockRejectedValue(new ErrorReply('NOPERM DEL denied'));
    queue.redis = redis;
    const streamId = '9-8';
    const fields = { data: JSON.stringify({ type: 'risk_update', message_id: 'm8', payload: {} }) };
    const handler = jest.fn().mockRejectedValue(Error('permanent handler failure'));
    queue.onMessage('risk_update', handler);
    await queue.handleStreamMessage(streamId, fields);
    for (let i = 0; i < 3; i++) await queue.handleStreamMessage(streamId, fields, true);
    expect(handler).toHaveBeenCalledTimes(3);
    expect(redis.calls.filter(([name]) => name === 'lPush')).toHaveLength(1);
    expect(redis.calls.filter(([name]) => name === 'xAck')).toHaveLength(1);
    expect(redis.calls.filter(([name]) => name === 'set')).toEqual(
      Array(2).fill(['set', queue.retryKey(streamId) + ':reserved', 'spent', { XX: true, KEEPTTL: true }])
    );
  });

  it.each(['EVAL', 'INCR', 'EXPIRE'])(
    'preserves an existing retry budget until %s permission recovers', async command => {
      const queue = new MessageQueue();
      const redis = redisFake();
      const streamId = '7-1';
      const key = queue.retryKey(streamId);
      const fields = { data: JSON.stringify({ type: 'risk_update', message_id: 'm7', payload: {} }) };
      redis.retryCounts.set(key, 1);
      redis.eval = jest.fn(redis.eval.bind(redis)).mockRejectedValueOnce(new ErrorReply('NOPERM ' + command));
      queue.redis = redis;
      const handler = jest.fn();
      queue.onMessage('risk_update', handler);

      await queue.handleStreamMessage(streamId, fields, true);
      expect(redis.retryCounts.get(key)).toBe(1);
      expect(handler).not.toHaveBeenCalled();
      expect(redis.calls.filter(([name]) => ['xAck', 'del', 'lPush'].includes(name))).toEqual([]);

      await queue.handleStreamMessage(streamId, fields, true);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({ retry_count: 2 }));
      expect(redis.calls.filter(([name]) => name === 'xAck')).toHaveLength(1);
      expect(redis.calls.some(([name]) => name === 'lPush')).toBe(false);
      expect(redis.retryCounts.has(key)).toBe(false);
    }
  );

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
