import { createClient, ErrorReply, RedisClientType } from 'redis';
import { randomUUID } from 'crypto';
import logger from './logger';
import { config } from './config';
import { isDeferredError } from './deferred';

/** Redis Streams at-least-once queue shared with the backend. */
export interface RiskUpdatePayload {
  address: string;
  score: number;
  tier: string;
  chain?: string;
  /**
   * Explicit sanction flag.
   * [Audit 2026-12-07 #12 P1] Omitting it used to clear the on-chain sanction
   * flag (the subscriber hard-coded isSanctioned:false and the contract
   * overwrites profile.sanctioned). When absent the publisher now keeps the
   * on-chain value; only an explicit boolean overwrites it.
   */
  isSanctioned?: boolean;
  /**
   * Explicit backend patches replace the tags. A publisher retry carries
   * only collected additions and must preserve the rest of the profile.
   */
  tags?: string[];
  tagsOnly?: true;
}

/** Optional extras for publishRiskUpdate. */
export interface RiskUpdateOptions extends Pick<RiskUpdatePayload, 'isSanctioned' | 'tags' | 'tagsOnly'> {
  /** Delay the delivery by this many milliseconds (contract frequency limit). */
  delayMs?: number;
}

export interface MessageEnvelope {
  type: string;
  payload: RiskUpdatePayload | Record<string, any>;
  timestamp: number;
  source: string;
  message_id: string;
  retry_count?: number;
}

export interface MessageHandler {
  (message: MessageEnvelope): Promise<void>;
}

export interface DLQEntry {
  message: MessageEnvelope;
  reason: string;
  failed_at: number;
}

const STREAM_KEY = 'fides:stream:risk_updates';
const CONSUMER_GROUP = 'fides:cg:publisher';
const CONSUMER_NAME = `consumer-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const DLQ_KEY = 'fides:mq:dlq';
/**
 * Sorted set of messages whose delivery is postponed (contract frequency
 * limit, UpdateTooFrequent). Redis streams have no native delay, so the
 * message is parked here with its due timestamp as the score and re-published
 * to the stream once it is due.
 */
const DEFERRED_KEY = 'fides:mq:deferred';
const DEFERRED_POLL_MS = 5000;
const DEFERRED_BATCH_SIZE = 50;
const MAX_RETRY_COUNT = 3;
/**
 * Maximum length of the risk-update stream.
 * [Audit 2026-12-07 #12 P3] Every XADD used to append without a TRIM, so the
 * stream grew without bound (the backend trims the same stream to 10 000).
 * ~ is the approximate trimming strategy: Redis only trims whole macro nodes.
 */
const STREAM_MAXLEN = 10000;

/** XADD trim options: approximate MAXLEN trimming keeps the stream bounded. */
const XADD_TRIM_OPTIONS = {
  TRIM: { strategy: 'MAXLEN' as const, strategyModifier: '~' as const, threshold: STREAM_MAXLEN },
};
const RETRY_STATE_TTL_SECONDS = 24 * 60 * 60;
const RECLAIM_IDLE_MS = 60_000;
const REDIS_FAILURE_WINDOW_MS = 3 * RECLAIM_IDLE_MS;
type RedisStep = 'claim' | 'flush' | 'counter' | 'ack' | 'spent' | 'dlq' | 'defer';

interface DeliveryRecovery {
  expires: number;
  completed?: true;
  spent?: number;
  firstDeferred?: true;
}

export class MessageQueue {
  private redis: RedisClientType | null = null;
  private redisConnection: Promise<RedisClientType> | null = null;
  private handlers: Map<string, MessageHandler[]> = new Map();
  private isRunning: boolean = false;
  private readInterval: NodeJS.Timeout | null = null;
  private isPolling: boolean = false;
  private activePoll: Promise<void> | null = null;
  private startPromise: Promise<void> | null = null;
  private subscriberStartedAt: number = 0;
  private lastPollSuccess: number = 0;
  private lastPollError?: string;
  private deferTimer: NodeJS.Timeout | null = null;
  private deferInFlight: Promise<void> | null = null;
  // Only incomplete Redis bookkeeping is retained. Never cache payloads.
  private readonly recovery = new Map<string, DeliveryRecovery>();
  private readonly redisFailures = new Map<RedisStep, { at: number; repeated: boolean }>();

  private redisFailure(step: RedisStep): void {
    const last = this.redisFailures.get(step);
    const at = Date.now();
    this.redisFailures.set(step, { at, repeated: !!last && at - last.at <= REDIS_FAILURE_WINDOW_MS });
  }

  private async getRedis(): Promise<RedisClientType> {
    if (this.redis) return this.redis;
    if (!this.redisConnection) {
      const connection = (async (): Promise<RedisClientType> => {
        const client = createClient({ url: config.cluster.redisUrl }) as RedisClientType;
        client.on('error', err => {
          logger.error('Message queue Redis error', { error: err.message });
        });
        try {
          await client.connect();
          this.redis = client;
          return client;
        } catch (error) {
          if (client.isOpen) await client.disconnect().catch(() => undefined);
          throw error;
        }
      })().finally(() => {
        this.redisConnection = null;
      });
      this.redisConnection = connection;
    }
    return this.redisConnection!;
  }

  isHealthy(): boolean {
    if (!this.isRunning || !this.redis || !this.redis.isOpen) return false;
    // A successful idle read says nothing about a blocked claim or handoff.
    // Forget isolated incidents when the operation succeeds or goes quiet.
    for (const { at, repeated } of this.redisFailures.values()) {
      if (repeated && Date.now() - at <= REDIS_FAILURE_WINDOW_MS) return false;
    }
    const lastProgress = this.lastPollSuccess || this.subscriberStartedAt;
    // 链上确认本身允许 120s；在途批次使用 180s 卡死阈值，空闲轮询仍按 10s。
    const stallBudget = this.isPolling ? 180000 : 10000;
    if (Date.now() - lastProgress > stallBudget) return false;
    return !this.lastPollError || Date.now() - this.lastPollSuccess < 5000;
  }

  private async ensureConsumerGroup(): Promise<void> {
    const redis = await this.getRedis();
    try {
      await redis.xGroupCreate(STREAM_KEY, CONSUMER_GROUP, '0', { MKSTREAM: true });
      logger.info('Redis Stream consumer group created', { group: CONSUMER_GROUP });
    } catch (err: any) {
      if (!err.message?.includes('BUSYGROUP')) throw err;
    }
  }

  /** Only idle, zero-pending consumers are stale; active peers are never deleted. */
  private async removeStaleConsumers(): Promise<void> {
    const redis = await this.getRedis();
    const consumers = await redis.xInfoConsumers(STREAM_KEY, CONSUMER_GROUP);
    for (const consumer of consumers) {
      if (consumer.name === CONSUMER_NAME || consumer.pending > 0 || consumer.idle < RECLAIM_IDLE_MS) {
        continue;
      }
      await redis.xGroupDelConsumer(STREAM_KEY, CONSUMER_GROUP, consumer.name);
      logger.info('Removed stale Redis Stream consumer', { consumer: consumer.name, idle: consumer.idle });
    }
  }

  /**
   * Publish a risk update.
   *
   * [Audit 2026-12-07 #12 P1] `chain` used to default to the hard-coded
   * string 'sepolia', so on CHAIN_ID=1 the publisher produced messages that
   * the very own chain gate rejected. The chain is now a required argument and
   * is derived from config.publisher.chainId through the shared chain table.
   *
   * `isSanctioned`/`tags` are only included when the caller knows them;
   * when they are absent the subscriber keeps the on-chain values.
   */
  async publishRiskUpdate(
    address: string,
    score: number,
    tier: string,
    chain: string,
    source: string = 'publisher',
    options: RiskUpdateOptions = {},
  ): Promise<string> {
    if (typeof chain !== 'string' || !chain.trim()) {
      throw new Error('chain is required and must be a non-empty string');
    }
    const payload: RiskUpdatePayload = { address, score, tier, chain };
    if (typeof options.isSanctioned === 'boolean') payload.isSanctioned = options.isSanctioned;
    if (Array.isArray(options.tags)) payload.tags = options.tags.map((tag) => String(tag));
    if (options.tagsOnly) payload.tagsOnly = true;

    const message: MessageEnvelope = {
      type: 'risk_update',
      payload,
      timestamp: Math.floor(Date.now() / 1000),
      source,
      message_id: randomUUID(),
      retry_count: 0,
    };

    const serialized = JSON.stringify(message);
    if (options.delayMs && options.delayMs > 0) {
      await this.deferMessage(serialized, options.delayMs);
      logger.info('Message deferred on publish', {
        source,
        address,
        score,
        tier,
        chain,
        delayMs: options.delayMs,
      });
      return message.message_id;
    }

    const redis = await this.getRedis();
    const id = await redis.xAdd(STREAM_KEY, '*', { data: serialized }, XADD_TRIM_OPTIONS);
    if (typeof id !== 'string' || !/^\d+-\d+$/.test(id) || id === '0-0') {
      throw new Error('Invalid stream write acknowledgement');
    }
    logger.info('Message published to Redis Stream', {
      stream: STREAM_KEY,
      messageId: id,
      source,
      address,
      score,
      tier,
      chain,
      isSanctioned: payload.isSanctioned,
      hasTags: Array.isArray(payload.tags),
    });
    return id;
  }

  /**
   * Park a serialized envelope until it is due.
   * The envelope is the sorted-set member, so re-deferring the same envelope
   * simply moves its due time instead of creating a duplicate.
   */
  private async deferMessage(serialized: string, delayMs: number): Promise<void> {
    const redis = await this.getRedis();
    const dueAt = Date.now() + Math.max(0, Math.floor(delayMs));
    const added = await redis.zAdd(DEFERRED_KEY, { score: dueAt, value: serialized });
    // A zero reply updates the due time of an existing sorted-set member.
    if (added !== 0 && added !== 1) throw new Error('Invalid deferred write acknowledgement');
  }

  /**
   * Defer an existing envelope (used when the contract rejects a write with
   * UpdateTooFrequent). The message is NOT counted as a failed attempt.
   */
  async deferEnvelope(envelope: MessageEnvelope, delayMs: number): Promise<void> {
    const serialized = JSON.stringify(envelope);
    await this.deferMessage(serialized, delayMs);
    logger.info('Message deferred', {
      messageId: envelope.message_id,
      address: (envelope.payload as any)?.address,
      delayMs,
    });
  }

  /** Transfer only a delivery that is still pending for this consumer. */
  private async deferDelivery(streamId: string, envelope: MessageEnvelope, delayMs: number): Promise<void> {
    const redis = await this.getRedis();
    const dueAt = Date.now() + Math.max(0, Math.floor(delayMs));
    const delivery = {
      keys: [STREAM_KEY, DEFERRED_KEY],
      arguments: [CONSUMER_GROUP, CONSUMER_NAME, streamId, String(dueAt), JSON.stringify(envelope)],
    };
    let moved: unknown;
    try {
      // Validate the group, exact ID, owner and both commands before the
      // first write. Lua does not roll back ZADD on an XACK permission error.
      moved = await redis.eval(
        `local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)
         if #pending ~= 1 or pending[1][1] ~= ARGV[3] or pending[1][2] ~= ARGV[2] then
           return 0
         end
         if not redis.acl_check_cmd
           or not redis.acl_check_cmd('XACK', KEYS[1], ARGV[1], ARGV[3])
           or not redis.acl_check_cmd('ZADD', KEYS[2], ARGV[4], ARGV[5]) then
           return redis.error_reply('NOPERM deferred transfer denied')
         end
         redis.call('ZADD', KEYS[2], ARGV[4], ARGV[5])
         return redis.call('XACK', KEYS[1], ARGV[1], ARGV[3])`,
        delivery
      );
    } catch (error) {
      if (error instanceof ErrorReply) throw error;
    }
    if (moved === 0) {
      logger.warn('Deferred delivery no longer owned by this consumer', { streamId });
      return;
    }
    if (moved !== 1) {
      // The response can be lost after both commands completed. Check the
      // exact envelope and due time without issuing another transfer.
      const confirmed = await redis.eval(
        `local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)
         local due = redis.call('ZSCORE', KEYS[2], ARGV[5])
         if #pending == 0 and due and tonumber(due) == tonumber(ARGV[4]) then return 1 end
         return 0`,
        delivery
      );
      if (confirmed !== 1) throw new Error('Deferred delivery requires reconciliation');
    }
    await this.clearRetryMetadata(redis, streamId);
    logger.info('Pending delivery transferred to deferred queue', { streamId, dueAt });
  }

  /** Re-publish every deferred envelope whose due time has passed. */
  private async flushDeferred(): Promise<void> {
    const redis = await this.getRedis();
    // Select, append and remove within one Redis operation. A lost reply
    // or another poller cannot cause replay of a completed move. Lua does
    // not roll back earlier commands on error, so check removal permission
    // up front and always append before removing a member.
    const moved = await redis.eval(
      `local due = redis.call('ZRANGEBYSCORE', KEYS[1], 0, ARGV[1], 'LIMIT', 0, ARGV[2])
       if #due > 0 and redis.acl_check_cmd and not redis.acl_check_cmd('ZREM', KEYS[1], due[1]) then
         return redis.error_reply('NOPERM deferred queue removal denied')
       end
       for _, member in ipairs(due) do
         redis.call('XADD', KEYS[2], 'MAXLEN', '~', ARGV[3], '*', 'data', member)
         redis.call('ZREM', KEYS[1], member)
       end
       return #due`,
      {
        keys: [DEFERRED_KEY, STREAM_KEY],
        arguments: [String(Date.now()), String(DEFERRED_BATCH_SIZE), String(STREAM_MAXLEN)],
      }
    );
    if (typeof moved !== 'number' || !Number.isInteger(moved) || moved < 0 || moved > DEFERRED_BATCH_SIZE) {
      throw new Error('Unknown deferred transfer outcome. Check Redis before replaying.');
    }
    if (moved) logger.info('Deferred messages re-published', { count: moved });
  }

  private startDeferPoller(): void {
    if (this.deferTimer) return;
    this.deferTimer = setInterval(() => {
      if (this.deferInFlight) return;
      const operation = this.flushDeferred()
        .then(() => { this.redisFailures.delete('flush'); })
        .catch((error) => {
          this.redisFailure('flush');
          logger.error('Deferred message flush failed', { error: (error as Error).message });
        })
        .finally(() => {
          if (this.deferInFlight === operation) this.deferInFlight = null;
        });
      this.deferInFlight = operation;
    }, DEFERRED_POLL_MS);
    this.deferTimer.unref();
  }

  private stopDeferPoller(): void {
    if (this.deferTimer) {
      clearInterval(this.deferTimer);
      this.deferTimer = null;
    }
  }

  async publishCustom(
    messageType: string,
    payload: Record<string, any>,
    source: string = 'publisher',
  ): Promise<string> {
    const message: MessageEnvelope = {
      type: messageType,
      payload,
      timestamp: Math.floor(Date.now() / 1000),
      source,
      message_id: randomUUID(),
      retry_count: 0,
    };
    const redis = await this.getRedis();
    const id = await redis.xAdd(STREAM_KEY, '*', { data: JSON.stringify(message) }, XADD_TRIM_OPTIONS);
    logger.info('Custom message published to Redis Stream', {
      stream: STREAM_KEY,
      messageId: id,
      type: messageType,
      source,
    });
    return id;
  }

  private retryKey(streamId: string): string {
    return `fides:mq:delivery:${CONSUMER_GROUP}:${streamId}`;
  }

  private async clearRetryMetadata(redis: RedisClientType, streamId: string): Promise<void> {
    this.recovery.delete(streamId);
    try {
      const key = this.retryKey(streamId);
      await redis.del([key, key + ':reserved']);
    } catch {
      logger.warn('Failed to clean retry metadata; TTL remains enforced', { streamId });
    }
  }

  async acknowledgeMessage(streamId: string): Promise<boolean> {
    const redis = await this.getRedis();
    const result = await redis.xAck(STREAM_KEY, CONSUMER_GROUP, streamId);
    if (result > 0) {
      this.redisFailures.delete('ack');
      await this.clearRetryMetadata(redis, streamId);
      logger.debug('Message acknowledged', { streamId });
    }
    return result > 0;
  }

  private remember(streamId: string, state: Omit<DeliveryRecovery, 'expires'>): void {
    this.recovery.delete(streamId);
    this.recovery.set(streamId, { ...state, expires: Date.now() + RETRY_STATE_TTL_SECONDS * 1000 });
  }

  private async finishSuccessfulDelivery(streamId: string, recovering: boolean): Promise<void> {
    if (!recovering) {
      try {
        if (await this.acknowledgeMessage(streamId)) return;
      } catch { /* Resolve the pending ID before another ACK. */ }
    }
    this.remember(streamId, { completed: true });
    try {
      const redis = await this.getRedis();
      // The ACK may already have committed. If it is refused, leave a
      // completion marker for the next owner, even after process restart.
      const done = await redis.eval(
        `local p = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)
         if #p == 0 then return 1 end
         if p[1][1] ~= ARGV[3] or p[1][2] ~= ARGV[2] then return 0 end
         if redis.acl_check_cmd('XACK', KEYS[1], ARGV[1], ARGV[3]) then
           return redis.call('XACK', KEYS[1], ARGV[1], ARGV[3])
         end
         redis.call('SET', KEYS[2], 'completed', 'EX', ARGV[4])
         return 0`,
        { keys: [STREAM_KEY, this.retryKey(streamId) + ':reserved'],
          arguments: [CONSUMER_GROUP, CONSUMER_NAME, streamId, String(RETRY_STATE_TTL_SECONDS)] }
      );
      if (done === 1) {
        this.redisFailures.delete('ack');
        return this.clearRetryMetadata(redis, streamId);
      }
    } catch { /* A disconnected consumer can remember completion only locally. */ }
    this.redisFailure('ack');
    logger.error('Successful delivery awaits ACK; reconcile before replay', { streamId });
  }

  private dlqEntry(message: MessageEnvelope, reason: string): DLQEntry {
    return {
      message,
      reason: reason.slice(0, 500),
      failed_at: Math.floor(Date.now() / 1000),
    };
  }

  private async deadLetterDelivery(streamId: string, message: MessageEnvelope, reason: string): Promise<void> {
    const redis = await this.getRedis();
    const delivery = {
      keys: [STREAM_KEY, DLQ_KEY, this.retryKey(streamId) + ':reserved'],
      arguments: [CONSUMER_GROUP, CONSUMER_NAME, streamId, JSON.stringify(this.dlqEntry(message, reason))],
    };
    let moved: unknown;
    try {
      // Redis scripts do not roll back a successful LPUSH on a later ACL error.
      moved = await redis.eval(
        `local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)
         if #pending ~= 1 or pending[1][1] ~= ARGV[3] or pending[1][2] ~= ARGV[2] then
           return 0
         end
         if not redis.acl_check_cmd or not redis.acl_check_cmd('XACK', KEYS[1], ARGV[1], ARGV[3]) then
           return redis.error_reply('NOPERM acknowledgement denied')
         end
         -- A handlerless consumer skips retry counting, so check the prior
         -- owner's completion marker here before touching the dead-letter list.
         if redis.call('GET', KEYS[3]) == 'completed' then
           if redis.call('XACK', KEYS[1], ARGV[1], ARGV[3]) == 1 then return 'completed' end
           return 0
         end
         if not redis.acl_check_cmd('LPUSH', KEYS[2], ARGV[4])
           or not redis.acl_check_cmd('LTRIM', KEYS[2], '0', '999') then
           return redis.error_reply('NOPERM dead-letter transfer denied')
         end
         redis.call('LPUSH', KEYS[2], ARGV[4])
         redis.call('LTRIM', KEYS[2], 0, 999)
         return redis.call('XACK', KEYS[1], ARGV[1], ARGV[3])`,
        delivery
      );
    } catch (error) {
      if (error instanceof ErrorReply) throw error;
    }
    if (moved === 0) {
      logger.warn('Dead-letter delivery no longer owned by this consumer', { streamId });
      return;
    }
    if (moved !== 1 && moved !== 'completed') {
      // A lost reply may follow a successful transfer. Never replay the write.
      moved = await redis.eval(
        `local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)
         if #pending ~= 0 then return 0 end
         if redis.call('GET', KEYS[3]) == 'completed' then return 'completed' end
         local position = redis.call('LPOS', KEYS[2], ARGV[4], 'MAXLEN', 1000)
         if type(position) == 'number' then return 1 end
         return 0`,
        delivery
      );
      if (moved !== 1 && moved !== 'completed') throw new Error('Dead-letter delivery requires reconciliation');
    }
    await this.clearRetryMetadata(redis, streamId);
    if (moved === 'completed') {
      this.redisFailures.delete('ack');
      logger.info('Previously completed delivery acknowledged', { streamId });
      return;
    }
    logger.warn('Pending delivery transferred to DLQ', { streamId, reason });
  }

  async sendToDLQ(message: MessageEnvelope, reason: string): Promise<void> {
    const redis = await this.getRedis();
    const dlqEntry = this.dlqEntry(message, reason);
    await redis.lPush(DLQ_KEY, JSON.stringify(dlqEntry));
    await redis.lTrim(DLQ_KEY, 0, 999);
    logger.warn('Message sent to DLQ', {
      messageId: message.message_id,
      reason: dlqEntry.reason,
      retryCount: message.retry_count || 0,
    });
  }

  async getDLQMessages(limit: number = 100): Promise<DLQEntry[]> {
    if (!Number.isInteger(limit) || limit < 0) throw new Error('limit must be a non-negative integer');
    if (limit === 0) return [];
    const redis = await this.getRedis();
    const messages = await redis.lRange(DLQ_KEY, 0, limit - 1);
    const result: DLQEntry[] = [];
    for (const msgData of messages) {
      try {
        result.push(JSON.parse(msgData));
      } catch (error) {
        logger.error('Failed to parse DLQ message', { error: (error as Error).message });
      }
    }
    return result;
  }

  async retryDLQMessage(messageId: string): Promise<string | null> {
    const redis = await this.getRedis();
    const messages = await redis.lRange(DLQ_KEY, 0, -1);
    for (const msgData of messages) {
      try {
        const entry: DLQEntry = JSON.parse(msgData);
        if (entry.message.message_id !== messageId) continue;
        const retryMessage: MessageEnvelope = {
          ...entry.message,
          retry_count: 0,
          message_id: randomUUID(),
          timestamp: Math.floor(Date.now() / 1000),
        };
        // Publish before removal: an XADD failure must never lose the DLQ entry.
        const id = await redis.xAdd(STREAM_KEY, '*', { data: JSON.stringify(retryMessage) }, XADD_TRIM_OPTIONS);
        const removed = await redis.lRem(DLQ_KEY, 1, msgData);
        if (removed !== 1) logger.warn('DLQ entry changed during retry', { messageId });
        logger.info('DLQ message retried', {
          originalMessageId: messageId,
          newMessageId: retryMessage.message_id,
        });
        return id;
      } catch (error) {
        logger.error('Failed to retry DLQ message', { error: (error as Error).message });
      }
    }
    return null;
  }

  onMessage(type: string, handler: MessageHandler): void {
    if (!type || typeof handler !== 'function') throw new Error('A message type and handler are required');
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type)!.push(handler);
    logger.info('Message handler registered', { type });
  }

  async startSubscriber(): Promise<void> {
    if (this.isRunning) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      try {
        await this.ensureConsumerGroup();
        await this.removeStaleConsumers();
        this.isRunning = true;
        this.subscriberStartedAt = Date.now();
        this.lastPollSuccess = 0;
        this.lastPollError = undefined;
        this.readInterval = setInterval(() => {
          void this.pollSerialized();
        }, 1000);
        this.startDeferPoller();
        logger.info('Redis Stream subscriber started', {
          stream: STREAM_KEY,
          group: CONSUMER_GROUP,
          consumer: CONSUMER_NAME,
        });
      } catch (error) {
        this.isRunning = false;
        throw error;
      }
    })();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async pollSerialized(): Promise<void> {
    if (this.isPolling || !this.isRunning) return;
    this.isPolling = true;
    const operation = this.pollStream();
    this.activePoll = operation;
    try {
      await operation;
      this.lastPollSuccess = Date.now();
      this.lastPollError = undefined;
    } catch (error) {
      this.lastPollError = (error as Error).message;
      logger.error('Stream poll error', { error: this.lastPollError });
    } finally {
      this.isPolling = false;
      if (this.activePoll === operation) this.activePoll = null;
    }
  }

  private async pollStream(): Promise<void> {
    if (!this.isRunning) return;
    const redis = await this.getRedis();
    try {
      const claimed = await redis.xAutoClaim(
        STREAM_KEY,
        CONSUMER_GROUP,
        CONSUMER_NAME,
        RECLAIM_IDLE_MS,
        '0-0',
        { COUNT: 10 },
      );
      this.redisFailures.delete('claim');
      for (const message of claimed.messages || []) {
        if (!message) continue;
        try {
          await this.handleStreamMessage(message.id, message.message || {}, true);
        } catch (error) {
          logger.error('Reclaimed message processing failed', {
            streamId: message.id,
            error: (error as Error).message,
          });
        }
      }
    } catch (error) {
      this.redisFailure('claim');
      logger.warn('Pending stream reclaim failed', { error: (error as Error).message });
    }

    if (!this.isRunning) return;
    const messages = await redis.xReadGroup(
      CONSUMER_GROUP,
      CONSUMER_NAME,
      [{ key: STREAM_KEY, id: '>' }],
      { COUNT: 10, BLOCK: 500 },
    );
    if (!messages) return;
    for (const stream of messages) {
      for (const message of stream.messages) {
        try {
          await this.handleStreamMessage(message.id, message.message);
        } catch (error) {
          // XREADGROUP has already put the entire batch into the PEL.
          logger.error('Stream delivery failed', { streamId: message.id, error: (error as Error).message });
        }
      }
    }
  }

  private parseEnvelope(fields: Record<string, string>): MessageEnvelope {
    const parsed = JSON.parse(fields.data || fields.message || '');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Message envelope must be an object');
    }
    if (typeof parsed.type !== 'string' || !parsed.type) {
      throw new Error('Message envelope type is required');
    }
    if (!parsed.payload || typeof parsed.payload !== 'object' || Array.isArray(parsed.payload)) {
      throw new Error('Message envelope payload must be an object');
    }
    if (parsed.retry_count !== undefined &&
        (!Number.isInteger(parsed.retry_count) || parsed.retry_count < 0)) {
      throw new Error('retry_count must be a non-negative integer');
    }
    return parsed as MessageEnvelope;
  }

  private async nextRetryCount(streamId: string, spent?: number): Promise<number | 'completed'> {
    const redis = await this.getRedis();
    const key = this.retryKey(streamId);
    // Hold the same attempt across a lost EVAL reply. Only a real handler
    // failure consumes it. Both keys expire together, even for old counters
    // which have only part of their original lifetime left.
    // Redis does not roll back INCR if EXPIRE is forbidden later in Lua.
    const result = await redis.eval(
      `local current = redis.call('GET', KEYS[1])
       local held = redis.call('GET', KEYS[2])
       if held == 'completed' then return held end
       if (current and not string.match(current, '^[1-9]%d*$'))
         or (held and held ~= 'spent' and held ~= current) then
         return redis.error_reply('Invalid retry counter state')
       end
       local expiry = redis.call('PEXPIRETIME', KEYS[1])
       local mode = expiry > 0 and 'PXAT' or 'EX'
       local deadline = expiry > 0 and tostring(expiry) or ARGV[1]
       if not redis.acl_check_cmd
         or not redis.acl_check_cmd('INCR', KEYS[1])
         or not redis.acl_check_cmd('EXPIRE', KEYS[1], ARGV[1], 'NX')
         or not redis.acl_check_cmd('SET', KEYS[2], '1', mode, deadline) then
         return redis.error_reply('NOPERM retry counter update denied')
       end
       -- A failed SET may leave the old reservation in place. Advance it
       -- only if its exact count matches the locally witnessed failure.
       if held and held ~= 'spent' and held ~= ARGV[2] then return tonumber(held) end
       local count = redis.call('INCR', KEYS[1])
       redis.call('EXPIRE', KEYS[1], ARGV[1], 'NX')
       redis.call('SET', KEYS[2], tostring(count), mode, deadline)
       return count`,
      { keys: [key, key + ':reserved'], arguments: [String(RETRY_STATE_TTL_SECONDS), String(spent ?? '')] },
    );
    // The Lua script returns the integer from INCR. Coercion could turn a
    // missing or malformed reply into an attempt number or a DLQ decision.
    if (result === 'completed') return result;
    if (typeof result !== 'number' || !Number.isSafeInteger(result) || result < 1) {
      throw new Error('Invalid delivery counter reply');
    }
    return result;
  }

  private async handleStreamMessage(
    streamId: string,
    fields: Record<string, string>,
    reclaimed = false,
  ): Promise<void> {
    for (const [id, state] of this.recovery) {
      if (state.expires > Date.now()) break;
      this.recovery.delete(id);
    }
    const recovery = this.recovery.get(streamId);
    if (recovery?.completed) return this.finishSuccessfulDelivery(streamId, true);
    if (!recovery && this.recovery.size >= STREAM_MAXLEN) {
      logger.error('Delivery recovery buffer full; leaving message pending', { streamId });
      return;
    }
    let envelope: MessageEnvelope;
    try {
      envelope = this.parseEnvelope(fields);
    } catch (error) {
      logger.error('Failed to parse stream message', {
        streamId,
        error: (error as Error).message,
      });
      await this.acknowledgeMessage(streamId);
      return;
    }

    // Preserve the original envelope if there is no handler to retry.
    const handlers = this.handlers.get(envelope.type) || [];
    // A deferred envelope may already carry failures from an earlier stream ID.
    // Keep the handler's historical delivery number separate from that budget.
    let failures = envelope.retry_count ?? 0;
    let reservation: number | undefined;
    if (reclaimed && handlers.length > 0) {
      try {
        const persistentCount = await this.nextRetryCount(streamId, recovery?.spent);
        this.redisFailures.delete('counter');
        if (recovery?.spent) this.redisFailures.delete('spent');
        if (persistentCount === 'completed') return this.finishSuccessfulDelivery(streamId, true);
        reservation = persistentCount;
        if (recovery) delete recovery.spent;
        failures += persistentCount - (recovery?.firstDeferred ? 1 : 0);
        envelope.retry_count = Math.max((envelope.retry_count ?? 0) + 1, persistentCount);
      } catch (error) {
        this.redisFailure('counter');
        // A valid delivery stays in the pending list until its retry budget
        // can be established. The next XAUTOCLAIM will pick it up again.
        logger.error('Cannot verify delivery counter; leaving message pending', {
          streamId,
          error: error instanceof Error ? error.message : 'Counter unavailable',
        });
        return;
      }
    }

    // [Audit 2026-12-07 #12 P3] Single DLQ decision point.
    //
    // The previous code checked the retry limit twice: once before the
    // handlers ran and once after they failed. The second check could never
    // be true (retry_count is not mutated in between), so a message whose
    // handler kept failing was only ever DLQ'd on a *later* delivery, and
    // the two branches disagreed about when that happened.
    //
    // There is now exactly one decision point: a message that has already
    // exhausted its retries is dead-lettered immediately (without running the
    // handlers again); every other failure leaves the message pending for the
    // reclaim path, which is what raises retry_count.
    const retriesExhausted = failures >= MAX_RETRY_COUNT;

    logger.debug('Stream message received', {
      streamId,
      messageId: envelope.message_id,
      type: envelope.type,
      source: envelope.source,
    });
    if (handlers.length === 0 || retriesExhausted) {
      if (handlers.length) envelope.retry_count = failures;
      const reason = handlers.length === 0 ? 'No handler registered' : 'Max processing attempts exceeded';
      try {
        await this.deadLetterDelivery(streamId, envelope, reason);
        this.redisFailures.delete('dlq');
      } catch {
        this.redisFailure('dlq');
        logger.error('Dead-letter transfer unconfirmed; check pending and dead-letter queues', { streamId, reason });
      }
      return;
    }

    let allSucceeded = true;
    let lastError = 'Message handler failed';
    let deferredError: { retryAfterMs: number; message: string } | undefined;
    for (const handler of handlers) {
      try {
        await handler(envelope);
      } catch (error) {
        // [Audit 2026-12-07 #12 P1] A contract frequency-limit rejection
        // (UpdateTooFrequent) is a scheduling problem, not a failure: the
        // message is parked until the interval expires instead of being
        // retried every 60s and pushed to the DLQ.
        if (isDeferredError(error)) {
          deferredError = {
            retryAfterMs: (error as any).retryAfterMs,
            message: (error as Error).message,
          };
          logger.warn('Message deferred by handler', {
            streamId,
            messageId: envelope.message_id,
            retryAfterMs: deferredError.retryAfterMs,
            reason: deferredError.message,
          });
          break;
        }
        allSucceeded = false;
        lastError = (error as Error).message;
        logger.error('Message handler failed', {
          streamId,
          messageId: envelope.message_id,
          error: lastError,
        });
      }
    }

    if (deferredError) {
      // If the first transfer fails, the first reclaim replaces a scheduling
      // decision, not a failed business attempt. Only carry actual failures.
      if (!reclaimed) this.remember(streamId, { firstDeferred: true });
      else envelope.retry_count = failures;
      try {
        await this.deferDelivery(streamId, envelope, deferredError.retryAfterMs);
        this.redisFailures.delete('defer');
      } catch (error) {
        this.redisFailure('defer');
        // Never send a second write or ACK on an uncertain receipt. Only
        // deliveries actually left pending can be reclaimed by the poller.
        logger.error('Deferred transfer unconfirmed; check pending and deferred queues', {
          streamId,
          messageId: envelope.message_id,
          error: error instanceof Error ? error.message : 'Unknown transfer outcome',
        });
      }
      return;
    }

    if (allSucceeded) {
      await this.finishSuccessfulDelivery(streamId, false);
    } else {
      if (reservation !== undefined) {
        try {
          const redis = await this.getRedis();
          // An ACL may allow counting but forbid cleanup. Mark an actual
          // failed attempt spent without deleting or extending either key.
          const spent = await redis.set(this.retryKey(streamId) + ':reserved', 'spent', {
            XX: true, KEEPTTL: true,
          });
          if (spent !== 'OK') throw new Error('Missing retry reservation');
          this.redisFailures.delete('spent');
        } catch {
          this.redisFailure('spent');
          this.remember(streamId, { ...recovery, spent: reservation });
          logger.error('Failed to confirm consumed retry; verify pending delivery', { streamId });
        }
      }
      // The message stays pending: the reclaim path retries it and raises
      // retry_count. Once the limit is reached, the single DLQ decision
      // point above dead-letters it.
      logger.warn('Message handler failed; leaving the message pending for reclaim', {
        streamId,
        messageId: envelope.message_id,
        retryCount: envelope.retry_count ?? 0,
        error: lastError,
      });
    }
  }

  async stopSubscriber(): Promise<void> {
    this.isRunning = false;
    if (this.readInterval) {
      clearInterval(this.readInterval);
      this.readInterval = null;
    }
    this.stopDeferPoller();

    const deadline = Date.now() + 5000;
    while (this.isPolling && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    if (this.isPolling) {
      logger.warn('Stream poll still active; retaining consumer until close completes');
      return;
    }
    if (this.redis?.isOpen) {
      try {
        const pending = await this.redis.xPendingRange(
          STREAM_KEY,
          CONSUMER_GROUP,
          '-',
          '+',
          1,
          { consumer: CONSUMER_NAME },
        );
        if (pending.length === 0) {
          await this.redis.xGroupDelConsumer(STREAM_KEY, CONSUMER_GROUP, CONSUMER_NAME);
        } else {
          logger.warn('Retaining consumer with pending messages for recovery', { pending: pending.length });
        }
      } catch (error) {
        logger.warn('Failed to remove stopped consumer metadata', { error: (error as Error).message });
      }
    }
    logger.info('Redis Stream subscriber stopped');
  }

  async close(): Promise<void> {
    await this.stopSubscriber();
    // stopSubscriber is bounded for signal handling; close must still wait for the
    // in-flight handler before closing Redis, otherwise successful work loses its ACK.
    if (this.activePoll) {
      try {
        await this.activePoll;
      } catch {
        // pollSerialized 已记录该轮询异常；这里只等待其结束。
      }
    }
    await this.stopSubscriber();
    if (this.redis) {
      const redis = this.redis;
      this.redis = null;
      if (redis.isOpen) {
        try {
          await redis.quit();
        } catch (error) {
          await redis.disconnect().catch(() => undefined);
          throw error;
        }
      }
    }
    logger.info('Message queue closed');
  }
}

let globalMessageQueue: MessageQueue | null = null;

export function getMessageQueue(): MessageQueue {
  if (!globalMessageQueue) globalMessageQueue = new MessageQueue();
  return globalMessageQueue;
}

export function resetMessageQueue(): void {
  globalMessageQueue = null;
}
