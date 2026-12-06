'use strict';

const { createClient } = require('redis');
const { randomUUID } = require('crypto');

const DEFAULT_KEY = 'fides:lock:chain:write';

/** Redis ownership lock shared with data-publisher's chain writer. */
class ChainWriteLock {
  constructor(options = {}) {
    this.url = options.url || process.env.REDIS_URL || '';
    this.required = options.required ?? process.env.CHAIN_WRITE_LOCK_REQUIRED === 'true';
    this.key = options.key || DEFAULT_KEY;
    this.ttlMs = options.ttlMs ?? 15 * 60 * 1000;
    this.waitMs = options.waitMs ?? 120000;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs <= 0) throw new Error('ttlMs must be a positive integer');
    if (!Number.isFinite(this.waitMs) || this.waitMs < 0) throw new Error('waitMs must be non-negative');
    this.token = null;
    this.client = null;
    this.watchdog = null;
    this.renewal = null;
    this.ownsLock = false;
    this.acquiring = false;
  }

  async connect() {
    if (this.client?.isOpen) return this.client;
    const client = createClient({ url: this.url });
    client.on('error', () => { /* surfaced by acquire/release and watchdog state */ });
    try {
      await client.connect();
      this.client = client;
      return client;
    } catch (error) {
      if (client.isOpen) await client.disconnect().catch(() => {});
      this.client = null;
      throw error;
    }
  }

  scheduleWatchdog(client, token) {
    const renew = async () => {
      if (!this.ownsLock || this.token !== token || this.client !== client) return;
      const operation = (async () => {
        try {
          const result = await client.eval(
            'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end',
            { keys: [this.key], arguments: [token, String(this.ttlMs)] }
          );
          if (Number(result) !== 1) {
            this.ownsLock = false;
            this.watchdog = null;
            return;
          }
        } catch (error) {
          // Keep trying before the bounded TTL; never extend another owner's lock.
          console.error(`[ChainWriteLock] renewal failed: ${error.message}`);
        }
      })();
      this.renewal = operation;
      await operation;
      if (this.renewal === operation) this.renewal = null;
      if (this.ownsLock && this.token === token && this.client === client) {
        this.watchdog = setTimeout(renew, Math.max(100, Math.floor(this.ttlMs / 3)));
        this.watchdog.unref();
      }
    };
    this.watchdog = setTimeout(renew, Math.max(100, Math.floor(this.ttlMs / 3)));
    this.watchdog.unref();
  }

  async acquire() {
    if (!this.url) {
      if (this.required) throw new Error('REDIS_URL is required for coordinated chain writes');
      return false;
    }
    if (this.ownsLock || this.acquiring) {
      throw new Error('ChainWriteLock does not support concurrent or reentrant acquisition');
    }
    this.acquiring = true;
    try {
      const client = await this.connect();
      const token = `${process.pid}:${randomUUID()}`;
      const deadline = Date.now() + this.waitMs;
      while (true) {
        let acquired;
        try {
          acquired = await client.set(this.key, token, { NX: true, PX: this.ttlMs });
        } catch (error) {
          await this.closeClient();
          throw error;
        }
        if (acquired === 'OK') {
          this.token = token;
          this.ownsLock = true;
          this.scheduleWatchdog(client, token);
          return true;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          await this.closeClient();
          throw new Error(`Timed out acquiring shared chain write lock: ${this.key}`);
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(500, remaining)));
      }
    } finally {
      this.acquiring = false;
    }
  }

  async closeClient() {
    const client = this.client;
    this.client = null;
    if (!client) return;
    if (client.isOpen) {
      await client.quit().catch(() => client.disconnect().catch(() => {}));
    }
  }

  async release() {
    if (this.watchdog) {
      clearTimeout(this.watchdog);
      this.watchdog = null;
    }
    this.ownsLock = false;
    if (this.renewal) await this.renewal;
    const client = this.client;
    const token = this.token;
    this.token = null;
    if (!client || !token) return;
    try {
      if (client.isOpen) {
        await client.eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
          { keys: [this.key], arguments: [token] }
        );
      }
    } finally {
      await this.closeClient();
    }
  }

  async runExclusive(fn) {
    if (typeof fn !== 'function') throw new Error('runExclusive requires a function');
    const acquired = await this.acquire();
    try {
      const result = await fn();
      if (acquired && !this.ownsLock) {
        throw new Error('Shared chain write lock was lost during the exclusive operation');
      }
      return result;
    } finally {
      if (acquired) await this.release();
    }
  }
}

module.exports = { ChainWriteLock, DEFAULT_KEY };
