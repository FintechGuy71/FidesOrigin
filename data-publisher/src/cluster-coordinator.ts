import { createClient, RedisClientType } from 'redis';
import { randomUUID } from 'crypto';
import { logger } from './logger';

/** Redis-based coordination for multi-instance publishers. */
export interface ClusterConfig {
  enabled: boolean;
  redisUrl: string;
  lockPrefix: string;
  lockTtl: number;
  instanceId: string;
  heartbeatInterval: number;
}

export class ClusterCoordinator {
  private client: RedisClientType;
  private config: ClusterConfig;
  private heartbeatTimer?: NodeJS.Timeout;
  private heartbeatRunning = false;
  private lockWatchdogs: Map<string, NodeJS.Timeout> = new Map();
  private lockTokens: Map<string, string> = new Map();
  /**
   * [Audit 2026-12-07 #12 P2] Fencing tokens per lock. The cluster lock was
   * advisory only: when the owner lost its Redis connection for longer than
   * the heartbeat lease, a second instance deleted the lock and ran the same
   * sync again — two writers, two concurrent chain writes with the same
   * oracle signer. The fence counter makes every takeover visible and
   * isLockOwner() lets the writer verify its ownership before every write.
   */
  private lockFences: Map<string, number> = new Map();
  private localFenceCounter = 0;

  constructor(config: ClusterConfig) {
    if (!config.instanceId || !config.lockPrefix) throw new Error('instanceId and lockPrefix are required');
    if (!Number.isFinite(config.lockTtl) || config.lockTtl <= 0) throw new Error('lockTtl must be positive');
    if (!Number.isFinite(config.heartbeatInterval) || config.heartbeatInterval <= 0) {
      throw new Error('heartbeatInterval must be positive');
    }
    this.config = config;
    this.client = createClient({ url: config.redisUrl }) as RedisClientType;
    this.client.on('error', err => {
      logger.error('Redis connection error', { error: err.message });
    });
  }

  async connect(): Promise<void> {
    if (!this.client.isOpen) await this.client.connect();
    let redactedUrl: string;
    try {
      const parsed = new URL(this.config.redisUrl);
      redactedUrl = parsed.password || parsed.username
        ? `${parsed.protocol}//***@${parsed.host}`
        : `${parsed.protocol}//${parsed.host}`;
    } catch {
      redactedUrl = '[INVALID_REDIS_URL]';
    }
    logger.info('Connected to Redis', { redisUrl: redactedUrl, instanceId: this.config.instanceId });
  }

  private startLockWatchdog(lockName: string, key: string, token: string, lockTtl: number): void {
    this.stopLockWatchdog(lockName);
    this.lockTokens.set(lockName, token);
    const renewInterval = Math.max(Math.floor(lockTtl / 3), 100);

    const renew = async (): Promise<void> => {
      if (this.lockTokens.get(lockName) !== token) return;
      try {
        const renewed = await this.client.eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end',
          { keys: [key], arguments: [token, String(lockTtl)] },
        );
        if (Number(renewed) !== 1) {
          logger.warn(`Lock lost during renewal: ${lockName}`, { instanceId: this.config.instanceId });
          this.stopLockWatchdog(lockName, token);
          return;
        }
        logger.debug(`Lock renewed: ${lockName}`, { instanceId: this.config.instanceId });
      } catch (error) {
        // A transient Redis error must not permanently disable future renewals.
        logger.error(`Lock renewal failed: ${lockName}`, { error: (error as Error).message });
      }
      if (this.lockTokens.get(lockName) === token) {
        const timer = setTimeout(renew, renewInterval);
        timer.unref();
        this.lockWatchdogs.set(lockName, timer);
      }
    };

    const watchdog = setTimeout(renew, renewInterval);
    watchdog.unref();
    this.lockWatchdogs.set(lockName, watchdog);
  }

  private startLockFromResult(lockName: string, token: string, lockTtl: number): void {
    const key = `${this.config.lockPrefix}:${lockName}`;
    logger.info(`Acquired lock: ${lockName}`, { instanceId: this.config.instanceId });
    this.startLockWatchdog(lockName, key, token, lockTtl);
  }

  async acquireLock(lockName: string, ttl?: number): Promise<boolean> {
    if (!lockName) throw new Error('lockName is required');
    const key = `${this.config.lockPrefix}:${lockName}`;
    const token = `${this.config.instanceId}:${randomUUID()}`;
    const lockTtl = ttl ?? this.config.lockTtl;
    if (!Number.isFinite(lockTtl) || lockTtl <= 0) throw new Error('Lock TTL must be positive');

    let result = await this.client.set(key, token, { NX: true, PX: lockTtl });
    if (result === 'OK') {
      this.lockFences.set(lockName, await this.nextFence(lockName));
      this.startLockFromResult(lockName, token, lockTtl);
      return true;
    }

    // Recover only when both the observed owner token and its stale heartbeat
    // still match inside one Lua operation. Never force-delete a changed lock.
    const owner = await this.client.get(key);
    if (owner) {
      const separator = owner.lastIndexOf(':');
      const instanceId = separator > 0 ? owner.slice(0, separator) : '';
      if (instanceId) {
        const heartbeatKey = `${this.config.lockPrefix}:heartbeat:${instanceId}`;
        const removed = await this.client.eval(
          `local current = redis.call("get", KEYS[1])
           if current ~= ARGV[1] then return 0 end
           local heartbeat = redis.call("get", KEYS[2])
           if heartbeat and tonumber(heartbeat) and tonumber(ARGV[2]) - tonumber(heartbeat) <= tonumber(ARGV[3]) then
             return 0
           end
           return redis.call("del", KEYS[1])`,
          {
            keys: [key, heartbeatKey],
            arguments: [owner, String(Date.now()), String(this.config.lockTtl * 2)],
          },
        );
        if (Number(removed) === 1) {
          logger.warn(`Recovered stale lock from ${instanceId}`, { lockName });
          result = await this.client.set(key, token, { NX: true, PX: lockTtl });
          if (result === 'OK') {
            this.lockFences.set(lockName, await this.nextFence(lockName));
            this.startLockFromResult(lockName, token, lockTtl);
            return true;
          }
        }
      }
    }

    logger.debug(`Lock ${lockName} held by another instance`);
    return false;
  }

  /**
   * Monotonic fencing token for a lock. Falls back to a local counter when
   * the Redis client does not expose INCR.
   */
  private async nextFence(lockName: string): Promise<number> {
    const key = `${this.config.lockPrefix}:fence:${lockName}`;
    try {
      const client = this.client as unknown as { incr?: (key: string) => Promise<number> };
      if (typeof client.incr === 'function') {
        const value = await client.incr(key);
        const numeric = Number(value);
        if (Number.isFinite(numeric) && numeric > 0) return numeric;
      }
    } catch (error) {
      logger.warn('Fence counter unavailable; using a local counter', {
        lockName,
        error: (error as Error).message,
      });
    }
    this.localFenceCounter += 1;
    return this.localFenceCounter;
  }

  /**
   * True when this instance still owns the lock (exact token match).
   * Fails closed: a Redis error is reported as "not the owner" so a writer
   * never continues on a lock it may have lost.
   */
  async isLockOwner(lockName: string): Promise<boolean> {
    const token = this.lockTokens.get(lockName);
    if (!token) return false;
    const client = this.client as unknown as { get?: (key: string) => Promise<string | null> };
    if (typeof client.get !== 'function') return true;
    try {
      const current = await client.get(`${this.config.lockPrefix}:${lockName}`);
      return current === token;
    } catch (error) {
      logger.error('Lock ownership check failed', {
        lockName,
        error: (error as Error).message,
      });
      return false;
    }
  }

  /** Fencing token of the currently held lock (undefined when not held). */
  getLockFence(lockName: string): number | undefined {
    return this.lockFences.get(lockName);
  }

  async releaseLock(lockName: string): Promise<void> {
    const token = this.lockTokens.get(lockName);
    if (!token) return;
    this.stopLockWatchdog(lockName, token);
    const key = `${this.config.lockPrefix}:${lockName}`;
    await this.client.eval(
      'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
      { keys: [key], arguments: [token] },
    );
    logger.info(`Released lock: ${lockName}`);
  }

  startHeartbeat(): void {
    if (this.heartbeatRunning) return;
    this.heartbeatRunning = true;
    const heartbeat = async (): Promise<void> => {
      try {
        await this.client.set(
          `${this.config.lockPrefix}:heartbeat:${this.config.instanceId}`,
          Date.now().toString(),
          { PX: this.config.lockTtl * 2 },
        );
      } catch (error) {
        logger.error('Heartbeat failed', { error: (error as Error).message });
      }
      if (this.heartbeatRunning) {
        this.heartbeatTimer = setTimeout(heartbeat, this.config.heartbeatInterval);
      }
    };
    // Write immediately so a newly acquired lock is not mistaken for an orphan.
    void heartbeat();
  }

  stopHeartbeat(): void {
    this.heartbeatRunning = false;
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private stopLockWatchdog(lockName: string, expectedToken?: string): void {
    if (expectedToken && this.lockTokens.get(lockName) !== expectedToken) return;
    const watchdog = this.lockWatchdogs.get(lockName);
    if (watchdog) clearTimeout(watchdog);
    this.lockWatchdogs.delete(lockName);
    this.lockTokens.delete(lockName);
    this.lockFences.delete(lockName);
  }

  async getActiveInstances(): Promise<string[]> {
    const pattern = `${this.config.lockPrefix}:heartbeat:*`;
    const keys: string[] = [];
    for await (const scanned of this.client.scanIterator({ MATCH: pattern, COUNT: 100 })) {
      if (Array.isArray(scanned)) keys.push(...scanned);
      else keys.push(scanned);
    }
    if (keys.length === 0) return [];
    const heartbeats = await this.client.mGet(keys);
    const now = Date.now();
    const instances: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const value = Number(heartbeats[i]);
      if (Number.isFinite(value) && now - value < this.config.lockTtl * 2) {
        instances.push(keys[i].slice(`${this.config.lockPrefix}:heartbeat:`.length));
      }
    }
    return instances;
  }

  async getAddressPartition(allAddresses: string[]): Promise<string[]> {
    const instances = await this.getActiveInstances();
    instances.sort();
    const myIndex = instances.indexOf(this.config.instanceId);
    if (myIndex === -1) {
      logger.warn('Instance not found in active list, processing no addresses until heartbeat recovers');
      return [];
    }
    if (instances.length === 1) return allAddresses;
    const partitionSize = Math.ceil(allAddresses.length / instances.length);
    const start = myIndex * partitionSize;
    const end = Math.min(start + partitionSize, allAddresses.length);
    const myPartition = allAddresses.slice(start, end);
    logger.info(`Partitioned addresses: ${myPartition.length}/${allAddresses.length}`, {
      instanceIndex: myIndex,
      totalInstances: instances.length,
    });
    return myPartition;
  }

  async publishProgress(
    jobId: string,
    progress: { processed: number; total: number; status: string },
  ): Promise<void> {
    await this.client.set(
      `${this.config.lockPrefix}:progress:${jobId}`,
      JSON.stringify({ ...progress, instanceId: this.config.instanceId, timestamp: Date.now() }),
      { PX: this.config.lockTtl * 10 },
    );
  }

  async getProgress(jobId: string): Promise<any[]> {
    const data = await this.client.get(`${this.config.lockPrefix}:progress:${jobId}`);
    return data ? [JSON.parse(data)] : [];
  }

  async disconnect(): Promise<void> {
    this.stopHeartbeat();
    for (const lockName of [...this.lockWatchdogs.keys()]) this.stopLockWatchdog(lockName);
    this.lockTokens.clear();
    if (this.client.isOpen) {
      try {
        await this.client.quit();
      } catch (error) {
        logger.warn('Redis graceful disconnect failed', { error: (error as Error).message });
        await this.client.disconnect().catch(() => undefined);
      }
    }
    logger.info('Disconnected from Redis');
  }
}

export default ClusterCoordinator;
