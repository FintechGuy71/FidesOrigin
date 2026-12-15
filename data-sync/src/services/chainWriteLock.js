'use strict';

const { createClient } = require('redis');
const { randomUUID } = require('crypto');
// [FIX 2026-12-09 P3-13] 旧实现用 console.error：续期失败只进 stdout、不进日志文件，
// 且 Redis 客户端的错误信息理论上可能包含连接串（含口令）。改用项目 logger 并做脱敏。
const { defaultLogger: secureLog } = require('../utils/logger');

const DEFAULT_KEY = 'fides:lock:chain:write';

/**
 * [FIX 2026-12-09 P3-13] 脱敏可能包含连接串 / 凭据的错误信息。
 */
function redactSensitive(message) {
  return String(message == null ? '' : message)
    .replace(/(\w+:\/\/)([^/\s:@]+):([^/\s@]+)@/g, '$1$2:[REDACTED]@')
    .replace(/(password|passwd|pwd|token|secret|api[_-]?key)(\s*[=:]\s*)(\S+)/gi, '$1$2[REDACTED]');
}

/**
 * [FIX 2026-12-09 P2-18] 临界区已完成、但锁在期间丢失。
 *
 * 旧实现抛的是普通 Error，调用方无法把它与「写入失败」区分开 → 会把已经成功的链上写入
 * 当成失败重跑，在 RiskRegistry 的 1 小时更新频率限制下第二次写入会被跳过，
 * 造成本地库与链上不一致。
 * 现在用专用错误类 + code + writeCompleted 标志明确表达：【写入已完成，禁止自动重试】。
 */
class ChainWriteLockLostError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChainWriteLockLostError';
    this.code = 'CHAIN_WRITE_LOCK_LOST';
    this.writeCompleted = true;
  }
}

/** Redis ownership lock shared with data-publisher's chain writer. */
class ChainWriteLock {
  constructor(options = {}) {
    const env = options.env || process.env;
    this.required = options.required ?? env.CHAIN_WRITE_LOCK_REQUIRED === 'true';
    const shared = env.CHAIN_WRITE_REDIS_URL?.trim();
    if (this.required && ![undefined, 'true', 'false'].includes(env.CHAIN_WRITE_REDIS_REQUIRED)) {
      throw new Error('CHAIN_WRITE_REDIS_REQUIRED must be true or false');
    }
    if (this.required && env.CHAIN_WRITE_REDIS_REQUIRED === 'true' && !shared) {
      throw new Error('CHAIN_WRITE_REDIS_URL is required when another writer is enabled');
    }
    // node-redis accepts a missing host and then connects to localhost.
    // In Actions that would lock the job service instead of the other writer.
    if (shared) {
      try {
        const url = new URL(shared);
        if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname || url.port === '0' ||
            url.search || url.hash || !/^\/?\d*$/.test(url.pathname)) throw new Error();
      } catch {
        throw new Error('Invalid CHAIN_WRITE_REDIS_URL for the shared chain lock');
      }
    }
    this.url = options.url || shared || env.REDIS_URL || '';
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
    const client = createClient({ url: this.url, socket: { reconnectStrategy: false, connectTimeout: 10000 } });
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

  // Recheck at the signing boundary, even when the watchdog has not fired yet.
  async assertHeld() {
    if (this.renewal) await this.renewal;
    if (this.ownsLock && this.client?.isOpen && this.token) {
      try {
        const extended = await this.client.eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end',
          { keys: [this.key], arguments: [this.token, String(this.ttlMs)] }
        );
        if (Number(extended) === 1 && this.ownsLock) return;
      } catch { /* unknown ownership is a hard stop */ }
    }
    this.ownsLock = false;
    throw new Error('Shared chain write lock lost before signature');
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
          // A required lease cannot recover from an unconfirmed renewal.
          if (this.required) {
            this.ownsLock = false;
            this.watchdog = null;
          }
          // [FIX 2026-12-09 P3-13] 改用项目 logger 并脱敏（Redis 错误可能带连接串）。
          secureLog.error(`[ChainWriteLock] renewal failed: ${redactSensitive(error && error.message)}`);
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
    const client = this.client;
    const token = this.token;
    // Stop an in-flight renewal from scheduling another timer, then use its verdict.
    this.token = null;
    if (this.renewal) await this.renewal;
    const held = this.ownsLock;
    this.ownsLock = false;
    try {
      if (!client?.isOpen || !token) return false;
      const deleted = await client.eval(
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
        { keys: [this.key], arguments: [token] }
      );
      return held && Number(deleted) === 1;
    } finally {
      await this.closeClient();
    }
  }

  async runExclusive(fn) {
    if (typeof fn !== 'function') throw new Error('runExclusive requires a function');
    const acquired = await this.acquire();
    if (!acquired) return fn();
    let result;
    let released;
    try {
      result = await fn();
    } finally {
      // Only a completed callback can be reported as writeCompleted. Preserve
      // its original exception if Redis also fails while cleaning up.
      released = await this.release().catch(() => false);
    }
    if (!released) {
      throw new ChainWriteLockLostError(
        'Shared chain write lock was lost during the exclusive operation. ' +
        'The critical section already completed successfully (writeCompleted=true) — ' +
        'DO NOT retry automatically: a second submission would be skipped by the ' +
        'on-chain update-rate limit and leave the local DB out of sync.'
      );
    }
    return result;
  }
}

module.exports = { ChainWriteLock, DEFAULT_KEY, ChainWriteLockLostError };
