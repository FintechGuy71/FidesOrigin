// Exercise the ordinary publisher and subscriber with no signer, network or real credentials.
process.env.RISK_REGISTRY_ADDRESS = '0x' + '11'.repeat(20);
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);
jest.mock('../dist/src/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() }));
jest.mock('../dist/src/kms-key-manager', () => ({ createKeyManager: () => { throw Error('No signer'); } }));

const { BlockchainPublisher } = require('../dist/src/publisher');
const { store, testLock } = require('./publisher-guard-fixture');
const { config } = require('../dist/src/config');
const { SocketClosedUnexpectedlyError } = require('redis');
const addr = '0x' + 'ab'.repeat(20);
const hash = '0x' + 'cd'.repeat(32);
const code = 'PUBLISHER_RECONCILIATION_REQUIRED';
const profile = { address: addr, riskScore: 80, tier: 3, tags: [], isSanctioned: false, source: 'synthetic' };
const envelope = { source: 'backend', type: 'risk_update', message_id: 'original-42',
  payload: { address: addr, score: 80, tier: 'HIGH', chain: 'sepolia' } };
const key = 'fides:publisher:pending:11155111:' + process.env.RISK_REGISTRY_ADDRESS + ':' + addr;
const queueKey = 'fides:mq:publishing:sepolia:' + addr;
const prior = 'ddad7a1a-08cb-4245-8d19-2b411433b32b';

function fixture(redis = store(), cfg = config.publisher) {
  const lock = testLock({}, redis);
  lock.isLocked = jest.fn(async () => false);
  lock.acquireLock = jest.fn(async () => 'owner');
  lock.releaseLock = jest.fn(async () => true);
  const queue = {
    onMessage(_type, fn) { this.handle = fn; },
    startSubscriber: async () => {},
    publishRiskUpdate: jest.fn(async () => '1-0'),
  };
  const wait = jest.fn(async () => ({ status: 1, hash, blockNumber: 100, gasUsed: 1n }));
  const contract = {
    getRiskProfile: jest.fn(async () => [10, 1, [], 0, false]),
    updateRiskProfile: jest.fn(async () => ({ hash, wait })),
  };
  const publisher = Object.assign(new BlockchainPublisher(cfg), {
    isReady: true, lockManager: lock, messageQueue: queue, contract,
    provider: { getFeeData: async () => ({ gasPrice: 1n }), getNetwork: async () => ({ chainId: BigInt(cfg.chainId) }) },
  });
  return { publisher, queue, lock, contract, redis, wait };
}

const original = { ...config.publisher };
beforeEach(() => Object.assign(config.publisher, { chainId: 11155111, dryRun: false, txInterval: 0 }));
afterEach(() => Object.assign(config.publisher, original));

it.each([true, false])('retains the producer task ID across a lost queue reply, immediate=%s', async immediate => {
  const { publisher, queue, lock } = fixture();
  lock.isLocked.mockResolvedValue(immediate);
  lock.acquireLock.mockResolvedValue(null);
  queue.publishRiskUpdate.mockRejectedValueOnce(new SocketClosedUnexpectedlyError());
  const [result] = await publisher.publish([profile]);
  const { messageId } = queue.publishRiskUpdate.mock.calls[0][5];
  expect(messageId).toMatch(/^[a-f0-9-]{36}$/);
  expect(result).toMatchObject({ status: 'failed', queueOutcome: 'unknown', messageId });
  expect(result.error).toContain(messageId);
  expect(queue.publishRiskUpdate).toHaveBeenCalledTimes(1);
});

it.each(['timeout', 'missing'])('blocks replay after tx.wait %s, including on a new consumer', async failure => {
  const f = fixture();
  await f.publisher.setupMessageQueueSubscriber();
  if (failure === 'timeout') f.wait.mockRejectedValueOnce(new Error('timed out'));
  else f.wait.mockResolvedValueOnce(null);
  const error = await f.queue.handle(envelope).catch(e => e);
  const next = fixture(f.redis);
  await next.publisher.setupMessageQueueSubscriber();
  const retry = await next.queue.handle(envelope).catch(e => e);
  expect(f.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
  expect(next.contract.updateRiskProfile).not.toHaveBeenCalled();
  for (const e of [error, retry]) expect(e).toMatchObject({ code, messageId: envelope.message_id, txHash: hash });
  expect(JSON.parse(f.redis.data.get(key))).toMatchObject({ messageId: envelope.message_id, txHash: hash });
});

it('keeps the original ID and transaction hash when a batch is rediscovered or later appears current', async () => {
  const f = fixture();
  f.wait.mockResolvedValueOnce(null);
  const [failure] = await f.publisher.publish([profile]);
  expect(failure).toMatchObject({ status: 'failed', hash, messageId: expect.any(String) });
  expect(failure.error).toContain(failure.messageId);
  expect(failure.error).toContain(hash);
  const next = fixture(f.redis);
  next.contract.getRiskProfile.mockResolvedValue([80, 3, [], 0, false]);
  const [again] = await next.publisher.publish([profile]);
  expect(again).toEqual(failure);
  next.lock.isLocked.mockResolvedValueOnce(true);
  expect(await next.publisher.publish([profile])).toEqual([failure]);
  expect(next.queue.publishRiskUpdate).not.toHaveBeenCalled();
  expect(next.contract.updateRiskProfile).not.toHaveBeenCalled();
});

it('keeps the reservation on an uncertain broadcast and records the hash returned in a provider error', async () => {
  const f = fixture();
  f.contract.updateRiskProfile.mockRejectedValueOnce({ code: 'NETWORK_ERROR', transactionHash: hash });
  const [failure] = await f.publisher.publish([profile]);
  expect(failure).toMatchObject({ status: 'failed', hash, messageId: expect.any(String) });
  expect(JSON.parse(f.redis.data.get(key))).toMatchObject({ messageId: failure.messageId, txHash: hash });
  const next = fixture(f.redis);
  expect(await next.publisher.publish([profile])).toEqual([failure]);
  expect(next.contract.updateRiskProfile).not.toHaveBeenCalled();
});

it('keeps an unconfirmed broadcast without a hash, even if the error text mentions a deferral', async () => {
  const f = fixture();
  f.contract.updateRiskProfile.mockRejectedValueOnce(new Error('connection lost: UpdateTooFrequent'));
  const [failure] = await f.publisher.publish([profile]);
  expect(failure).toMatchObject({ status: 'failed', hash: '', messageId: expect.any(String) });
  expect(JSON.parse(f.redis.data.get(key))).toMatchObject({ messageId: failure.messageId });
  expect(f.queue.publishRiskUpdate).not.toHaveBeenCalled();
  expect(await f.publisher.publish([profile])).toEqual([failure]);
  expect(f.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
});

it('does not clear an unrelated, incomplete or stale receipt', async () => {
  for (const receipt of [{ status: 1, hash: '0x' + 'ad'.repeat(32) }, { status: 1 }, { hash, status: null }]) {
    const f = fixture();
    f.wait.mockResolvedValueOnce(receipt);
    const [failure] = await f.publisher.publish([profile]);
    expect(failure).toMatchObject({ status: 'failed', hash, messageId: expect.any(String) });
    expect(f.redis.data.has(key)).toBe(true);
  }
});

it('handles confirmed successful and reverted transactions and an explicit preflight deferral separately', async () => {
  const f = fixture();
  f.wait.mockRejectedValueOnce({ code: 'CALL_EXCEPTION', receipt: { hash, status: 0, gasUsed: 99n, blockNumber: 100 } });
  const [reverted] = await f.publisher.publish([profile]);
  expect(reverted).toMatchObject({ status: 'failed', hash });
  expect(f.redis.data.size).toBe(0);
  f.contract.updateRiskProfile.mockRejectedValueOnce({ code: 'CALL_EXCEPTION', action: 'estimateGas', reason: 'UpdateTooFrequent' });
  const [limited] = await f.publisher.publish([profile]);
  expect(limited).toMatchObject({ status: 'skipped', hash: 'deferred' });
  expect(f.redis.data.size).toBe(0);
  const [success] = await f.publisher.publish([profile]);
  expect(success).toMatchObject({ status: 'success', hash });
  expect(f.redis.data.size).toBe(0);
});

it('never reserves on a dry run, an unchanged profile or the read-only frequency preflight', async () => {
  const f = fixture();
  config.publisher.dryRun = true;
  await f.publisher.publish([profile]);
  expect(f.redis.get).not.toHaveBeenCalled();
  config.publisher.dryRun = false;
  f.contract.getRiskProfile.mockResolvedValueOnce([80, 3, [], 0, false]);
  expect((await f.publisher.publish([profile]))[0].hash).toBe('skipped');
  f.contract.getRiskProfile.mockResolvedValueOnce([0, 0, [], Math.floor(Date.now() / 1000), false]);
  expect((await f.publisher.publish([profile]))[0].hash).toBe('deferred');
  expect(f.redis.set).not.toHaveBeenCalled();
  expect(f.contract.updateRiskProfile).not.toHaveBeenCalled();
});

it('isolates chains, registries and addresses while canonicalizing case', async () => {
  const f = fixture();
  f.wait.mockResolvedValueOnce(null);
  const [failure] = await f.publisher.publish([profile]);
  const same = fixture(f.redis);
  expect(await same.publisher.publish([{ ...profile, address: '0x' + addr.slice(2).toUpperCase() }])).toEqual([failure]);
  expect(same.contract.updateRiskProfile).not.toHaveBeenCalled();
  const different = [
    [config.publisher, { ...profile, address: '0x' + '44'.repeat(20) }],
    [{ ...config.publisher, chainId: 1 }, profile],
    [{ ...config.publisher, riskRegistryAddress: '0x' + 'bc'.repeat(20) }, profile],
  ];
  for (const [cfg, item] of different) {
    const other = fixture(f.redis, cfg);
    expect((await other.publisher.publish([item]))[0].status).toBe('success');
  }
  expect([...f.redis.data.keys()]).toEqual([key]);
});

it('uses SET NX even when both senders read an empty key, and never expires the reservation', async () => {
  const f = fixture();
  const other = fixture(f.redis);
  f.wait.mockResolvedValueOnce(null);
  other.wait.mockResolvedValueOnce(null);
  const [a, b] = await Promise.all([f.publisher.publish([profile]), other.publisher.publish([profile])]);
  expect(f.contract.updateRiskProfile.mock.calls.length + other.contract.updateRiskProfile.mock.calls.length).toBe(1);
  expect(a[0].messageId).toBe(b[0].messageId);
  expect(f.redis.set.mock.calls).toHaveLength(2);
  expect(f.redis.set.mock.calls.every(call => JSON.stringify(call[2]) === '{"NX":true}')).toBe(true);
  expect(f.redis.data.has(key)).toBe(true);
});

it.each(['get', 'set', 'lost-set', 'corrupt'])('refuses the write when the reservation is uncertain: %s', async stage => {
  const f = fixture();
  if (stage === 'corrupt') f.redis.data.set(key, '{');
  else if (stage === 'lost-set') f.redis.set.mockImplementationOnce(async (k, v) => {
    f.redis.data.set(k, v);
    throw new Error('lost reply');
  });
  else f.redis[stage].mockRejectedValueOnce(new Error('redis unavailable'));
  await f.publisher.setupMessageQueueSubscriber();
  await expect(f.queue.handle(envelope)).rejects.toMatchObject({ code, messageId: envelope.message_id });
  expect(f.contract.updateRiskProfile).not.toHaveBeenCalled();
});

it('does not clear or modify a replacement reservation, even with the original message ID', async () => {
  const f = fixture();
  const replacement = JSON.stringify({ reservation: 'new-owner', messageId: envelope.message_id });
  f.wait.mockImplementationOnce(async () => {
    f.redis.data.set(key, replacement);
    return { status: 1, hash, gasUsed: 1n, blockNumber: 100 };
  });
  await f.publisher.setupMessageQueueSubscriber();
  await expect(f.queue.handle(envelope)).rejects.toMatchObject({ code, messageId: envelope.message_id, txHash: hash });
  expect(f.redis.data.get(key)).toBe(replacement);
});

it('retains the returned hash for reconciliation even if attaching it to Redis fails', async () => {
  const f = fixture();
  f.redis.eval.mockImplementationOnce(f.redis.eval.getMockImplementation())
    .mockRejectedValueOnce(new Error('server unavailable'));
  await f.publisher.setupMessageQueueSubscriber();
  await expect(f.queue.handle(envelope)).rejects.toMatchObject({ code, txHash: hash, messageId: envelope.message_id });
  expect(JSON.parse(f.redis.data.get(key))).toMatchObject({ messageId: envelope.message_id });
  expect(f.contract.updateRiskProfile).toHaveBeenCalledTimes(1);
  const next = fixture(f.redis);
  await next.publisher.setupMessageQueueSubscriber();
  await expect(next.queue.handle(envelope)).rejects.toMatchObject({ code, messageId: envelope.message_id });
  expect(next.contract.updateRiskProfile).not.toHaveBeenCalled();
});

it.each(['existing', 'during-preflight'])('rejects a pending Redis enqueue (%s) before sending', async when => {
  const f = fixture();
  if (when === 'existing') f.redis.data.set(queueKey, prior);
  else f.publisher.provider.getFeeData = async () => { f.redis.data.set(queueKey, prior); return {}; };
  await f.publisher.setupMessageQueueSubscriber();
  await expect(f.queue.handle(envelope)).rejects.toMatchObject({ code, messageId: prior });
  expect(f.contract.updateRiskProfile).not.toHaveBeenCalled();
  expect([...f.redis.data.entries()]).toEqual([[queueKey, prior]]);
  if (when === 'existing') expect(f.contract.getRiskProfile).not.toHaveBeenCalled();
});

it.each([prior, 'not-an-id', prior + '\nforged', prior.replace('-4', '-7')])(
  'uses only a validated previous queue UUID on refusal (%p)', async returnedId => {
    const f = fixture();
    f.lock.isLocked.mockResolvedValueOnce(true);
    f.queue.publishRiskUpdate.mockRejectedValueOnce(Object.assign(new Error('unknown'), { messageId: returnedId }));
    const [result] = await f.publisher.publish([profile]);
    const sentId = f.queue.publishRiskUpdate.mock.calls[0][5].messageId;
    expect(result.messageId).toBe(returnedId === prior ? prior : sentId);
    expect(result.error).toContain(result.messageId);
    expect(result.error).not.toContain('forged');
  });

it('does not turn a queued uncertain transaction into an ordinary failure when releasing the lock fails', async () => {
  const f = fixture();
  f.lock.releaseLock.mockRejectedValueOnce(new Error('lock offline'));
  f.wait.mockResolvedValueOnce(null);
  await f.publisher.setupMessageQueueSubscriber();
  await expect(f.queue.handle(envelope)).rejects.toMatchObject({ code, messageId: envelope.message_id, txHash: hash });
});

it('keeps a batch reconciliation result and the rest of the batch on a failed lease release', async () => {
  const f = fixture();
  f.lock.releaseLock.mockRejectedValueOnce(new Error('lock offline'));
  f.wait.mockResolvedValueOnce(null);
  const result = await f.publisher.publish([profile, { ...profile, address: '0x' + '44'.repeat(20) }]);
  expect(result[0]).toMatchObject({ status: 'failed', hash, messageId: expect.any(String) });
  expect(result[1]).toMatchObject({ status: 'success' });
});

it('recognizes a mined frequency-limit revert only when the original transaction hash matches', async () => {
  const f = fixture();
  const reverted = { code: 'CALL_EXCEPTION', reason: 'UpdateTooFrequent', receipt: { status: 0, hash } };
  f.wait.mockRejectedValueOnce(reverted);
  const [limited] = await f.publisher.publish([profile]);
  expect(limited).toMatchObject({ status: 'skipped', hash: 'deferred' });
  expect(f.redis.data.size).toBe(0);
  f.wait.mockRejectedValueOnce({ ...reverted, receipt: { status: 0, hash: '0x' + 'ee'.repeat(32) } });
  expect((await f.publisher.publish([profile]))[0]).toMatchObject({ status: 'failed', hash, messageId: expect.any(String) });
  expect(f.redis.data.has(key)).toBe(true);
  expect(f.queue.publishRiskUpdate).toHaveBeenCalledTimes(1);
});
