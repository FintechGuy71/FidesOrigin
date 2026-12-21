jest.mock('../dist/src/config', () => ({ config: {} }));
jest.mock('../dist/src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { MessageQueue } = require('../dist/src/message-queue');
const { ErrorReply } = require('redis');

const STREAM = 'fides:stream:risk_updates';
const GROUP = 'fides:cg:publisher';
const DLQ = 'fides:mq:dlq';

describe('stale consumer cleanup', () => {
  it.each([
    ['pending delivery', { pending: 1, idle: 90000 }],
    ['renewed activity', { pending: 0, idle: 0 }],
  ])('preserves a peer with %s after discovery', async (_, current) => {
    const queue = new MessageQueue();
    const peer = { name: 'peer', pending: 0, idle: 90000 };
    const removed = [];
    queue.redis = {
      async xInfoConsumers() {
        const snapshot = { ...peer };
        Object.assign(peer, current);
        return [snapshot];
      },
      async xGroupDelConsumer(stream, group, name) { removed.push(name); },
      eval: jest.fn(async (script, { keys, arguments: [group, idle, ...names] }) => {
        if (names.includes(peer.name) && peer.pending === 0 && peer.idle >= Number(idle)) removed.push(peer.name);
        return removed.length;
      }),
    };
    await queue.removeStaleConsumers();
    expect(removed).toEqual([]);
    expect(queue.redis.eval).toHaveBeenCalledWith(expect.stringContaining('XINFO'), {
      keys: [STREAM], arguments: [GROUP, '60000', 'peer'],
    });
  });

  it.each(['xInfoConsumers', 'eval'])('skips cleanup when %s is denied', async method => {
    const queue = new MessageQueue();
    queue.redis = {
      xInfoConsumers: jest.fn().mockResolvedValue([{ name: 'peer', pending: 0, idle: 90000 }]),
      xGroupDelConsumer: jest.fn(),
      eval: jest.fn(),
    };
    queue.redis[method].mockRejectedValue(new ErrorReply('NOPERM'));
    await expect(queue.removeStaleConsumers()).resolves.toBeUndefined();
    expect(queue.redis.xGroupDelConsumer).not.toHaveBeenCalled();
  });
});

function deadLetter(id = 'task', changes = {}) {
  return JSON.stringify({
    message: {
      message_id: id, source: 'backend', type: 'risk_update', timestamp: 42, retry_count: 3,
      payload: { tags: ['review'], isSanctioned: false }, ...changes,
    },
    reason: 'exhausted', failed_at: 43,
  });
}

function retryFixture({ entries = [deadLetter()], afterRead, deny, lostReply, lostRead } = {}) {
  const queue = new MessageQueue();
  const stream = [];
  function publish(data) {
    const id = String(stream.length + 1) + '-0';
    stream.push({ id, message: { data } });
    if (lostReply) throw new Error('response lost');
    return id;
  }
  queue.redis = {
    async lRange(key, start, end) {
      const snapshot = entries.slice(start, end === -1 ? undefined : end + 1);
      if (afterRead) afterRead(entries);
      return snapshot;
    },
    async xAdd(key, id, fields) { return publish(fields.data); },
    async lRem(key, count, raw) {
      if (deny) throw new ErrorReply('NOPERM');
      const at = entries.indexOf(raw);
      if (at === -1) return 0;
      entries.splice(at, 1);
      return 1;
    },
    eval: jest.fn(async (script, { arguments: [id, raw, data] }) => {
      if (deny) throw new ErrorReply('NOPERM');
      const matching = entries.filter(item => {
        try { return JSON.parse(item).message.message_id === id; } catch { return false; }
      });
      if (matching.length !== 1 || matching[0] !== raw) return null;
      entries.splice(entries.indexOf(raw), 1);
      return publish(data);
    }),
    xRevRange: jest.fn(async (key, max, min, { COUNT }) => {
      if (lostRead) throw new Error('reconciliation unavailable');
      return stream.slice(-COUNT).reverse();
    }),
  };
  return { queue, entries, stream };
}

describe('manual DLQ retry', () => {
  it('transfers one exact entry once despite concurrent requests, preserving provenance and payload', async () => {
    const unrelated = deadLetter('other');
    const { queue, entries, stream } = retryFixture({ entries: ['bad JSON', deadLetter(), unrelated] });
    const ids = await Promise.all([queue.retryDLQMessage('task'), queue.retryDLQMessage('task')]);
    expect(stream).toHaveLength(1);
    expect(ids).toEqual(expect.arrayContaining([stream[0].id, null]));
    expect(entries).toEqual(['bad JSON', unrelated]);
    const data = stream[0].message.data;
    const retry = JSON.parse(data);
    expect(retry).toMatchObject({
      ...JSON.parse(deadLetter()).message, original_message_id: 'task', retry_count: 0,
      message_id: expect.any(String), timestamp: expect.any(Number),
    });
    expect(retry.message_id).not.toBe('task');
    expect(retry.timestamp).toBeGreaterThan(42);
    expect(queue.redis.eval).toHaveBeenCalledWith(expect.stringContaining('acl_check_cmd'), {
      keys: [DLQ, STREAM], arguments: ['task', deadLetter(), data, '10000'],
    });
  });

  it.each([
    ['absent', []],
    ['malformed', [deadLetter('task', { payload: null })]],
    ['identical duplicates', [deadLetter(), deadLetter()]],
    ['conflicting duplicates', [deadLetter(), deadLetter('task', { timestamp: 100 })]],
  ])('does not publish or delete when the source is %s', async (_, entries) => {
    const before = entries.slice();
    const { queue, stream } = retryFixture({ entries });
    await expect(queue.retryDLQMessage('task')).resolves.toBeNull();
    expect(stream).toHaveLength(0);
    expect(entries).toEqual(before);
  });

  it.each([
    ['removed', []],
    ['replaced', [deadLetter('task', { timestamp: 100 })]],
    ['duplicated', [deadLetter(), deadLetter('task', { timestamp: 100 })]],
  ])('does not publish when the record is %s after discovery', async (_, replacement) => {
    const { queue, stream, entries } = retryFixture({
      afterRead(list) { list.splice(0, list.length, ...replacement); },
    });
    await expect(queue.retryDLQMessage('task')).resolves.toBeNull();
    expect(entries).toEqual(replacement);
    expect(stream).toHaveLength(0);
  });

  it('cannot append when list removal is denied', async () => {
    const { queue, stream, entries } = retryFixture({ deny: true });
    await expect(queue.retryDLQMessage('task')).resolves.toBeNull();
    expect(stream).toHaveLength(0);
    expect(entries).toEqual([deadLetter()]);
  });

  it('fails closed when the DLQ is larger than its 1000-item contract', async () => {
    const entries = [deadLetter(), ...Array(1000).fill(deadLetter('other'))];
    const { queue, stream } = retryFixture({ entries });
    await expect(queue.retryDLQMessage('task')).resolves.toBeNull();
    expect(entries).toHaveLength(1001);
    expect(stream).toHaveLength(0);
    expect(queue.redis.eval).not.toHaveBeenCalled();
  });

  it('does not accept another attempt with the same source ID as proof of delivery', async () => {
    const { queue, stream } = retryFixture({ lostReply: true });
    queue.redis.xRevRange.mockImplementation(async () => {
      const retry = JSON.parse(stream[0].message.data);
      return [{ id: '4-0', message: { data: JSON.stringify({ ...retry, message_id: 'different' }) } }];
    });
    await expect(queue.retryDLQMessage('task')).resolves.toBeNull();
    expect(queue.redis.xRevRange).toHaveBeenCalledTimes(1);
    expect(queue.redis.eval).toHaveBeenCalledTimes(1);
    expect(stream).toHaveLength(1);
  });

  it.each([true, false])('only reconciles a lost response by exact bounded reads (unavailable=%s)', async lostRead => {
    const { queue, stream, entries } = retryFixture({ lostReply: true, lostRead });
    const result = await queue.retryDLQMessage('task');
    expect(entries).toEqual([]);
    expect(result).toBe(lostRead ? null : stream[0].id);
    await expect(queue.retryDLQMessage('task')).resolves.toBeNull();
    expect(stream).toHaveLength(1);
    expect(queue.redis.eval).toHaveBeenCalledTimes(1);
    expect(queue.redis.xRevRange).toHaveBeenCalledWith(STREAM, '+', '-', { COUNT: 100 });
  });
});
