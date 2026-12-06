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
