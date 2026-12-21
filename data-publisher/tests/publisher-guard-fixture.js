const { DistributedLockManager } = require('../dist/src/publisher');

// The actual publisher reservation code runs against these in-memory Redis commands.
function store() {
  const data = new Map();
  const redis = {
    data,
    get: jest.fn(async k => data.get(k) ?? null),
    set: jest.fn(async (k, v, opts) => {
      expect(opts).toEqual({ NX: true });
      if (data.has(k)) return null;
      data.set(k, v);
      return 'OK';
    }),
    eval: jest.fn(async (script, { keys: [k, queue], arguments: [expected, value] }) => {
      if (queue) {
        if (data.has(queue)) return 0;
        expect(script).toContain("redis.call('SET', KEYS[1], ARGV[1], 'NX')");
        return redis.set(k, expected, { NX: true });
      }
      if (data.get(k) !== expected) return 0;
      if (value === undefined) data.delete(k);
      else data.set(k, value);
      return 1;
    }),
  };
  return redis;
}

function testLock(overrides = {}, redis = store()) {
  const lock = Object.assign(new DistributedLockManager('redis://127.0.0.1:1'), overrides, { redis });
  // Some existing tests assemble only a prototype instead of constructing a publisher.
  const scope = { chainId: 11155111, riskRegistryAddress: '0x' + '11'.repeat(20) };
  const publication = lock.publication.bind(lock);
  lock.publication = (target = scope, ...args) => publication(target, ...args);
  return lock;
}

function enqueueGuard() {
  const data = new Map();
  return {
    eval: jest.fn(async (_, { keys: [key, tx], arguments: [id] }) => {
      if (tx) {
        if (data.has(tx)) return 'pending-tx';
        if (data.has(key)) return data.get(key);
        data.set(key, id);
        return 1;
      }
      if (data.get(key) !== id) return 0;
      data.delete(key);
      return 1;
    }),
  };
}

module.exports = { store, testLock, enqueueGuard };
