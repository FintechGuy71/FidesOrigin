'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MemoryDistributedLock } = require('../src/utils/lock');
const { ChainWriteLock } = require('../src/services/chainWriteLock');

test('memory lock fails promptly instead of recursing forever', async () => {
  const lock = new MemoryDistributedLock();
  const first = await lock.acquire('resource', 1000);
  assert.equal(first.acquired, true);
  const started = Date.now();
  const second = await lock.acquire('resource', 1000);
  assert.equal(second.acquired, false);
  assert.ok(Date.now() - started < 100);
  assert.equal(await lock.release('resource', 'wrong'), false);
  assert.equal(await lock.release('resource', first.token), true);
});

test('memory lock supports expiry, extension and invalid TTL checks', async () => {
  const lock = new MemoryDistributedLock();
  const first = await lock.acquire('resource', 20);
  assert.equal(await lock.extend('resource', first.token, 100), true);
  assert.equal(await lock.isHeld('resource'), true);
  await assert.rejects(() => lock.acquire('other', 0), /ttlMs/);
  await new Promise(resolve => setTimeout(resolve, 25));
  const expired = new MemoryDistributedLock();
  const old = await expired.acquire('resource', 10);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal((await expired.acquire('resource', 10)).acquired, true);
  assert.equal(await expired.release('resource', old.token), false);
});

function fakeClient(setResult = 'OK') {
  return {
    isOpen: true,
    calls: [],
    async set(...args) { this.calls.push(['set', ...args]); return setResult; },
    async eval(...args) { this.calls.push(['eval', ...args]); return 1; },
    async quit() { this.calls.push(['quit']); this.isOpen = false; },
    async disconnect() { this.isOpen = false; },
  };
}

test('chain write lock renews with exact token and releases on completion', async () => {
  const client = fakeClient();
  const lock = new ChainWriteLock({ url: 'redis://test', ttlMs: 300, waitMs: 20 });
  lock.connect = async () => { lock.client = client; return client; };
  const result = await lock.runExclusive(async () => 'done');
  assert.equal(result, 'done');
  assert.equal(client.calls.at(-1)[0], 'quit');
  assert.equal(lock.client, null);
  assert.equal(lock.token, null);
});

test('before signing, renew only a matching token and reject a lost lock',async()=>{
  const client=fakeClient();
  const lock=new ChainWriteLock({url:'redis://test'});
  lock.connect = async () => { lock.client = client; return client; };
  await lock.acquire();
  await lock.assertHeld();
  assert.deepEqual(client.calls.at(-1)[2].arguments,[lock.token,String(lock.ttlMs)]);
  client.eval=async()=>0;
  await assert.rejects(lock.assertHeld(),/lost/);
  assert.equal(lock.ownsLock,false);
  await lock.release();
});

test('a malformed shared endpoint cannot fall back to a job-local Redis service', () => {
  const env = { CHAIN_WRITE_REDIS_REQUIRED: 'true', REDIS_URL: 'redis://localhost:6379' };
  for (const url of ['redis:///0', 'redis://cache:0', 'http://cache', 'redis://cache/1/2',
    'redis://cache:6379?a=b', 'rediss://cache/0#other', 'redis://cache:65536']) {
    assert.throws(() => new ChainWriteLock({ required: true, env: { ...env, CHAIN_WRITE_REDIS_URL: url } }),
      /CHAIN_WRITE_REDIS_URL/);
  }
  assert.throws(() => new ChainWriteLock({ required: true, env: { ...env, CHAIN_WRITE_REDIS_REQUIRED: 'ture' } }),
    /CHAIN_WRITE_REDIS_REQUIRED/);
  const url = 'rediss://cache:6380/2';
  const lock = new ChainWriteLock({ required: true, env: { ...env, CHAIN_WRITE_REDIS_URL: url } });
  assert.equal(lock.url, url);
});

test('a required cross-runner lock must never silently fall back to the job container',()=>{
  assert.throws(()=>new ChainWriteLock({required:true,env:{REDIS_URL:'redis://localhost',CHAIN_WRITE_REDIS_REQUIRED:'true'}}),/CHAIN_WRITE_REDIS_URL/);
  const lock=new ChainWriteLock({required:true,env:{REDIS_URL:'redis://localhost',CHAIN_WRITE_REDIS_URL:'rediss://shared'}});
  assert.equal(lock.url,'rediss://shared');
  assert.equal(lock.key,'fides:lock:chain:write');
});

test('chain write acquisition timeout closes the client', async () => {
  const client = fakeClient(null);
  const lock = new ChainWriteLock({ url: 'redis://test', ttlMs: 300, waitMs: 20 });
  lock.connect = async () => { lock.client = client; return client; };
  await assert.rejects(() => lock.acquire(), /Timed out/);
  assert.equal(lock.client, null);
  assert.equal(client.isOpen, false);
});

test('chain write lock reports ownership loss instead of continuing silently', async () => {
  const client = fakeClient();
  client.eval = async () => 0;
  const lock = new ChainWriteLock({ url: 'redis://test', ttlMs: 300, waitMs: 20 });
  lock.connect = async () => { lock.client = client; return client; };
  await assert.rejects(
    () => lock.runExclusive(() => new Promise(resolve => setTimeout(resolve, 150))),
    /lost during the exclusive operation/,
  );
  assert.equal(lock.client, null);
});

function requiredLock(client) {
  const lock = new ChainWriteLock({ required: true, url: 'redis://test', ttlMs: 300 });
  lock.connect = async () => { lock.client = client; return client; };
  return lock;
}

test('a required lock must confirm release even when the write finishes before the first renewal', async () => {
  for (const reason of ['token changed', 'disconnected', 'unconfirmed']) {
    const client = fakeClient();
    const lock = requiredLock(client);
    await assert.rejects(lock.runExclusive(async () => {
      if (reason === 'token changed') client.eval = async () => 0;
      if (reason === 'disconnected') client.isOpen = false;
      if (reason === 'unconfirmed') client.eval = async () => { throw new Error('Redis unavailable'); };
    }), { code: 'CHAIN_WRITE_LOCK_LOST', writeCompleted: true }, reason);
    assert.equal(client.isOpen, false);
  }
});

test('an uncertain watchdog renewal stays lost even if the matching token can be deleted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = fakeClient();
  const lock = requiredLock(client);
  const renewal = Promise.withResolvers();
  client.eval = async script => script.includes('pexpire') ? renewal.promise : 1;
  const operation = lock.runExclusive(async () => {
    t.mock.timers.tick(100);
  });
  // The callback has completed while the renewal is still in flight.
  await new Promise(setImmediate);
  renewal.reject(new Error('renewal interrupted'));
  await assert.rejects(operation, { code: 'CHAIN_WRITE_LOCK_LOST', writeCompleted: true });
  assert.equal(client.isOpen, false);
});

test('a failed release cannot replace the original write error', async () => {
  const client = fakeClient();
  const lock = requiredLock(client);
  const original = new Error('receipt not confirmed');
  client.eval = async () => { throw new Error('Redis unavailable'); };
  await assert.rejects(lock.runExclusive(async () => { throw original; }), error => error === original);
  assert.equal(client.isOpen, false);
});
