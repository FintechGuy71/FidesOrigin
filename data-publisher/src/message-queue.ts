import { createClient, RedisClientType } from 'redis';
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
   * Explicit tag list. When absent the publisher keeps the on-chain tags;
   * when present it replaces them (contract semantics: delete + re-push).
   */
  tags?: string[];
}

/** Optional extras for publishRiskUpdate. */
export interface RiskUpdateOptions {
  isSanctioned?: boolean;
  tags?: string[];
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
    await redis.zAdd(DEFERRED_KEY, { score: dueAt, value: serialized });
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

  /** Re-publish every deferred envelope whose due time has passed. */
  private async flushDeferred(): Promise<void> {
    const redis = await this.getRedis();
    const due = await redis.zRangeByScore(DEFERRED_KEY, 0, Date.now(), {
      LIMIT: { offset: 0, count: DEFERRED_BATCH_SIZE },
    });
    for (const member of due) {
      try {
        await redis.xAdd(STREAM_KEY, '*', { data: member }, XADD_TRIM_OPTIONS);
        await redis.zRem(DEFERRED_KEY, member);
        logger.info('Deferred message re-published', { dueAt: Date.now() });
      } catch (error) {
        logger.error('Failed to re-publish deferred message', {
          error: (error as Error).message,
        });
      }
    }
  }

  private startDeferPoller(): void {
    if (this.deferTimer) return;
    this.deferTimer = setInterval(() => {
      if (this.deferInFlight) return;
      const operation = this.flushDeferred()
        .catch((error) => {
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

  async acknowledgeMessage(streamId: string): Promise<boolean> {
    const redis = await this.getRedis();
    const result = await redis.xAck(STREAM_KEY, CONSUMER_GROUP, streamId);
    if (result > 0) {
      try {
        await redis.del(this.retryKey(streamId));
      } catch (error) {
        logger.warn('Failed to clean retry metadata; TTL remains enforced', {
          error: (error as Error).message,
        });
      }
      logger.debug('Message acknowledged', { streamId });
    }
    return result > 0;
  }

  async sendToDLQ(message: MessageEnvelope, reason: string): Promise<void> {
    const redis = await this.getRedis();
    const dlqEntry: DLQEntry = {
      message,
      reason: reason.slice(0, 500),
      failed_at: Math.floor(Date.now() / 1000),
    };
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
        await this.handleStreamMessage(message.id, message.message);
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

  private async nextRetryCount(streamId: string): Promise<number> {
    const redis = await this.getRedis();
    const result = await redis.eval(
      `local count = redis.call('incr', KEYS[1])
       if count == 1 then redis.call('expire', KEYS[1], ARGV[1]) end
       return count`,
      { keys: [this.retryKey(streamId)], arguments: [String(RETRY_STATE_TTL_SECONDS)] },
    );
    return Number(result);
  }

  private async handleStreamMessage(
    streamId: string,
    fields: Record<string, string>,
    reclaimed = false,
  ): Promise<void> {
    let envelope: MessageEnvelope;
    try {
      envelope = this.parseEnvelope(fields);
      if (reclaimed) {
        const persistentCount = await this.nextRetryCount(streamId);
        envelope.retry_count = Math.max((envelope.retry_count || 0) + 1, persistentCount);
      }
    } catch (error) {
      logger.error('Failed to parse stream message', {
        streamId,
        error: (error as Error).message,
      });
      await this.acknowledgeMessage(streamId);
      return;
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
    const retriesExhausted = (envelope.retry_count ?? 0) >= MAX_RETRY_COUNT;

    logger.debug('Stream message received', {
      streamId,
      messageId: envelope.message_id,
      type: envelope.type,
      source: envelope.source,
    });
    if (retriesExhausted) {
      await this.sendToDLQ(envelope, 'Max processing attempts exceeded');
      await this.acknowledgeMessage(streamId);
      return;
    }

    const handlers = this.handlers.get(envelope.type) || [];
    if (handlers.length === 0) {
      logger.warn('No handler registered; acknowledging message', {
        streamId,
        type: envelope.type,
      });
      await this.acknowledgeMessage(streamId);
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
      try {
        await this.deferEnvelope(envelope, deferredError.retryAfterMs);
        // The work is rescheduled, so the current delivery is complete.
        await this.acknowledgeMessage(streamId);
      } catch (error) {
        // Leave the message pending: the reclaim path will retry it.
        logger.error('Failed to defer message; leaving it pending for reclaim', {
          streamId,
          messageId: envelope.message_id,
          error: (error as Error).message,
        });
      }
      return;
    }

    if (allSucceeded) {
      // Exactly one ACK, and only after every handler has succeeded.
      await this.acknowledgeMessage(streamId);
    } else {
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
