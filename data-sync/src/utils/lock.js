/** Redis and single-process locks with identical non-blocking acquisition semantics. */
'use strict';

const crypto = require('crypto');

function generateSecureToken() {
  return `${process.pid}-${crypto.randomBytes(32).toString('hex')}`;
}

function validateTtl(ttlMs) {
  if (!Number.isInteger(ttlMs) || ttlMs <= 0) throw new Error('ttlMs must be a positive integer');
}

class RedisDistributedLock {
  constructor(redisClient) {
    this.redis = redisClient;
    this.locks = new Set();
  }

  async acquire(lockName, ttlMs = 300000) {
    validateTtl(ttlMs);
    const token = generateSecureToken();
    const key = `lock:${lockName}`;
    const result = await this.redis.set(key, token, 'NX', 'PX', ttlMs);
    if (result === 'OK') {
      this.locks.add(lockName);
      return { acquired: true, token };
    }
    return { acquired: false };
  }

  async release(lockName, token) {
    const key = `lock:${lockName}`;
    const luaScript = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;
    const result = await this.redis.eval(luaScript, 1, key, token);
    // [P3 修复] 旧实现无条件清本地簿记：CAS 失败（锁已过期并被他人持有）时
    // 本地仍以为已释放，与 Redis 实际状态分叉。只有真正删掉 key 才清本地记录。
    if (result === 1) {
      this.locks.delete(lockName);
    }
    return result === 1;
  }

  async extend(lockName, token, ttlMs = 300000) {
    validateTtl(ttlMs);
    const key = `lock:${lockName}`;
    const luaScript = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("pexpire", KEYS[1], ARGV[2])
      else
        return 0
      end
    `;
    return await this.redis.eval(luaScript, 1, key, token, ttlMs) === 1;
  }

  async isHeld(lockName) {
    return await this.redis.exists(`lock:${lockName}`) === 1;
  }
}

/** Single-process fallback. No await occurs between check and set, so acquisition is atomic. */
class MemoryDistributedLock {
  constructor() {
    this.locks = new Map();
  }

  async acquire(lockName, ttlMs = 300000) {
    validateTtl(ttlMs);
    const now = Date.now();
    const existing = this.locks.get(lockName);
    if (existing && existing.expires > now) return { acquired: false };

    const token = generateSecureToken();
    this.locks.set(lockName, {
      acquired: now,
      expires: now + ttlMs,
      pid: process.pid,
      token,
    });
    return { acquired: true, token };
  }

  async release(lockName, token) {
    const lock = this.locks.get(lockName);
    if (lock && lock.token === token) {
      this.locks.delete(lockName);
      return true;
    }
    return false;
  }

  async isHeld(lockName) {
    const lock = this.locks.get(lockName);
    return Boolean(lock && lock.expires > Date.now());
  }

  async extend(lockName, token, ttlMs = 300000) {
    validateTtl(ttlMs);
    const lock = this.locks.get(lockName);
    if (lock && lock.token === token && lock.expires > Date.now()) {
      lock.expires = Date.now() + ttlMs;
      return true;
    }
    return false;
  }
}

async function createDistributedLock() {
  if (process.env.REDIS_URL) {
    const Redis = require('ioredis');
    const redis = new Redis(process.env.REDIS_URL, {
      retryStrategy: times => Math.min(times * 50, 2000),
      maxRetriesPerRequest: 3,
    });
    redis.on('error', err => console.error('[Redis] 连接错误:', err.message));
    redis.on('connect', () => console.log('[Redis] 连接成功'));
    console.log('[HA] 使用 Redis 分布式锁');
    return new RedisDistributedLock(redis);
  }
  console.warn('[HA] 未配置 REDIS_URL，使用内存锁（仅限单实例部署）');
  return new MemoryDistributedLock();
}

module.exports = { RedisDistributedLock, MemoryDistributedLock, createDistributedLock };
