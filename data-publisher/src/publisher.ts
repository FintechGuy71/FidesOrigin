import {
  ethers,
  Contract,
  Signer,
  JsonRpcProvider,
  TransactionResponse,
  NonceManager,
} from 'ethers';
import { randomUUID } from 'crypto';
import { createClient, RedisClientType } from 'redis';
import { RiskProfile, PublisherConfig, TxResult, RiskTier } from './types';
import { config } from './config';
import logger from './logger';
import { createKeyManager } from './kms-key-manager';
import { getMessageQueue, MessageEnvelope, MessageQueue } from './message-queue';
import { MonitorServer } from './monitor';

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

  constructor(private redisUrl: string) {}

  private async getRedis(): Promise<RedisClientType> {
    if (this.redis) return this.redis;
    if (!this.redisConnection) {
      const connection = (async (): Promise<RedisClientType> => {
        const client = createClient({ url: this.redisUrl }) as RedisClientType;
        client.on('error', (err) =>
          logger.error('Lock manager Redis error', { error: err.message })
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
        logger.warning('Lock acquire timeout', { resource, lockKey, blockingTimeout });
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
      const released = result === 1;

      if (released) {
        logger.info('Lock released', { resource, lockKey });
      } else {
        logger.warning('Lock release failed or expired', { resource, lockKey });
      }

      return released;
    } catch (error) {
      logger.error('Lock release error', { resource, lockKey, error: (error as Error).message });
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
      return result === 1;
    } catch (error) {
      logger.error('Lock extend error', { resource, error: (error as Error).message });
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
          logger.warning('Watchdog lock ownership lost', { resource, lockKey });
          this.stopWatchdog(resource, token);
          return;
        }
        logger.debug('Watchdog lock extended', { resource, lockKey });
      } catch (error) {
        logger.error('Watchdog renewal error; retrying before TTL expiry', {
          resource,
          error: (error as Error).message,
        });
      }
      if (this.watchdogTokens.get(resource) === token) {
        const timer = setTimeout(renew, intervalMs);
        timer.unref();
        this.watchdogTimers.set(resource, timer);
      }
    };

    const timer = setTimeout(renew, intervalMs);
    timer.unref();
    this.watchdogTimers.set(resource, timer);
  }

  private stopWatchdog(resource: string, expectedToken?: string): void {
    if (expectedToken && this.watchdogTokens.get(resource) !== expectedToken) return;
    const timer = this.watchdogTimers.get(resource);
    if (timer) clearTimeout(timer);
    this.watchdogTimers.delete(resource);
    this.watchdogTokens.delete(resource);
  }

  async close(): Promise<void> {
    for (const resource of [...this.watchdogTimers.keys()]) this.stopWatchdog(resource);
    this.watchdogTokens.clear();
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
        const { address, score, tier, chain } = envelope.payload as any;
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
        const chainNames: Record<number, string> = {
          1: 'ethereum',
          11155111: 'sepolia',
          10: 'optimism',
          56: 'bsc',
          137: 'polygon',
          42161: 'arbitrum',
          8453: 'base',
          324: 'zksync',
          59144: 'linea',
        };
        const configuredChain = chainNames[config.publisher.chainId];
        if (
          chain !== undefined &&
          (typeof chain !== 'string' || !configuredChain || chain.toLowerCase() !== configuredChain)
        ) {
          throw new Error(
            `Message chain ${chain} does not match configured chain ${configuredChain || config.publisher.chainId}`
          );
        }

        // 构建 RiskProfile 并发布到链上
        const profile: RiskProfile = {
          address,
          riskScore: Math.round(score),
          tier: this.tierStringToNumber(tier),
          tags: [],
          isSanctioned: false,
          source: envelope.source || 'backend',
          confidence: 1.0,
          timestamp: Date.now(),
        };

        // 使用锁保护发布
        const result = await this.publishSingleWithLock(profile);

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
  ): Promise<Map<string, { score: number; tier: number; sanctioned: boolean; timestamp: number }>> {
    const results = new Map();
    // [Audit-Fix #14] Limit concurrency to prevent RPC rate limiting
    const MAX_CONCURRENT = 5;

    for (let i = 0; i < addresses.length; i += 10) {
      const batch = addresses.slice(i, i + 10);

      // Process in sub-batches with limited concurrency
      for (let j = 0; j < batch.length; j += MAX_CONCURRENT) {
        const concurrentBatch = batch.slice(j, j + MAX_CONCURRENT);
        const promises = concurrentBatch.map(async (addr) => {
          try {
            const profile = await this.contract.riskProfiles(addr);
            return {
              address: addr,
              score: Number(profile[0]),
              tier: Number(profile[3]),
              sanctioned: profile[5],
              timestamp: Number(profile[2]),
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
  async publish(profiles: RiskProfile[]): Promise<TxResult[]> {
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

    // P0-3 Fix: 检查 backend 是否正在写入
    if (this.lockEnabled) {
      const isBackendWriting = await this.lockManager.isLocked('chain:write');
      if (isBackendWriting) {
        logger.warning('Backend is writing to chain, publisher will skip this batch', {
          profilesCount: profiles.length,
        });

        // P1-2 Fix: 将消息发送到队列，等待 publisher 后续处理
        for (const profile of profiles) {
          try {
            await this.messageQueue.publishRiskUpdate(
              profile.address,
              profile.riskScore,
              this.tierNumberToString(profile.tier),
              'publisher-retry'
            );
          } catch (e) {
            logger.error('Failed to queue profile for later', {
              address: profile.address,
              error: (e as Error).message,
            });
          }
        }

        return profiles.map(() => ({
          hash: 'skipped-backend-writing',
          status: 'skipped' as const,
          error: 'Backend is writing to chain, queued for later',
        }));
      }
    }

    // P0-3 Fix: 获取链上写入独占锁
    let lockToken: string | null = null;
    if (this.lockEnabled) {
      lockToken = await this.lockManager.acquireLock('chain:write', 60, true, 30);
      if (!lockToken) {
        logger.warning('Failed to acquire chain write lock, skipping batch', {
          profilesCount: profiles.length,
        });
        return profiles.map(() => ({
          hash: 'skipped-lock-failed',
          status: 'skipped' as const,
          error: 'Failed to acquire chain write lock',
        }));
      }
      logger.info('Acquired chain write lock for batch publish', {
        profilesCount: profiles.length,
      });
    }

    const results: TxResult[] = [];
    const batchSize = config.publisher.batchSize;

    try {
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
          try {
            const result = await this.publishSingle(profile);
            results.push(result);

            // P1-2 Fix: 发布成功后，通知 backend
            if (result.status === 'success') {
              try {
                await this.messageQueue.publishRiskUpdate(
                  profile.address,
                  profile.riskScore,
                  this.tierNumberToString(profile.tier),
                  'publisher'
                );
              } catch (e) {
                logger.debug('Failed to publish confirmation to queue', {
                  address: profile.address,
                  error: (e as Error).message,
                });
              }
            }
          } catch (error) {
            results.push({
              hash: '',
              status: 'failed',
              error: (error as Error).message,
            });
            logger.error(`Failed to publish profile for ${profile.address}`, {
              error: (error as Error).message,
            });
          }

          // Rate limiting between transactions
          if (config.publisher.txInterval > 0) {
            await new Promise((resolve) => setTimeout(resolve, config.publisher.txInterval));
          }
        }
      }
    } finally {
      // P0-3 Fix: 确保锁被释放（即使发布失败）
      if (lockToken) {
        const released = await this.lockManager.releaseLock('chain:write', lockToken);
        logger.info('Released chain write lock after batch publish', { released });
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
   * Publish a single risk profile
   * [Audit Fix #10] Added idempotency check: skips if on-chain data is already up to date.
   */
  private async publishSingle(profile: RiskProfile): Promise<TxResult> {
    // Final write-boundary guard: every caller, including queue subscribers, is dry-run safe.
    if (config.publisher.dryRun) {
      logger.info(`[DRY RUN] Would publish ${profile.address}`);
      return { hash: `dryrun-${profile.address}`, status: 'success' };
    }

    // riskProfiles is a public mapping and returns zero values for unknown
    // addresses. Any actual read failure must stop the write: treating an RPC
    // outage as "not registered" can overwrite valid state or waste gas.
    const onChain = await this.contract.riskProfiles(profile.address);
    const onChainScore = Number(onChain[0]);
    const onChainTier = Number(onChain[3]);
    const onChainSanctioned = onChain[5];

    if (this.isSameProfile(profile, onChainScore, onChainTier, onChainSanctioned)) {
      logger.info(`[Idempotent] Skipping ${profile.address} — on-chain data already up to date`, {
        score: onChainScore,
        tier: onChainTier,
        sanctioned: onChainSanctioned,
      });
      return {
        hash: 'skipped',
        status: 'skipped',
        gasUsed: BigInt(0),
        blockNumber: 0,
      };
    }
    // D1-AUDIT1-060 fix: use ethers.encodeBytes32String for correct UTF-8 handling
    const tagsBytes32 = profile.tags.map((t) => ethers.encodeBytes32String(t));

    // Build gas params
    const feeData = await this.provider.getFeeData();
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

    // Send transaction
    const tx: TransactionResponse = await this.contract.updateRiskProfile(
      profile.address,
      profile.riskScore,
      profile.tier,
      tagsBytes32,
      profile.isSanctioned,
      gasParams
    );

    logger.debug(`Transaction sent: ${tx.hash}`, {
      address: profile.address,
      score: profile.riskScore,
      tier: profile.tier,
    });

    // Always clear the timeout: a fast confirmation must not leave a 120s
    // rejected timer and event-loop handle behind.
    let confirmationTimer: NodeJS.Timeout | undefined;
    let receipt;
    try {
      receipt = await Promise.race([
        tx.wait(1),
        new Promise<never>((_, reject) => {
          confirmationTimer = setTimeout(
            () => reject(new Error('Transaction confirmation timeout after 120s')),
            120_000
          );
        }),
      ]);
    } finally {
      if (confirmationTimer) clearTimeout(confirmationTimer);
    }

    if (!receipt) {
      throw new Error('Transaction receipt not received');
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

  /**
   * P0-3 Fix: 使用锁保护的单条发布
   * - 如果 backend 正在写入，等待或跳过
   */
  private async publishSingleWithLock(profile: RiskProfile): Promise<TxResult> {
    if (!this.lockEnabled) {
      return this.publishSingle(profile);
    }

    // 检查 backend 是否正在写入
    const isBackendWriting = await this.lockManager.isLocked('chain:write');
    if (isBackendWriting) {
      logger.info('Backend is writing to chain, waiting for lock release', {
        address: profile.address,
      });
    }

    // 获取锁
    const lockToken = await this.lockManager.acquireLock('chain:write', 60, true, 30);
    if (!lockToken) {
      logger.warning('Failed to acquire lock for single publish', {
        address: profile.address,
      });
      return {
        hash: 'skipped-lock-failed',
        status: 'skipped',
        error: 'Failed to acquire chain write lock',
      };
    }

    try {
      return await this.publishSingle(profile);
    } finally {
      // 确保锁被释放
      await this.lockManager.releaseLock('chain:write', lockToken);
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
   */
  private isSameProfile(
    profile: RiskProfile,
    onChainScore: number,
    onChainTier: number,
    onChainSanctioned: boolean
  ): boolean {
    return (
      profile.riskScore === onChainScore &&
      profile.tier === onChainTier &&
      profile.isSanctioned === onChainSanctioned
    );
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
      await this.provider.getBlockNumber();

      // Check role
      const hasRole = await this.contract.hasRole(this.oracleRole, this.address);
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
      const feeData = await this.provider.getFeeData();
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
