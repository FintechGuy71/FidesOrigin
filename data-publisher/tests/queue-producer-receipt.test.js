process.env.RISK_REGISTRY_ADDRESS = '0x' + '01'.repeat(20);
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);
const { MessageQueue } = require('../dist/src/message-queue');
const { ErrorReply } = require('redis');
const { randomUUID } = require('node:crypto');
const address = '0x' + '02'.repeat(20);

function setup() {
  const records = new Map();
  const redis = {
    async eval(script, { keys, arguments: args }) {
      if (keys.length === 2) {
        if (this.pendingTx) return 'pending-tx';
        if (records.has(keys[0])) return records.get(keys[0]);
        records.set(keys[0], args[0]);
        return 1;
      }
      if (records.get(keys[0]) !== args[0]) return 0;
      records.delete(keys[0]);
      return 1;
    },
    xAdd: jest.fn().mockRejectedValue(Error('lost reply')),
    zAdd: jest.fn().mockRejectedValue(Error('lost reply')),
    xRevRange: jest.fn(async () => []),
    zScore: jest.fn(async () => null),
  };
  function send(messageId, delayMs = 0) {
    const queue = new MessageQueue();
    queue.redis = redis;
    return queue.publishRiskUpdate(address, 70, 'HIGH', 'sepolia', 'publisher-retry', { messageId, delayMs });
  }
  return { records, redis, send };
}

it.each([0, 60000])('accepts only the original record after loss of an enqueue response (delay %i)', async delay => {
  const { redis, records, send } = setup();
  const id = randomUUID();
  if (delay) redis.zScore.mockImplementation(async (_, data) => {
    const written = redis.zAdd.mock.calls[0][1];
    expect(written.value).toBe(data);
    return written.score;
  });
  else redis.xRevRange.mockImplementation(async () => [{ id: '21-0', message: redis.xAdd.mock.calls[0][2] }]);
  await expect(send(id, delay)).resolves.toBe(delay ? id : '21-0');
  const serialized = delay ? redis.zAdd.mock.calls[0][1].value : redis.xAdd.mock.calls[0][2].data;
  expect(JSON.parse(serialized).message_id).toBe(id);
  expect(records.size).toBe(0);
  expect(redis.zAdd.mock.calls.length + redis.xAdd.mock.calls.length).toBe(1);
});

it.each(['missing', 'mismatch', 'denied', 'wrong deadline', 'duplicate'])(
  'retains the original ID and prevents a blind second enqueue when evidence is %s', async mode => {
    const { redis, records, send } = setup();
    const id = randomUUID();
    if (mode === 'denied') redis.xRevRange.mockRejectedValue(new ErrorReply('NOPERM'));
    if (mode === 'mismatch') redis.xRevRange.mockResolvedValue([{ id: '2-0', message: { data: JSON.stringify({ message_id: id }) } }]);
    if (mode === 'duplicate') redis.xRevRange.mockImplementation(async () =>
      ['1-1', '1-2'].map(key => ({ id: key, message: redis.xAdd.mock.calls[0][2] })));
    if (mode === 'wrong deadline') redis.zScore.mockResolvedValue(1);
    await expect(send(id, mode === 'wrong deadline' ? 60000 : 0)).rejects.toThrow('lost reply');
    expect([...records.values()]).toEqual([id]);
    await expect(send(randomUUID())).rejects.toMatchObject({ messageId: id });
    expect(redis.zAdd.mock.calls.length + redis.xAdd.mock.calls.length).toBe(1);
  }
);

it('releases only an explicitly rejected enqueue and blocks writes behind an uncertain transaction', async () => {
  const { redis, records, send } = setup();
  redis.xAdd.mockRejectedValueOnce(new ErrorReply('NOPERM XADD'));
  await expect(send(randomUUID())).rejects.toThrow('NOPERM');
  expect(records.size).toBe(0);
  expect(redis.xRevRange).not.toHaveBeenCalled();
  redis.pendingTx = true;
  await expect(send(randomUUID())).rejects.toThrow(/reconcil/i);
  expect(redis.xAdd).toHaveBeenCalledTimes(1);
});

it('leaves a transaction requiring reconciliation pending, without charging a business retry', async () => {
  const queue = new MessageQueue();
  queue.redis = { eval: jest.fn(), xAck: jest.fn() };
  queue.onMessage('risk_update', async () => {
    throw Object.assign(Error('unknown'), { code: 'PUBLISHER_RECONCILIATION_REQUIRED' });
  });
  await queue.handleStreamMessage('1-0', { data: JSON.stringify({ type: 'risk_update', payload: {} }) });
  expect(queue.redis.eval).not.toHaveBeenCalled();
  expect(queue.redis.xAck).not.toHaveBeenCalled();
});
