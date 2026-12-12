// [Perf-Fix] Redis-backed fixed-window rate limiter with in-memory fallback
// ============================================================================
// This module provides a rate-limiting middleware that can be plugged into
// any Express / Vercel / Node.js HTTP handler.
//
// Algorithm: Fixed Window (tumbling)
//   [AUDIT-FIX] 修正注释：实现按 Math.floor(now/window)*window 取整到固定窗口
//   计数，并非滑动窗口。窗口交界处存在 2x 突发的理论边界（固定窗口固有特性），
//   如需精确滑动窗口应改用 ZSET + ZREMRANGEBYSCORE 方案。
//   - Each IP has a counter bucket keyed by the current minute (or custom window).
//   - Requests are counted per window; if the count exceeds the limit, the request
//     is rejected with 429 Too Many Requests.
//
// Environment variables:
//   REDIS_URL            - Redis connection URL (default: redis://localhost:6379)
//   RATE_LIMIT_WINDOW    - Window size in seconds (default: 60)
//   RATE_LIMIT_MAX       - Max requests per window per IP (default: 60)
//
// Usage (Express-style):
//   const { rateLimit } = require('./_middleware/rateLimit');
//   app.use(rateLimit);
//
// Usage (Vercel serverless / raw handler):
//   const { checkRateLimit } = require('./_middleware/rateLimit');
//   if (!await checkRateLimit(req, res)) return;
// ============================================================================

// Lazy-require ioredis so the module loads gracefully even if ioredis is not installed.
// The module will automatically fall back to the in-memory store if Redis is unavailable.
const net = require('net');
let Redis;
try {
  Redis = require('ioredis');
} catch (err) {
  console.warn('[RateLimit] ioredis not found, will use in-memory fallback:', err.message);
}

// ── Configuration ───────────────────────────────────────────────────────
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const RATE_LIMIT_WINDOW = parseInt(process.env.RATE_LIMIT_WINDOW, 10) || 60; // seconds
const RATE_LIMIT_MAX = parseInt(process.env.RATE_LIMIT_MAX, 10) || 60; // requests per window

// ── Redis client (lazy init) ──────────────────────────────────────────────
let redisClient = null;
let redisAvailable = false;

function getRedisClient() {
  if (redisClient) return redisClient;
  try {
    redisClient = new Redis(REDIS_URL, {
      lazyConnect: true,
      retryStrategy: (times) => {
        if (times > 3) return null; // stop retrying after 3 attempts
        return Math.min(times * 100, 2000);
      },
      maxRetriesPerRequest: 3,
    });
    redisClient.on('connect', () => {
      redisAvailable = true;
      console.log('[RateLimit] Redis connected.');
    });
    redisClient.on('error', (err) => {
      redisAvailable = false;
      // Silently degrade to in-memory; don't crash the server.
      console.warn('[RateLimit] Redis error, falling back to memory:', err.message);
    });
    // Trigger connection attempt
    redisClient.connect().catch(() => {
      redisAvailable = false;
    });
    return redisClient;
  } catch (err) {
    console.warn('[RateLimit] Redis init failed, using memory fallback:', err.message);
    redisAvailable = false;
    return null;
  }
}

// ── In-memory fallback ────────────────────────────────────────────────────
// Used when Redis is unavailable or for local dev. Memory leaks are mitigated
// by a periodic cleanup interval.
const memoryStore = new Map(); // ip -> { count, resetTime }

function cleanupMemoryStore() {
  const now = Date.now();
  for (const [ip, record] of memoryStore.entries()) {
    if (now > record.resetTime) {
      memoryStore.delete(ip);
    }
  }
}
/* [AUDIT FIX 2026-09-18 R3] serverless 冻结/复用模型下模块级 setInterval
   不可靠且挂住事件循环。改为惰性清理：每次写入时若距上次清理超 5 分钟则顺带执行。 */
let _lastCleanup = 0;
function lazyCleanupMemoryStore(now) {
  if (now - _lastCleanup > 5 * 60 * 1000) {
    _lastCleanup = now;
    cleanupMemoryStore();
  }
}

// ── IP extraction ─────────────────────────────────────────────────────────
// [M-12 FIX] 代理头默认不受信任：客户端可伪造 x-real-ip / x-forwarded-for
// 无限轮换绕过限流。默认仅取 TCP 对端地址；仅在 TRUST_PROXY=true（部署于
// 会剥离/覆写这些头的可信反向代理之后）时才信任代理头。
/* [AUDIT FIX 2026-09-18 R3-C3] 原实现默认只取 socket.remoteAddress——
   Vercel serverless 上该值恒为 undefined → 所有客户端共享 'unknown' 桶，
   任一攻击者即可让全站 429。Vercel 边缘会覆写代理头（客户端伪造的会被
   平台剥离），VERCEL 环境下可信代理头。 */
const TRUST_PROXY = process.env.TRUST_PROXY === 'true' || !!process.env.VERCEL;

/**
 * [P2-2 FIX] 校验并归一化客户端 IP：
 *   - 只接受 net.isIP() 认得的合法 IP（IPv4 / IPv6）；
 *   - IPv4-mapped IPv6（::ffff:1.2.3.4）归一化为 IPv4；
 *   - 非法值一律回落到 TCP 对端地址，不再原样进入 Redis 计数键。
 */
function _normalizeIp(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const bare = trimmed.replace(/^::ffff:/i, '');
  if (net.isIP(bare) === 0) return null;
  return bare;
}

function getClientIp(req) {
  const remote = _normalizeIp(req.socket?.remoteAddress);
  if (!TRUST_PROXY) return remote || 'unknown';

  // Vercel 边缘会覆写 x-real-ip（客户端伪造的会被平台剥离）→ 优先信任
  const realIp = _normalizeIp(req.headers?.['x-real-ip']);
  if (realIp) return realIp;

  /* [P2-2 FIX] x-forwarded-for 取「最后一跳」：最靠近服务器的一跳由受信代理写入，
     客户端自填的前面几跳不可信。原实现取 [0]（客户端可控）→ 可任意轮换 IP
     绕过限流。非法值一律回落到对端地址。 */
  const xff = req.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim() !== '') {
    const entries = xff.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');
    if (entries.length > 0) {
      const lastHop = _normalizeIp(entries[entries.length - 1]);
      if (lastHop) return lastHop;
    }
  }

  return remote || 'unknown';
}

// ── Fixed-window counter logic (Redis) ────────────────────────────────────
async function checkRateLimitRedis(ip, now, opts) {
  const client = getRedisClient();
  if (!client || !redisAvailable) return null; // let caller fall back

  const { max, window, prefix } = opts;
  const windowStart = Math.floor(now / 1000 / window) * window;
  const key = `${prefix}:${ip}:${windowStart}`;
  const script = `
    local count = redis.call('INCR', KEYS[1])
    if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
    return count
  `;

  try {
    // INCR + EXPIRE is atomic: a crash or EXPIRE error cannot leave a
    // permanently blocked key behind.
    const count = await client.eval(script, 1, key, window + 1);
    if (count > max) {
      return { allowed: false, count };
    }
    return { allowed: true, count };
  } catch (err) {
    console.warn('[RateLimit] Redis pipeline failed:', err.message);
    return null; // fallback to memory
  }
}

// ── Fixed-window counter logic (Memory) ─────────────────────────────────────
function checkRateLimitMemory(ip, now, opts) {
  lazyCleanupMemoryStore(now); // [R3] 替代模块级 setInterval
  const { max, window, prefix } = opts;
  const key = `${prefix}:${ip}`;
  const record = memoryStore.get(key);
  if (!record || now > record.resetTime) {
    // First request in a new window
    memoryStore.set(key, {
      count: 1,
      resetTime: now + window * 1000,
    });
    return { allowed: true, count: 1 };
  }
  record.count++;
  if (record.count > max) {
    return { allowed: false, count: record.count };
  }
  return { allowed: true, count: record.count };
}

// ── Public API: checkRateLimit ────────────────────────────────────────────
// opts: { max, window(秒), prefix } — 端点可施加比全局更严的独立配额
// （独立 prefix = 独立计数桶；Redis 后端跨实例一致，内存降级仅单实例）
async function checkRateLimit(req, res, opts = {}) {
  const { max = RATE_LIMIT_MAX, window = RATE_LIMIT_WINDOW, prefix = 'ratelimit' } = opts;
  const ip = getClientIp(req);
  const now = Date.now();
  const o = { max, window, prefix };

  // Try Redis first
  let result = await checkRateLimitRedis(ip, now, o);
  if (result === null) {
    // Fallback to memory
    result = checkRateLimitMemory(ip, now, o);
  }

  if (!result.allowed) {
    const retryAfter = Math.ceil(window - ((now / 1000) % window));
    res.setHeader('Retry-After', retryAfter);
    /* [P2-5 FIX] 统一错误信封 {code, message, details?}：限流信息收进 details，
       客户端只需解析一种错误形状。 */
    const { sendError } = require('../_lib/utils'); // 延迟 require：避免与 utils 循环依赖
    sendError(res, 429, 'RATE_LIMITED', 'Rate limit exceeded. Try again later.', {
      retryAfter,
      limit: max,
      window,
    });
    return false;
  }

  // Optional: expose rate-limit headers for client awareness
  res.setHeader('X-RateLimit-Limit', max);
  res.setHeader('X-RateLimit-Remaining', Math.max(0, max - result.count));
  return true;
}

// ── Express-style middleware ──────────────────────────────────────────────
function rateLimit(req, res, next) {
  checkRateLimit(req, res).then((allowed) => {
    if (allowed) next();
  });
}

// ── Exports ───────────────────────────────────────────────────────────────
module.exports = {
  checkRateLimit,
  rateLimit,
  getClientIp,
  // Utilities for testing / introspection
  getRedisClient,
  getMemoryStore: () => memoryStore,
  getConfig: () => ({ REDIS_URL, RATE_LIMIT_WINDOW, RATE_LIMIT_MAX }),
};
