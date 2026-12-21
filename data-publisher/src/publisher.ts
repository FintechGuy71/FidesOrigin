import {
  ethers,
  Contract,
  Signer,
  JsonRpcProvider,
  TransactionResponse,
  NonceManager,
} from 'ethers';
import { randomUUID } from 'crypto';
import { ClientClosedError, ClientOfflineError, createClient, ErrorReply, RedisClientType } from 'redis';
import {
  ChainSnapshot,
  RiskProfile,
  RiskProfilePatch,
  PublishableProfile,
  PublisherConfig,
  TxResult,
  RiskTier,
} from './types';
import { config } from './config';
import { MAX_SYNC_TAGS, mergeSyncTags } from './profile-tags';
import {
  isPublisherMessageId, PendingPublication, PublicationScope, PublisherReconciliationError, transactionHash,
} from './publisher-reconciliation';
import logger from './logger';
import { createKeyManager } from './kms-key-manager';
import {
  getMessageQueue,
  MessageEnvelope,
  MessageQueue,
  RiskUpdatePayload,
} from './message-queue';
import { MonitorServer } from './monitor';
import { chainIdToName, chainNameToId, resolveChainName } from './chains';
import {
  DeferredUpdateError,
  MIN_UPDATE_INTERVAL_MS,
  UPDATE_DEFER_MARGIN_MS,
  deferDelayForOnChainState,
  isDeferredError,
  isUpdateTooFrequentError,
} from './deferred';

// RiskRegistry ABI (minimal — only the functions we need)
const RISK_REGISTRY_ABI = [
  // [P0-3 FIX] riskScore 为 uint8（合约真实签名）；原 uint256 选择器 0xbf62f0b8 与合约 0x59ccf211 不匹配，调用必 revert
  'function updateRiskProfile(address addr, uint8 riskScore, uint8 tier, bytes32[] tags, bool isSanctioned)',
  'function getRiskProfile(address addr) view returns (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned)',
  'function riskProfiles(address) view returns (uint256, address, uint32, uint8, uint8, bool, bool)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function ORACLE_ROLE() view returns (bytes32)',
  'function totalProfiles() view returns (uint256)',
];

// RiskOracle ABI (minimal — only deferredCount)
const RISK_ORACLE_ABI = ['function deferredCount() view returns (uint256)'];

/**
 * Every chain read is bounded. [Audit 2026-12-07 #12 P2] A hanging RPC used
 * to stall the whole pipeline while the chain:write lock was held.
 */
const RPC_READ_TIMEOUT_MS = 20_000;

/** Confirmation budget; also stops the ethers receipt poller (fixes #10). */
const CONFIRMATION_TIMEOUT_MS = 120_000;

/** chain:write lock parameters (shared by the batch and the queue path). */
const CHAIN_WRITE_LOCK_TTL_SECONDS = 60;
const CHAIN_WRITE_LOCK_WAIT_SECONDS = 30;

/** Delay applied when the write lock cannot be taken. */
const LOCK_CONTENTION_DEFER_MS = 60_000;

function profileUint(value: unknown, max: number): number {
  if ((typeof value !== 'bigint' && typeof value !== 'number') ||
      !Number.isSafeInteger(Number(value)) || value < 0 || value > max) {
    throw new Error('Invalid on-chain risk profile field');
  }
  return Number(value);
}

/** On-chain state used for the patch/idempotency decision. */
interface OnChainProfile {
  score: number;
  tier: number;
  /** Raw bytes32 tags; undefined when the deployment does not expose them. */
  tagsBytes32?: string[];
  lastUpdated: number;
  sanctioned: boolean;
}

/** Effective write payload after the patch merge. */
interface EffectiveWrite {
  address: string;
  riskScore: number;
  tier: RiskTier;
  tagsBytes32: string[];
  isSanctioned: boolean;
}

/**
 * P0-3 Fix: Distributed Lock Manager (Redis Redlock simplified)
 *
 * 职责：
 * - 防止 data-publisher 和 backend 同时写入链上
 * - 使用 Redis SET NX EX 实现独占锁
 * - 支持锁自动续期和自动释放
 */
export class DistributedLockManager {
  private redis: RedisClientType | null = null;
  private redisConnection: Promise<RedisClientType> | null = null;
  private readonly lockPrefix: string = 'fides:lock';
  private readonly lockTtl: number = 30;
  private readonly watchdogInterval: number = 10;
  private watchdogTimers: Map<string, NodeJS.Timeout> = new Map();
  private watchdogTokens: Map<string, string> = new Map();
  private readonly watchdogRenewals = new Map<string, Promise<void>>();

  constructor(private redisUrl: string, private readonly failFast = false) {}

  publication(scope: PublicationScope, address: string, messageId: string): PendingPublication {
    return new PendingPublication(() => this.getRedis(), scope, address, messageId);
  }

  private async getRedis(): Promise<RedisClientType> {
    if (this.redis) return this.redis;
    if (!this.redisConnection) {
      const connection = (async (): Promise<RedisClientType> => {
        // A dedicated live run cannot replay queued commands after a disconnect.
        const client = createClient({
          url: this.redisUrl,
          ...(this.failFast ? { disableOfflineQueue: true, socket: { reconnectStrategy: false as const } } : {}),
        }) as RedisClientType;
        client.on('error', (err) =>
          logger.error('Lock manager Redis error', this.failFast ? {} : { error: err.message })
        );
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

  private lockKey(resource: string): string {
    if (!resource || resource.length > 200) throw new Error('Invalid lock resource');
    return `${this.lockPrefix}:${resource}`;
  }

  private generateToken(): string {
    return `${process.pid}-${randomUUID()}`;
  }

  async acquireLock(
    resource: string,
    ttl: number = this.lockTtl,
    blocking: boolean = true,
    blockingTimeout: number = 60
  ): Promise<string | null> {
    if (!Number.isInteger(ttl) || ttl <= 0) throw new Error('Lock TTL must be a positive integer');
    if (!Number.isFinite(blockingTimeout) || blockingTimeout < 0) {
      throw new Error('blockingTimeout must be finite and non-negative');
    }
    const redis = await this.getRedis();
    const lockKey = this.lockKey(resource);
    const token = this.generateToken();
    const startTime = performance.now();

    while (true) {
      const acquired = await redis.set(lockKey, token, { NX: true, EX: ttl });
      if (acquired) {
        logger.info('Lock acquired', { resource, lockKey, token: token.substring(0, 20) + '...' });
        this.startWatchdog(resource, lockKey, token, ttl);
        return token;
      }
      if (!blocking) {
        logger.debug('Lock not acquired (non-blocking)', { resource, lockKey });
        return null;
      }
      const remainingMs = blockingTimeout * 1000 - (performance.now() - startTime);
      if (remainingMs <= 0) {
        logger.warn('Lock acquire timeout', { resource, lockKey, blockingTimeout });
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, remainingMs)));
    }
  }

  /**
   * P0-3 Fix: 释放分布式锁（安全释放）
   */
  async releaseLock(resource: string, token: string): Promise<boolean> {
    const redis = await this.getRedis();
    const lockKey = this.lockKey(resource);

    // 只有当前 token 的持有者才能停止对应 watchdog。
    if (this.watchdogTokens.get(resource) === token) {
      // Stop new ticks without discarding ownership. An outstanding EVAL may
      // still invalidate this token, even if the subsequent DEL would succeed.
      this.cancelWatchdogTimer(resource);
      const renewal = this.watchdogRenewals.get(token);
      if (renewal) await renewal;
    }
    const leaseIntact = !this.failFast || this.watchdogTokens.get(resource) === token;
    this.stopWatchdog(resource, token);

    // 使用 Lua 脚本安全释放锁
    const luaScript = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;

    try {
      const result = await redis.eval(luaScript, {
        keys: [lockKey],
        arguments: [token],
      });
      const released = result === 1 && leaseIntact;

      if (released) {
        logger.info('Lock released', { resource, lockKey });
      } else {
        logger.warn('Lock release failed or expired', { resource, lockKey });
      }

      return released;
    } catch (error) {
      logger.error('Lock release error', { resource, lockKey, error: this.failFast ? undefined : (error as Error).message });
      return false;
    }
  }

  /**
   * P0-3 Fix: 检查资源是否被锁定
   */
  async isLocked(resource: string): Promise<boolean> {
    const redis = await this.getRedis();
    const lockKey = this.lockKey(resource);
    const exists = await redis.exists(lockKey);
    return exists > 0;
  }

  /**
   * P0-3 Fix: 延长锁过期时间
   */
  async extendLock(resource: string, token: string, additionalTtl: number): Promise<boolean> {
    if (!Number.isInteger(additionalTtl) || additionalTtl <= 0) {
      throw new Error('Lock TTL must be a positive integer');
    }
    const redis = await this.getRedis();
    const lockKey = this.lockKey(resource);

    const luaScript = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("expire", KEYS[1], ARGV[2])
      else
        return 0
      end
    `;

    try {
      const result = await redis.eval(luaScript, {
        keys: [lockKey],
        arguments: [token, String(additionalTtl)],
      });
      // A prior watchdog loss remains terminal even if Redis later returns a stale token.
      return result === 1 && (!this.failFast || this.watchdogTokens.get(resource) === token);
    } catch (error) {
      logger.error('Lock extend error', { resource, error: this.failFast ? undefined : (error as Error).message });
      return false;
    }
  }

  /**
   * P0-3 Fix: 启动看门狗自动续期
   */
  private startWatchdog(resource: string, lockKey: string, token: string, ttl: number): void {
    this.stopWatchdog(resource);
    this.watchdogTokens.set(resource, token);
    const intervalMs = Math.max(
      100,
      Math.min(this.watchdogInterval * 1000, Math.floor((ttl * 1000) / 3))
    );

    const renew = async (): Promise<void> => {
      if (this.watchdogTokens.get(resource) !== token) return;
      try {
        const redis = await this.getRedis();
        const extended = await redis.eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("expire", KEYS[1], ARGV[2]) else return 0 end',
          { keys: [lockKey], arguments: [token, String(ttl)] }
        );
        if (Number(extended) !== 1) {
          logger.warn('Watchdog lock ownership lost', { resource, lockKey });
          this.stopWatchdog(resource, token);
          return;
        }
        logger.debug('Watchdog lock extended', { resource, lockKey });
      } catch (error) {
        if (this.failFast) {
          this.stopWatchdog(resource, token);
          logger.error('Watchdog renewal unconfirmed', { resource, lockKey });
          return;
        }
        logger.error('Watchdog renewal error; retrying before TTL expiry', {
          resource,
          error: (error as Error).message,
        });
      }
      if (this.watchdogTokens.get(resource) === token && this.watchdogTimers.has(resource)) schedule();
    };

    const schedule = (): void => {
      const timer = setTimeout(async () => {
        const renewal = renew();
        this.watchdogRenewals.set(token, renewal);
        try {
          await renewal;
        } finally {
          this.watchdogRenewals.delete(token);
        }
      }, intervalMs);
      timer.unref();
      this.watchdogTimers.set(resource, timer);
    };
    schedule();
  }

  private cancelWatchdogTimer(resource: string): void {
    const timer = this.watchdogTimers.get(resource);
    if (timer) clearTimeout(timer);
    this.watchdogTimers.delete(resource);
  }

  private stopWatchdog(resource: string, expectedToken?: string): void {
    if (expectedToken && this.watchdogTokens.get(resource) !== expectedToken) return;
    this.cancelWatchdogTimer(resource);
    this.watchdogTokens.delete(resource);
  }

  async close(): Promise<void> {
    for (const resource of [...this.watchdogTimers.keys()]) this.stopWatchdog(resource);
    this.watchdogTokens.clear();
    await Promise.allSettled(this.watchdogRenewals.values());
    if (this.redisConnection) await this.redisConnection.catch(() => null);
    if (this.redis) {
      if (this.redis.isOpen) {
        try {
          await this.redis.quit();
        } catch {
          await this.redis.disconnect().catch(() => undefined);
        }
      }
      this.redis = null;
    }
  }
}

/**
 * Blockchain Publisher — signs and sends transactions to RiskRegistry
 *
 * P0-3 Fix: 添加分布式锁检查，防止与 backend 同时写入链上
 * P1-2 Fix: 集成消息队列，backend 发布消息后 publisher 订阅处理
 */
export class BlockchainPublisher {
  private readonly publicationScope: PublicationScope;
  private provider: JsonRpcProvider;
  private contract: Contract;
  private riskOracle?: Contract;
  private signer?: Signer;
  private nonceManager?: NonceManager; // [Audit-Fix #1] Use NonceManager for proper nonce handling
  private address?: string;
  private nonce: number = 0;
  private isReady: boolean = false;
  private initializationPromise: Promise<void> | null = null;
  private oracleRole?: string;

  // P0-3 Fix: 分布式锁管理器
  private lockManager: DistributedLockManager;

  // P1-2 Fix: 消息队列
  private messageQueue: MessageQueue;

  // P0-3 Fix: 是否启用锁检查
  private lockEnabled: boolean = true;
  private deferredCountReporting = false;
  private deferredCountTimer: NodeJS.Timeout | null = null;
  private deferredCountPoll: Promise<void> | null = null;

  constructor(cfg: PublisherConfig) {
    this.publicationScope = { chainId: cfg.chainId, riskRegistryAddress: cfg.riskRegistryAddress };
    const rpcUrls = cfg.rpcUrls && cfg.rpcUrls.length > 0 ? cfg.rpcUrls : [cfg.rpcUrl];
    const providers = rpcUrls.map((url) => new JsonRpcProvider(url, cfg.chainId));
    this.provider =
      providers.length > 1
        ? (new ethers.FallbackProvider(providers, cfg.chainId, {
            quorum: 1,
          }) as unknown as JsonRpcProvider)
        : providers[0];
    this.contract = new Contract(cfg.riskRegistryAddress, RISK_REGISTRY_ABI, this.provider);

    // Initialize RiskOracle contract if address is provided
    if (cfg.riskOracleAddress) {
      this.riskOracle = new Contract(cfg.riskOracleAddress, RISK_ORACLE_ABI, this.provider);
    }

    // P0-3 Fix: 初始化锁管理器
    this.lockManager = new DistributedLockManager(config.cluster.redisUrl);

    // P1-2 Fix: 初始化消息队列
    this.messageQueue = getMessageQueue();
  }

  /**
   * Initialize the publisher (connect signer, verify role, start message queue)
   */
  async initialize(): Promise<void> {
    if (config.fatf.only) throw new Error('Queue publisher disabled in FATF-only mode');
    if (this.isReady) return;
    if (!this.initializationPromise) {
      this.initializationPromise = (async () => {
        try {
          const keyManager = await createKeyManager(this.provider);
          this.signer = await keyManager.getSigner();
          this.address = await keyManager.getAddress();
          this.nonceManager = new NonceManager(this.signer);
          this.contract = this.contract.connect(this.nonceManager) as Contract;
          this.nonce = await this.provider.getTransactionCount(this.address, 'latest');

          this.oracleRole = await this.contract.ORACLE_ROLE();
          const hasRole = await this.contract.hasRole(this.oracleRole, this.address);
          if (!hasRole) {
            throw new Error(
              `Address ${this.address} does not have ORACLE_ROLE on RiskRegistry. ` +
                `Grant role by calling: riskRegistry.grantRole(ORACLE_ROLE, ${this.address})`
            );
          }

          await this.setupMessageQueueSubscriber();
          this.isReady = true;
          logger.info('Publisher initialized successfully', {
            address: this.address,
            riskRegistry: config.publisher.riskRegistryAddress,
            chainId: config.publisher.chainId,
            oracleRole: this.oracleRole,
            nonce: this.nonce,
            lockEnabled: this.lockEnabled,
          });
        } catch (error) {
          logger.error('Failed to initialize publisher', { error: (error as Error).stack });
          throw error;
        }
      })();
    }
    try {
      await this.initializationPromise;
    } finally {
      this.initializationPromise = null;
    }
  }

  /**
   * P1-2 Fix: 设置消息队列订阅
   * - 订阅 backend 发布的 risk_update 消息
   * - 处理消息后发布确认
   */
  private async setupMessageQueueSubscriber(): Promise<void> {
    this.messageQueue.onMessage('risk_update', async (envelope: MessageEnvelope) => {
      // publisher 发出的消息是完成通知，不是新的写入指令。原实现会由同一
      // consumer group 再消费一次，造成重复链上交易。
      if (envelope.source === 'publisher') {
        logger.debug('Ignoring publisher completion notification', {
          messageId: envelope.message_id,
        });
        return;
      }

      logger.info('Received risk_update message from queue', {
        messageId: envelope.message_id,
        source: envelope.source,
        address: envelope.payload?.address,
        score: envelope.payload?.score,
        tier: envelope.payload?.tier,
      });

      try {
        const payload = (envelope.payload ?? {}) as Partial<RiskUpdatePayload>;
        const { address, score, tier, chain } = payload;
        if (
          typeof address !== 'string' ||
          !ethers.isAddress(address) ||
          typeof score !== 'number' ||
          !Number.isFinite(score) ||
          score < 0 ||
          score > 100 ||
          typeof tier !== 'string' ||
          !tier
        ) {
          throw new Error('Invalid risk_update message payload');
        }
        if (payload.isSanctioned !== undefined && typeof payload.isSanctioned !== 'boolean') {
          throw new Error('Invalid isSanctioned in risk_update message payload');
        }
        if (
          payload.tags !== undefined &&
          (!Array.isArray(payload.tags) || payload.tags.some((tag) => typeof tag !== 'string'))
        ) {
          throw new Error('Invalid tags in risk_update message payload');
        }
        if (payload.tagsOnly !== undefined && (payload.tagsOnly !== true ||
            envelope.source !== 'publisher-retry' || !payload.tags?.length ||
            typeof payload.isSanctioned !== 'boolean' || !Number.isInteger(score))) {
          throw new Error('Invalid tag-only risk_update message');
        }

        await this.assertChainMatches(chain);

        // [Audit 2026-12-07 #12 P1] Patch semantics. The old code rebuilt a
        // full profile with isSanctioned:false / tags:[] and the contract
        // overwrites both fields, so EVERY queued write silently cleared the
        // on-chain sanction flag and tags (an OFAC-SDN address could be
        // de-sanctioned without a trace). Only an explicitly carried flag or
        // tag list overwrites the chain state now.
        const profile: RiskProfilePatch = {
          address,
          riskScore: Math.round(score),
          tier: this.tierStringToNumber(tier),
          tags: Array.isArray(payload.tags) ? payload.tags.map((tag) => String(tag)) : undefined,
          tagsOnly: payload.tagsOnly,
          isSanctioned:
            typeof payload.isSanctioned === 'boolean' ? payload.isSanctioned : undefined,
          source: envelope.source || 'backend',
          confidence: 1.0,
          timestamp: Date.now(),
        };

        // 使用锁保护发布
        const result = await this.publishSingleWithLock(profile, envelope.message_id);

        if (result.status !== 'success' && result.hash !== 'skipped') {
          throw new Error(result.error || 'Publish failed');
        }
        logger.info('Risk update from queue processed', {
          messageId: envelope.message_id,
          address,
          txHash: result.hash,
        });
      } catch (error) {
        logger.error('Failed to process queue message', {
          messageId: envelope.message_id,
          error: (error as Error).message,
        });
        throw error;
      }
    });

    await this.messageQueue.startSubscriber();
  }

  /**
   * Chain gate for queued messages.
   *
   * [Audit 2026-12-07 #12 P1] The previous gate rejected every queued write
   * whenever CHAIN_ID was not part of a hard-coded nine-entry map, and the
   * error message blamed "configured chain undefined". The configured chain is
   * now resolved through the shared chain table (plus the real network name
   * from the provider) and a message is only rejected when BOTH sides are
   * known and genuinely differ.
   */
  private async assertChainMatches(messageChain: unknown): Promise<void> {
    if (messageChain === undefined || messageChain === null) return;
    if (typeof messageChain !== 'string' || !messageChain.trim()) {
      throw new Error('Invalid chain value in risk_update message payload');
    }

    const configuredChainId = config.publisher.chainId;
    let effectiveChainId: number = configuredChainId;
    let effectiveChainName: string | undefined = chainIdToName(configuredChainId);

    if (!effectiveChainName) {
      // Unknown configuration: ask the node which network we are really on.
      const network = await this.resolveProviderNetwork();
      if (network) {
        effectiveChainId = network.chainId;
        effectiveChainName = network.name;
      }
    }

    const messageChainId = chainNameToId(messageChain);
    if (messageChainId === undefined) {
      // A chain name this build does not know cannot be proven to differ.
      logger.warn('Unable to verify message chain; accepting it', {
        messageChain,
        configuredChainId,
        effectiveChainName,
      });
      return;
    }

    if (messageChainId !== effectiveChainId) {
      throw new Error(
        `Message chain ${messageChain} does not match configured chain ${
          effectiveChainName ?? effectiveChainId
        } (chainId ${effectiveChainId})`
      );
    }
  }

  /** Real network identity as reported by the RPC node (best effort). */
  private async resolveProviderNetwork(): Promise<{ chainId: number; name: string } | undefined> {
    if (!this.provider) return undefined;
    try {
      const network = await this.withTimeout(this.provider.getNetwork(), 'getNetwork');
      return { chainId: Number(network.chainId), name: network.name };
    } catch (error) {
      logger.debug('Unable to resolve provider network', { error: (error as Error).message });
      return undefined;
    }
  }

  /**
   * Bound every RPC read. A hung RPC must never stall the pipeline while the
   * chain:write lock is held ([Audit 2026-12-07 #12 P2]).
   */
  private async withTimeout<T>(
    promise: Promise<T>,
    label: string,
    timeoutMs: number = RPC_READ_TIMEOUT_MS
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`RPC timeout after ${timeoutMs}ms: ${label}`)),
            timeoutMs
          );
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * 将 tier 字符串转换为数字
   */
  private tierStringToNumber(tier: string): number {
    // [FIX 2026-10-02] 原映射为 {LOW:0, MEDIUM:1, HIGH:2, CRITICAL:3}，
    // 与合约权威枚举 RiskRegistry.RiskTier {UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL}
    // = {0,1,2,3,4} 相比整体【错位一档】，且完全缺失 UNKNOWN：
    //   - 每个 tier 都被降一级写链（HIGH 3 → 2 实际是 MEDIUM）
    //   - 未识别字符串 ?? 0 会静默变成 UNKNOWN（最低档）而非报错
    // 该值直接进 updateRiskProfile 写链（本文件 ~345 行），而链上 tier 被
    // PolicyEngine.sol:588 的阻断逻辑消费 → 高危地址会被按低档放行。
    const tierMap: Record<string, number> = {
      UNKNOWN: RiskTier.UNKNOWN,
      LOW: RiskTier.LOW,
      MEDIUM: RiskTier.MEDIUM,
      HIGH: RiskTier.HIGH,
      CRITICAL: RiskTier.CRITICAL,
    };
    const mapped = tierMap[String(tier).toUpperCase()];
    if (mapped === undefined) {
      // 不再静默降级为 UNKNOWN：未知 tier 名必须显式失败，
      // 否则拼写错误会把高危地址当无风险写链。
      throw new Error(`Unknown risk tier string: "${tier}"`);
    }
    return mapped;
  }

  async getAddress(): Promise<string | undefined> {
    return this.address;
  }

  /**
   * P0-3 Fix: 设置是否启用锁检查
   */
  setLockEnabled(enabled: boolean): void {
    this.lockEnabled = enabled;
    logger.info('Lock enabled status changed', { enabled });
  }

  /**
   * Get on-chain data for all addresses to determine which need updating
   * [Audit-Fix #14] Added concurrency limiter to prevent overwhelming the RPC endpoint
   * when querying large address lists. Uses a simple concurrency pool pattern.
   */
  async getOnChainData(
    addresses: string[]
  ): Promise<Map<string, ChainSnapshot>> {
    const results = new Map<string, ChainSnapshot>();
    // [Audit-Fix #14] Limit concurrency to prevent RPC rate limiting
    const MAX_CONCURRENT = 5;

    for (let i = 0; i < addresses.length; i += 10) {
      const batch = addresses.slice(i, i + 10);

      // Process in sub-batches with limited concurrency
      for (let j = 0; j < batch.length; j += MAX_CONCURRENT) {
        const concurrentBatch = batch.slice(j, j + MAX_CONCURRENT);
        const promises = concurrentBatch.map(async (addr) => {
          try {
            const profile = await this.readOnChainProfile(addr);
            if (!profile.tagsBytes32) throw new Error('Cannot compare unreadable on-chain tags');
            return {
              address: addr,
              score: profile.score,
              tier: profile.tier,
              sanctioned: profile.sanctioned,
              timestamp: profile.lastUpdated,
              tagsBytes32: profile.tagsBytes32,
            };
          } catch (error) {
            throw new Error(
              `Failed to read on-chain profile for ${addr}: ${(error as Error).message}`
            );
          }
        });

        const batchResults = await Promise.all(promises);
        for (const r of batchResults) {
          if (r) results.set(r.address, r);
        }
      }
    }

    return results;
  }

  /**
   * Publish risk profiles to the blockchain
   *
   * P0-3 Fix: 批量发布时先获取全局锁，防止与 backend 冲突
   */
  async publish(profiles: RiskProfile[], guard?: () => Promise<void>): Promise<TxResult[]> {
    if (!this.isReady) {
      throw new Error('Publisher not initialized. Call initialize() first.');
    }

    if (config.publisher.dryRun) {
      logger.info(`[DRY RUN] Would publish ${profiles.length} profiles`, {
        firstProfile: profiles[0],
      });
      return profiles.map((p) => ({
        hash: `dryrun-${p.address}`,
        status: 'success' as const,
      }));
    }

    const chain = resolveChainName(config.publisher.chainId);

    // P0-3 Fix: 检查 backend 是否正在写入
    if (this.lockEnabled) {
      const isBackendWriting = await this.lockManager.isLocked('chain:write');
      if (isBackendWriting) {
        logger.warn('Backend is writing to chain, publisher will skip this batch', {
          profilesCount: profiles.length,
        });

        const deferred: TxResult[] = [];
        for (const profile of profiles) {
          deferred.push(await this.requeueForLater(profile, chain, {
            hash: 'skipped-backend-writing',
            reason: 'Backend is writing to chain',
          }));
        }
        return deferred;
      }
    }

    const results: TxResult[] = [];
    const batchSize = config.publisher.batchSize;

    for (let i = 0; i < profiles.length; i += batchSize) {
      const batch = profiles.slice(i, i + batchSize);

      logger.info(
        `Publishing batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(profiles.length / batchSize)}`,
        {
          batchSize: batch.length,
          remaining: profiles.length - i - batch.length,
        }
      );

      for (const profile of batch) {
        const resultIndex = results.length;
        // [Audit 2026-12-07 #12 P2] The batch used to hold the global
        // chain:write lock for the WHOLE batch. Queued updates therefore hit
        // the 30s lock timeout while the batch was running, failed and were
        // pushed to the DLQ. The lock is now taken per address, so a queued
        // writer only waits for the address that is currently being written.
        let lockToken: string | null = null;
        try {
          if (this.lockEnabled) {
            lockToken = await this.lockManager.acquireLock(
              'chain:write',
              CHAIN_WRITE_LOCK_TTL_SECONDS,
              true,
              CHAIN_WRITE_LOCK_WAIT_SECONDS
            );
            if (!lockToken) {
              logger.warn('Failed to acquire chain write lock for address, deferring', {
                address: profile.address,
              });
              results.push(await this.requeueForLater(profile, chain, {
                hash: 'skipped-lock-failed',
                reason: 'Failed to acquire chain write lock',
                delayMs: LOCK_CONTENTION_DEFER_MS,
              }));
              continue;
            }
          }

          // Fencing: the caller (cluster scheduler) can abort the batch when
          // it lost the distributed lock.
          if (guard) await guard();

          const result = await this.publishSingle(profile, 'sync');
          results.push(result);

          // P1-2 Fix: 发布成功后，通知 backend
          if (result.status === 'success') {
            try {
              await this.messageQueue.publishRiskUpdate(
                profile.address,
                profile.riskScore,
                this.tierNumberToString(profile.tier),
                chain,
                'publisher',
                {
                  isSanctioned: profile.isSanctioned,
                  tags: profile.tags,
                }
              );
            } catch (e) {
              logger.debug('Failed to publish confirmation to queue', {
                address: profile.address,
                error: (e as Error).message,
              });
            }
          }
        } catch (error) {
          // [Audit 2026-12-07 #12 P2] A lost cluster lock aborts the whole
          // batch instead of continuing to write with a lock we do not own.
          if ((error as { fencing?: boolean })?.fencing === true) {
            throw error;
          }
          if (error instanceof PublisherReconciliationError) {
            results.push(this.unresolvedResult(profile.address, error));
          } else if (isDeferredError(error)) {
            // [Audit 2026-12-07 #12 P1] A contract frequency-limit rejection
            // is a delay, not a failure: requeue instead of dropping it.
            logger.warn('Publish deferred', {
              address: profile.address,
              error: (error as Error).message,
            });
            results.push(await this.requeueForLater(profile, chain, {
              hash: 'deferred',
              reason: error.message,
              delayMs: error.retryAfterMs,
            }));
          } else {
            results.push({
              hash: '',
              status: 'failed',
              error: (error as Error).message,
            });
            logger.error(`Failed to publish profile for ${profile.address}`, {
              error: (error as Error).message,
            });
          }
        } finally {
          if (lockToken) {
            const released = await this.releasePublicationLock(lockToken, profile.address, results[resultIndex]?.messageId);
            logger.debug('Released chain write lock after address publish', {
              address: profile.address,
              released,
            });
          }
        }

        // Rate limiting between transactions
        if (config.publisher.txInterval > 0) {
          await new Promise((resolve) => setTimeout(resolve, config.publisher.txInterval));
        }
      }
    }

    // Summary
    const successCount = results.filter((r) => r.status === 'success').length;
    const failedCount = results.filter((r) => r.status === 'failed').length;
    const skippedCount = results.filter((r) => r.status === 'skipped').length;

    logger.info(
      `Publishing complete: ${successCount} success, ${failedCount} failed, ${skippedCount} skipped`,
      {
        total: results.length,
        success: successCount,
        failed: failedCount,
        skipped: skippedCount,
      }
    );

    return results;
  }

  /**
   * Read the current on-chain profile (score, tier, tags, sanction flag).
   * Every read is bounded by a timeout.
   */
  private async readOnChainProfile(address: string, allowMapping = false): Promise<OnChainProfile> {
    let profile: unknown;
    try {
      profile = await this.withTimeout(
        this.contract.getRiskProfile(address),
        `getRiskProfile(${address})`
      );
    } catch (error) {
      if (!allowMapping) throw error;
      // Deployments without getRiskProfile fall back to the public mapping,
      // which does not expose the tags.
      logger.warn('getRiskProfile unavailable; falling back to riskProfiles mapping', {
        address,
        error: (error as Error).message,
      });
      const profile = await this.withTimeout(
        this.contract.riskProfiles(address),
        `riskProfiles(${address})`
      );
      return {
        score: Number(profile[0]),
        tier: Number(profile[3]),
        tagsBytes32: undefined,
        lastUpdated: Number(profile[2]),
        sanctioned: Boolean(profile[5]),
      };
    }
    if (!Array.isArray(profile) || typeof profile[4] !== 'boolean' || !Array.isArray(profile[2]) ||
        profile[2].length > MAX_SYNC_TAGS || !profile[2].every(tag => ethers.isHexString(tag, 32))) {
      throw new Error(`Invalid on-chain profile for ${address}`);
    }
    return {
      score: profileUint(profile[0], 100),
      tier: profileUint(profile[1], RiskTier.CRITICAL),
      tagsBytes32: [...profile[2]],
      lastUpdated: profileUint(profile[3], 0xffffffff),
      sanctioned: profile[4],
    };
  }

  /**
   * Merge the incoming profile with the on-chain state (patch semantics).
   *
   * [Audit 2026-12-07 #12 P1] The contract overwrites profile.sanctioned and
   * deletes profile.tags on every write. A payload that does not carry the
   * sanction flag / tag list must therefore PRESERVE the on-chain values —
   * otherwise a queued update silently de-sanctions an OFAC-SDN address.
   *
   * Fails closed: when the on-chain tags cannot be read, an update without
   * explicit tags is refused instead of clearing them.
   */
  private async resolveEffectiveProfile(
    profile: PublishableProfile,
    onChain: OnChainProfile,
    mode: 'sync' | 'patch'
  ): Promise<EffectiveWrite> {
    const incomingTags = profile.tags;
    let tagsBytes32: string[];
    if (mode === 'sync') {
      if (!onChain.tagsBytes32) throw new Error('Cannot preserve unreadable on-chain tags');
      if (onChain.sanctioned && profile.isSanctioned === false) {
        throw new Error(`Regular feeds cannot verify a sanctions removal for ${profile.address}`);
      }
      if (profile.tagsOnly && (onChain.score !== profile.riskScore || onChain.tier !== profile.tier ||
          onChain.sanctioned !== profile.isSanctioned)) {
        throw new Error(`Profile changed before tag-only update for ${profile.address}`);
      }
      tagsBytes32 = mergeSyncTags(onChain.tagsBytes32, incomingTags ?? []);
      if (tagsBytes32.length > MAX_SYNC_TAGS) {
        throw new Error(`Tag limit exceeded for ${profile.address}. Existing tags retained.`);
      }
    } else if (incomingTags !== undefined) {
      // D1-AUDIT1-060 fix: use ethers.encodeBytes32String for correct UTF-8 handling
      tagsBytes32 = incomingTags.map((tag) => ethers.encodeBytes32String(tag));
    } else if (onChain.tagsBytes32 !== undefined) {
      tagsBytes32 = onChain.tagsBytes32;
    } else {
      throw new Error(
        `Refusing to write ${profile.address}: on-chain tags could not be read (fail closed)`
      );
    }

    const isSanctioned =
      profile.isSanctioned !== undefined ? profile.isSanctioned : onChain.sanctioned;

    return {
      address: profile.address,
      riskScore: profile.riskScore,
      tier: profile.tier,
      tagsBytes32,
      isSanctioned,
    };
  }

  /**
   * Publish a single risk profile
   * [Audit Fix #10] Added idempotency check: skips if on-chain data is already up to date.
   */
  private async publishSingle(
    profile: PublishableProfile,
    mode: 'sync' | 'patch' = profile.source === 'publisher-retry' ? 'sync' : 'patch',
    messageId: string = randomUUID(),
  ): Promise<TxResult> {
    if (config.fatf.only) throw new Error('Regular writes disabled in FATF-only mode');
    // Final write-boundary guard: every caller, including queue subscribers, is dry-run safe.
    if (config.publisher.dryRun) {
      logger.info(`[DRY RUN] Would publish ${profile.address}`);
      return { hash: `dryrun-${profile.address}`, status: 'success' };
    }

    // A matching latest state is not proof that a pending transaction settled.
    const publication = this.lockManager.publication(this.publicationScope, profile.address, messageId);
    await publication.assertClear();
    // Any actual read failure must stop the write: treating an RPC outage as
    // "not registered" can overwrite valid state or waste gas.
    const onChain = await this.readOnChainProfile(profile.address, mode === 'patch');
    const effective = await this.resolveEffectiveProfile(profile, onChain, mode);

    if (this.isSameProfile(effective, onChain)) {
      logger.info(`[Idempotent] Skipping ${profile.address} — on-chain data already up to date`, {
        score: onChain.score,
        tier: onChain.tier,
        sanctioned: onChain.sanctioned,
        tags: effective.tagsBytes32.length,
      });
      return {
        hash: 'skipped',
        status: 'skipped',
        gasUsed: BigInt(0),
        blockNumber: 0,
      };
    }

    // [Audit 2026-12-07 #12 P1] Contract frequency limit
    // (RiskRegistry.MIN_UPDATE_INTERVAL = 1 hour). Detect it before sending:
    // a rejected update must be deferred, not retried blindly and pushed to
    // the DLQ after three attempts.
    const deferDelay = deferDelayForOnChainState(onChain.lastUpdated);
    if (deferDelay !== undefined) {
      throw new DeferredUpdateError(
        `Update for ${profile.address} is inside the contract frequency window. Suggested delay: ${Math.ceil(
          deferDelay / 1000
        )}s`,
        deferDelay
      );
    }

    // Build gas params
    const feeData = await this.withTimeout(this.provider.getFeeData(), 'getFeeData');
    const gasParams: any = {
      gasLimit: config.publisher.gasLimit,
    };

    if (config.publisher.maxFeePerGas) {
      gasParams.maxFeePerGas = ethers.parseUnits(config.publisher.maxFeePerGas, 'gwei');
    } else if (feeData.maxFeePerGas) {
      gasParams.maxFeePerGas = feeData.maxFeePerGas;
    }

    if (config.publisher.maxPriorityFeePerGas) {
      gasParams.maxPriorityFeePerGas = ethers.parseUnits(
        config.publisher.maxPriorityFeePerGas,
        'gwei'
      );
    } else if (feeData.maxPriorityFeePerGas) {
      gasParams.maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;
    } else if (feeData.gasPrice) {
      gasParams.gasPrice = feeData.gasPrice;
    }

    // Reserve only at the actual send boundary, after all read-only checks.
    await publication.reserve();
    let tx: TransactionResponse;
    try {
      tx = await this.contract.updateRiskProfile(
        effective.address,
        effective.riskScore,
        effective.tier,
        effective.tagsBytes32,
        effective.isSanctioned,
        gasParams
      );
    } catch (error) {
      // A transport error can follow a successful broadcast. Only a definite
      // pre-send rejection may discard a reservation without a receipt.
      const failure = error as { code?: string; action?: string; transactionHash?: string; hash?: string };
      const hash = transactionHash(failure?.transactionHash) ?? transactionHash(failure?.hash);
      if (hash) await publication.submitted(hash);
      if (hash || !(failure?.code === 'ACTION_REJECTED' ||
          (failure?.code === 'CALL_EXCEPTION' && ['estimateGas', 'call'].includes(failure.action ?? '')))) {
        throw publication.unresolved();
      }
      await publication.resolved();
      if (isUpdateTooFrequentError(error)) {
        throw new DeferredUpdateError(
          `Contract rejected ${effective.address}: UpdateTooFrequent`,
          MIN_UPDATE_INTERVAL_MS + UPDATE_DEFER_MARGIN_MS
        );
      }
      throw error;
    }

    const hash = transactionHash(tx?.hash);
    if (!hash) throw publication.unresolved();
    await publication.submitted(hash);
    logger.debug(`Transaction sent: ${tx.hash}`, {
      address: effective.address,
      score: effective.riskScore,
      tier: effective.tier,
      isSanctioned: effective.isSanctioned,
    });

    // [Audit 2026-12-07 #12 P2] The old Promise.race left the ethers receipt
    // poller running after the 120s timeout (the loser was never cancelled),
    // so the process could not exit and every retry leaked another poller.
    // ethers cancels its poller when the timeout fires.
    let receipt;
    let frequencyRevert = false;
    try {
      receipt = await tx.wait(1, CONFIRMATION_TIMEOUT_MS);
    } catch (error) {
      // ethers throws CALL_EXCEPTION for a mined revert. A replacement,
      // timeout or provider outage does not prove the original disposition.
      if (!ethers.isError(error, 'CALL_EXCEPTION') || error.receipt?.status !== 0) {
        throw publication.unresolved();
      }
      receipt = error.receipt;
      frequencyRevert = isUpdateTooFrequentError(error);
    }

    if (!receipt || receipt.hash?.toLowerCase() !== hash.toLowerCase() ||
        (receipt.status !== 1 && receipt.status !== 0)) {
      throw publication.unresolved();
    }

    await publication.resolved();
    if (frequencyRevert) {
      throw new DeferredUpdateError(
        `Contract rejected ${effective.address}: UpdateTooFrequent`,
        MIN_UPDATE_INTERVAL_MS + UPDATE_DEFER_MARGIN_MS
      );
    }
    const status = receipt.status === 1 ? 'success' : 'failed';

    logger.info(`Transaction confirmed: ${tx.hash}`, {
      status,
      gasUsed: receipt.gasUsed.toString(),
      blockNumber: receipt.blockNumber,
    });

    return {
      hash: tx.hash,
      status,
      gasUsed: receipt.gasUsed,
      blockNumber: receipt.blockNumber,
    };
  }

  private unresolvedResult(address: string, error: PublisherReconciliationError): TxResult {
    const { messageId, txHash } = error;
    logger.error('Publisher task requires manual reconciliation', { address, messageId, txHash });
    return { hash: txHash ?? '', messageId, status: 'failed', error: error.message,
      ...(error.queuePending ? { queueOutcome: 'unknown' as const } : {}) };
  }

  private async releasePublicationLock(token: string, address: string, messageId?: string): Promise<boolean> {
    try {
      return await this.lockManager.releaseLock('chain:write', token);
    } catch (error) {
      // A concurrent Redis outage must not replace the original reconciliation signal.
      if (!messageId) throw error;
      logger.error('Unconfirmed write lease release during reconciliation', { address, messageId });
      return false;
    }
  }

  /** Preserve the batch order, including when only one enqueue fails. */
  private async requeueForLater(
    profile: RiskProfile,
    chain: string,
    { hash, reason, delayMs }: {
      hash: 'skipped-backend-writing' | 'skipped-lock-failed' | 'deferred';
      reason: string;
      delayMs?: number;
    }
  ): Promise<TxResult> {
    if (profile.tags.length > MAX_SYNC_TAGS || (profile.projectedTagCount ?? 0) > MAX_SYNC_TAGS) {
      return { hash: '', status: 'failed', error: `Tag limit exceeded for ${profile.address}. Nothing queued.` };
    }
    if (profile.tags.length && profile.projectedTagCount === undefined && hash !== 'deferred') {
      logger.info('Tag capacity pending verification under the write lock', { address: profile.address });
    }
    // The caller must know the original envelope ID even when Redis never replies.
    const requestedId = randomUUID();
    const options = {
      messageId: requestedId,
      isSanctioned: profile.isSanctioned,
      tags: profile.tags,
      ...(profile.tagsOnly ? { tagsOnly: true as const } : {}),
      ...(delayMs === undefined ? {} : { delayMs }),
    };
    try {
      await this.lockManager.publication(this.publicationScope, profile.address, requestedId).assertClear();
      await this.messageQueue.publishRiskUpdate(
        profile.address,
        profile.riskScore,
        this.tierNumberToString(profile.tier),
        chain,
        'publisher-retry',
        options
      );
      return { hash, status: 'skipped', error: delayMs === undefined ? reason + ', queued for later' : reason };
    } catch (error) {
      if (error instanceof PublisherReconciliationError) return this.unresolvedResult(profile.address, error);
      const previous = (error as { messageId?: unknown } | null)?.messageId;
      const messageId = isPublisherMessageId(previous) ? previous : requestedId;
      // XADD and ZADD can succeed on Redis before the connection drops. Only
      // explicit server refusals and local pre-send failures prove rejection.
      const refused = error instanceof ErrorReply || error instanceof ClientClosedError ||
        error instanceof ClientOfflineError;
      const action = delayMs === undefined ? 'queued' : 'requeued';
      const outcome = refused
        ? `could not be ${action} (${error.message}). No write was made on chain and no retry is scheduled`
        : 'has an unknown queue outcome. Reconcile the queue and chain before any retry';
      const result: TxResult = {
        messageId,
        hash: '',
        status: 'failed',
        queueOutcome: refused ? 'refused' : 'unknown',
        error: `Message ${messageId}. ${reason}. Profile ${profile.address} ${outcome}`,
      };
      logger.error('Failed to confirm risk update enqueue', {
        address: profile.address, messageId, queueOutcome: result.queueOutcome, error: result.error,
      });
      return result;
    }
  }

  /**
   * P0-3 Fix: 使用锁保护的单条发布
   * - 如果 backend 正在写入，等待或跳过
   */
  private async publishSingleWithLock(profile: PublishableProfile, messageId: string = randomUUID()): Promise<TxResult> {
    if (!this.lockEnabled) {
      return this.publishSingle(profile, undefined, messageId);
    }

    // 检查 backend 是否正在写入
    const isBackendWriting = await this.lockManager.isLocked('chain:write');
    if (isBackendWriting) {
      logger.info('Backend is writing to chain, waiting for lock release', {
        address: profile.address,
      });
    }

    // 获取锁
    const lockToken = await this.lockManager.acquireLock(
      'chain:write',
      CHAIN_WRITE_LOCK_TTL_SECONDS,
      true,
      CHAIN_WRITE_LOCK_WAIT_SECONDS
    );
    if (!lockToken) {
      if (!config.publisher.dryRun) {
        await this.lockManager.publication(this.publicationScope, profile.address, messageId).assertClear();
      }
      // [Audit 2026-12-07 #12 P2] The queued update must not fail (and end up
      // in the DLQ) just because a batch currently holds the write lock.
      // Defer it instead.
      logger.warn('Failed to acquire lock for single publish, deferring', {
        address: profile.address,
      });
      throw new DeferredUpdateError(
        `chain:write lock unavailable for ${profile.address}; deferring the update`,
        LOCK_CONTENTION_DEFER_MS
      );
    }

    let unresolvedId: string | undefined;
    try {
      return await this.publishSingle(profile, undefined, messageId);
    } catch (error) {
      if (error instanceof PublisherReconciliationError) unresolvedId = error.messageId;
      throw error;
    } finally {
      await this.releasePublicationLock(lockToken, profile.address, unresolvedId);
    }
  }

  /**
   * 将 tier 数字转换为字符串
   */
  private tierNumberToString(tier: number): string {
    // [FIX 2026-10-02] 原映射为 {0:'LOW',1:'MEDIUM',2:'HIGH',3:'CRITICAL'}，
    // 与合约权威枚举 {UNKNOWN:0,LOW:1,MEDIUM:2,HIGH:3,CRITICAL:4} 整体错位一档，
    // 导致从链上读回的 tier 显示/日志全部降一级（且越界时 ?? 'LOW' 会把
    // UNKNOWN 与 CRITICAL 都显示成 LOW）。此方法用于展示与审计日志，
    // 故不抛错，但必须与 tierStringToNumber 严格互逆。
    const tierMap: Record<number, string> = {
      [RiskTier.UNKNOWN]: 'UNKNOWN',
      [RiskTier.LOW]: 'LOW',
      [RiskTier.MEDIUM]: 'MEDIUM',
      [RiskTier.HIGH]: 'HIGH',
      [RiskTier.CRITICAL]: 'CRITICAL',
    };
    return tierMap[tier] ?? 'UNKNOWN';
  }

  /**
   * [Audit Fix #10] Compare local profile with on-chain data for idempotency.
   * [Audit 2026-12-07 #12 P1] The tags are compared as well: a differing tag
   * list must still trigger a write, and an identical one must not.
   */
  private isSameProfile(effective: EffectiveWrite, onChain: OnChainProfile): boolean {
    if (effective.riskScore !== onChain.score) return false;
    if (effective.tier !== onChain.tier) return false;
    if (effective.isSanctioned !== onChain.sanctioned) return false;
    // Tag state could not be read (old deployment): compare the rest only.
    if (onChain.tagsBytes32 === undefined) return true;
    return this.sameTags(effective.tagsBytes32, onChain.tagsBytes32);
  }

  /** Compare two bytes32 tag lists (case-insensitive hex). */
  private sameTags(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    return a.every((tag, index) => tag.toLowerCase() === b[index].toLowerCase());
  }

  /**
   * Health check — verify connection and role
   */
  async healthCheck(): Promise<{ healthy: boolean; error?: string }> {
    try {
      if (!this.isReady) {
        return { healthy: false, error: 'Publisher not initialized' };
      }

      // Check RPC connection
      await this.withTimeout(this.provider.getBlockNumber(), 'getBlockNumber');

      // Check role
      const hasRole = await this.withTimeout(
        this.contract.hasRole(this.oracleRole, this.address),
        'hasRole'
      );
      if (!hasRole) {
        return { healthy: false, error: 'ORACLE_ROLE revoked' };
      }

      // P0-3 Fix: 检查锁管理器连接
      if (this.lockEnabled) {
        try {
          const isLocked = await this.lockManager.isLocked('chain:write');
          logger.debug('Lock manager health check', { isLocked });
        } catch (e) {
          return { healthy: false, error: `Lock manager error: ${(e as Error).message}` };
        }
      }

      // Process liveness is insufficient: queue consumption must also be active.
      if (!this.messageQueue.isHealthy()) {
        return { healthy: false, error: 'Message queue subscriber is not connected' };
      }

      return { healthy: true };
    } catch (error) {
      return { healthy: false, error: (error as Error).message };
    }
  }

  /**
   * Estimate gas cost for publishing
   */
  async estimateGasCost(count: number): Promise<{ eth: string; usd?: string }> {
    try {
      const feeData = await this.withTimeout(this.provider.getFeeData(), 'getFeeData');
      const gasPrice = feeData.maxFeePerGas || feeData.gasPrice || BigInt(0);
      const totalGas = BigInt(config.publisher.gasLimit) * BigInt(count);
      const costWei = gasPrice * totalGas;
      const costEth = ethers.formatEther(costWei);

      return { eth: costEth };
    } catch (error) {
      logger.error('Failed to estimate gas', { error });
      return { eth: 'unknown' };
    }
  }

  /**
   * P0-3 Fix: 关闭 publisher，释放锁和消息队列
   */
  async close(): Promise<void> {
    this.deferredCountReporting = false;
    if (this.deferredCountTimer) {
      clearTimeout(this.deferredCountTimer);
      this.deferredCountTimer = null;
    }
    if (this.deferredCountPoll) await this.deferredCountPoll;

    const results = await Promise.allSettled([this.lockManager.close(), this.messageQueue.close()]);
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length > 0) {
      throw new AggregateError(failures.map((result) => (result as PromiseRejectedResult).reason));
    }
    logger.info('Publisher closed');
  }

  /** Start one non-overlapping deferredCount reporting loop. */
  startDeferredCountReporting(monitor: MonitorServer): void {
    if (!this.riskOracle) {
      logger.warn('RiskOracle address not configured, deferred count monitoring disabled');
      return;
    }
    if (this.deferredCountReporting) return;
    this.deferredCountReporting = true;
    const intervalMs = 60000;

    const poll = async (): Promise<void> => {
      const operation = (async () => {
        let timeout: NodeJS.Timeout | undefined;
        try {
          const count = await Promise.race([
            this.riskOracle!.deferredCount(),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new Error('deferredCount query timeout')), 15000);
              timeout.unref();
            }),
          ]);
          const countNum = Number(count);
          if (!Number.isFinite(countNum) || countNum < 0)
            throw new Error('Invalid deferredCount value');
          monitor.setOracleDeferredCount(countNum);
          logger.debug('RiskOracle deferredCount updated', { count: countNum });
        } catch (error) {
          logger.warn('Failed to read RiskOracle deferredCount', {
            error: (error as Error).message,
          });
        } finally {
          if (timeout) clearTimeout(timeout);
        }
      })();
      this.deferredCountPoll = operation;
      await operation;
      if (this.deferredCountPoll === operation) this.deferredCountPoll = null;
      if (this.deferredCountReporting) {
        this.deferredCountTimer = setTimeout(() => void poll(), intervalMs);
        this.deferredCountTimer.unref();
      }
    };

    void poll();
    logger.info('RiskOracle deferred count monitoring started', {
      intervalMs,
      riskOracleAddress: this.riskOracle.target,
    });
  }
}

export default BlockchainPublisher;
