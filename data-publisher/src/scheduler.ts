import cron, { ScheduledTask } from 'node-cron';
import { DataCollector } from './collector';
import { DataProcessor } from './processor';
import { BlockchainPublisher } from './publisher';
import { ClusterCoordinator } from './cluster-coordinator';
import { SyncJob, RiskProfile, TxResult } from './types';
import { config } from './config';
import { scheduledProfiles } from './daily-registry';
import logger from './logger';

// ─── Lightweight Promise-based Mutex (replaces boolean lock) ─────────────────

class AsyncMutex {
  private _locked = false;
  private _waiters: Array<(release: () => void) => void> = [];

  async acquire(): Promise<() => void> {
    if (!this._locked) {
      this._locked = true;
      return this._makeRelease();
    }
    return new Promise((resolve) => {
      this._waiters.push(resolve);
    });
  }

  /**
   * [Audit 2026-12-07 #12 P1] The release closure must be idempotent.
   * The old implementation released twice on the short-circuit paths (the
   * release inside the try block plus the release in the finally block). The
   * first release handed the lock to a waiter (which was already running),
   * the second release found no waiter and cleared the lock — so a full and
   * an incremental sync could run concurrently on the same instance.
   */
  private _makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._release();
    };
  }

  private _release(): void {
    const next = this._waiters.shift();
    if (next) {
      next(this._makeRelease());
    } else {
      this._locked = false;
    }
  }
}

/**
 * Monitoring surface used by the scheduler.
 * [Audit 2026-12-07 #12 P2] The scheduler held no reference to the monitor,
 * so recordSync/recordPublish/recordFailure and the data-source gauge were
 * dead code and the "consecutive sync failures" alert could never fire.
 * Structural typing keeps the scheduler independent of the monitor class.
 */
export interface SchedulerMonitor {
  recordSync(type: string, status: 'success' | 'failed', durationSec: number): void;
  recordPublish(count: number): void;
  recordFailure(count: number): void;
  /**
   * [Audit 2026-12-07 #12 P2] Optional so an implementer that predates this
   * member keeps compiling; the caller guards with a typeof check.
   */
  recordGas?(gas: bigint): void;
  setAddressesTotal(count: number): void;
  setPendingUpdates(count: number): void;
  setDataSourceDown(source: string, isDown: boolean): void;
}

/**
 * Job Scheduler — orchestrates data collection, processing, and publishing
 * With cluster support: uses distributed locks to prevent duplicate syncs
 */
export class JobScheduler {
  private collector: DataCollector;
  private processor: DataProcessor;
  private publisher: BlockchainPublisher;
  private cluster?: ClusterCoordinator;
  private jobs: Map<string, SyncJob> = new Map();
  private tasks: ScheduledTask[] = [];
  private isRunning: boolean = false;
  private localMutex: AsyncMutex = new AsyncMutex();
  private monitor?: SchedulerMonitor;

  constructor(
    collector: DataCollector, 
    processor: DataProcessor, 
    publisher: BlockchainPublisher,
    cluster?: ClusterCoordinator,
    monitor?: SchedulerMonitor
  ) {
    this.collector = collector;
    this.processor = processor;
    this.publisher = publisher;
    this.cluster = cluster;
    this.monitor = monitor;
  }

  /** Attach the monitor after construction (index.ts wires it explicitly). */
  setMonitor(monitor: SchedulerMonitor | undefined): void {
    this.monitor = monitor;
  }

  /**
   * Start all scheduled jobs
   */
  start(): void {
    if (this.isRunning) {
      logger.warn('Scheduler already running');
      return;
    }

    // [Fix] Validate cron expressions at startup to catch errors early
    if (!cron.validate(config.scheduler.fullSync)) {
      throw new Error(`Invalid full sync cron expression: ${config.scheduler.fullSync}`);
    }
    if (!cron.validate(config.scheduler.incrementalSync)) {
      throw new Error(`Invalid incremental sync cron expression: ${config.scheduler.incrementalSync}`);
    }

    // Full sync job
    const fullSyncTask = cron.createTask(config.scheduler.fullSync, async () => {
      await this.runSyncJob('full', 'scheduled');
    }, {
      timezone: 'UTC',
      noOverlap: true,
    });
    this.tasks.push(fullSyncTask);
    fullSyncTask.start();
    logger.info('Full sync scheduled', { cron: config.scheduler.fullSync });

    // Incremental sync job
    const incrementalTask = cron.createTask(config.scheduler.incrementalSync, async () => {
      await this.runSyncJob('incremental', 'scheduled');
    }, {
      timezone: 'UTC',
      noOverlap: true,
    });
    this.tasks.push(incrementalTask);
    incrementalTask.start();
    logger.info('Incremental sync scheduled', { cron: config.scheduler.incrementalSync });

    this.isRunning = true;
    logger.info('Scheduler started with all jobs');
  }

  /**
   * Run full sync immediately
   */
  async runFullSync(): Promise<SyncJob> {
    return this.runSyncJob('full', 'direct');
  }

  /**
   * Run incremental sync immediately
   */
  async runIncrementalSync(): Promise<SyncJob> {
    return this.runSyncJob('incremental', 'direct');
  }

  /**
   * Execute a sync job with cluster locking
   */
  private async runSyncJob(type: 'full' | 'incremental', origin: 'scheduled' | 'direct'): Promise<SyncJob> {
    const jobId = type;
    const release = await this.localMutex.acquire();
    // This gauge describes the current sync round, not the Redis backlog.
    // Reset after taking the local mutex, even if the cluster lock then fails.
    this.setPendingUpdates(0);
    const uniqueJobId = `${type}-${Date.now()}`;
    // [M-7 Fix] 限制单个错误消息长度，防止内存无限增长
    const MAX_ERROR_LENGTH = 500;
    const MAX_ERRORS_PER_JOB = 50;
    const truncateError = (err: string): string =>
      err.length > MAX_ERROR_LENGTH ? err.slice(0, MAX_ERROR_LENGTH) + '... [truncated]' : err;
    const job: SyncJob = {
      id: uniqueJobId,
      type,
      startedAt: new Date(),
      addressesProcessed: 0,
      addressesUpdated: 0,
      errors: [],
      status: 'running',
    };

    // [Audit 2026-12-07 #12 P2] The map was keyed by the job *type* ('full' /
    // 'incremental') instead of the unique job id, so getJob(uniqueJobId) could
    // never resolve and the 100-job retention bound below was dead code: the
    // map only ever held two entries.
    this.jobs.set(uniqueJobId, job);
    // [Fix] Prevent unbounded memory growth: keep only last 100 jobs
    const jobKeys = Array.from(this.jobs.keys());
    if (jobKeys.length > 100) {
      const toRemove = jobKeys.slice(0, jobKeys.length - 100);
      for (const key of toRemove) {
        this.jobs.delete(key);
      }
    }

    // 集群锁查询也必须受本地 mutex 的异常安全保护；否则一次 Redis
    // 故障会让后续所有同步永久等待。
    if (this.cluster) {
      let lockAcquired: boolean;
      try {
        lockAcquired = await this.cluster.acquireLock(`sync:${type}`);
      } catch (error) {
        job.status = 'failed';
        job.completedAt = new Date();
        job.errors.push(truncateError(`Failed to acquire distributed lock: ${(error as Error).message}`));
        logger.error('Distributed lock acquisition failed', {
          jobId,
          error: (error as Error).stack,
        });
        release();
        this.recordSyncOutcome(job);
        return job;
      }
      if (!lockAcquired) {
        logger.info(`Another instance is running ${type} sync, skipping`);
        job.status = 'skipped';
        job.completedAt = new Date();
        job.errors.push(truncateError('Skipped: another instance holds the lock'));
        release();
        this.recordSyncOutcome(job);
        return job;
      }
    }

    logger.info(`Starting ${type} sync job`, { jobId, instanceId: config.cluster.instanceId });

    let outstanding = 0;
    try {
      // Step 1: Collect data
      logger.info('Step 1: Collecting data from sources...');
      const rawData = await this.collector.collectAll();
      job.addressesProcessed = rawData.length;
      this.reportDataSourceHealth();
      this.setAddressesTotal(job.addressesProcessed);

      // [AUDIT FIX 2026-12-08 P1] 采集失败必须显式失败，不能把「被截断的部分数据」
      // 当成完整数据发布：此前 collectAll 只 log warning，OpenSanctions 分页中止
      // 之类的失败会被静默吞掉，制裁数据可能静默缺失。
      const collectionErrors = this.getCollectionErrors();
      if (collectionErrors.length > 0) {
        for (const message of collectionErrors) {
          if (job.errors.length >= MAX_ERRORS_PER_JOB) break;
          job.errors.push(truncateError(message));
        }
        job.status = 'failed';
        job.completedAt = new Date();
        logger.error(`${type} sync aborted: ${collectionErrors.length} data source(s) failed`, {
          jobId,
          errors: collectionErrors,
        });
        return job;
      }

      if (rawData.length === 0) {
        logger.warn('No data collected from any source');
        job.status = 'completed';
        job.completedAt = new Date();
        // The lock and the local mutex are released by the finally block.
        return job;
      }

      // Step 2: Process data
      logger.info('Step 2: Processing raw data...');
      const profiles = this.processor.process(rawData);

      // Step 3: Partition addresses (if cluster mode)
      let profilesToProcess = profiles;
      if (this.cluster) {
        const addresses = profiles.map(p => p.address);
        const myPartition = await this.cluster.getAddressPartition(addresses);
        const myAddresses = new Set(myPartition);
        profilesToProcess = profiles.filter(p => myAddresses.has(p.address));
        
        logger.info(`Partitioned ${profiles.length} profiles to ${profilesToProcess.length} for this instance`);
      }

      // Step 4: Get on-chain data to filter for updates (only for incremental)
      let profilesToUpdate: RiskProfile[] = profilesToProcess;
      
      if (type === 'incremental' && profilesToProcess.length > 0) {
        logger.info('Step 3: Checking on-chain state for incremental updates...');
        const addresses = profilesToProcess.map(p => p.address);
        const onChainData = await this.publisher.getOnChainData(addresses);
        profilesToUpdate = this.processor.filterForUpdate(profilesToProcess, onChainData);
        
        logger.info(`Filtered ${profilesToProcess.length} profiles to ${profilesToUpdate.length} needing updates`, {
          skipped: profilesToProcess.length - profilesToUpdate.length,
        });
      }

      if (origin === 'scheduled') {
        profilesToUpdate = scheduledProfiles(config.publisher, profilesToUpdate);
      }
      if (profilesToUpdate.length === 0) {
        logger.info('No profiles need updating, skipping publish');
        job.status = 'completed';
        job.completedAt = new Date();
        // The lock and the local mutex are released by the finally block.
        return job;
      }

      // Step 5: Estimate gas and publish
      logger.info('Step 4: Publishing to blockchain...');
      const gasEstimate = await this.publisher.estimateGasCost(profilesToUpdate.length);
      logger.info(`Estimated gas cost: ${gasEstimate.eth} ETH`, gasEstimate);

      this.setPendingUpdates(profilesToUpdate.length);

      // [Audit 2026-12-07 #12 P2] Fencing: verify that this instance still
      // owns the distributed lock before it writes. A second instance can take
      // over a lock whose owner lost its Redis connection; without this check
      // both instances would publish concurrently.
      await this.assertClusterLockOwnership(type);

      const results = await this.publisher.publish(profilesToUpdate, async () => {
        // Re-checked before every single write.
        await this.assertClusterLockOwnership(type);
      });

      // Dry-run placeholders are successful simulations, never on-chain updates.
      const actual = results.filter(r => !r.hash.startsWith('dryrun-') || r.status !== 'success');
      outstanding = actual.filter(r =>
        r.status === 'pending' || (r.status === 'skipped' &&
          ['deferred', 'skipped-lock-failed', 'skipped-backend-writing'].includes(r.hash))
      ).length;
      job.addressesUpdated = actual.filter(r => r.status === 'success').length;
      const failures = results.filter(r => r.status === 'failed');

      this.recordPublishResults(actual);

      for (const f of failures) {
        if (job.errors.length >= MAX_ERRORS_PER_JOB) break;
        job.errors.push(truncateError(f.error || 'Unknown error'));
      }

      job.status = failures.length ? 'failed' : 'completed';
      job.completedAt = new Date();

      logger.log(failures.length ? 'error' : 'info', `${type} sync ${job.status}`, {
        jobId,
        processed: job.addressesProcessed,
        updated: job.addressesUpdated,
        simulated: results.length - actual.length,
        failed: failures.length,
        duration: job.completedAt.getTime() - job.startedAt.getTime(),
      });

    } catch (error) {
      job.status = 'failed';
      job.completedAt = new Date();
      job.errors.push(truncateError((error as Error).message));
      
      logger.error(`${type} sync failed`, {
        jobId,
        error: (error as Error).stack,
      });
    } finally {
      this.setPendingUpdates(outstanding);
      try {
        // 先释放集群锁，再唤醒本地等待者，避免下一个任务被误判为冲突。
        await this.releaseLock(type);
      } finally {
        release();
        this.recordSyncOutcome(job);
      }
    }

    return job;
  }

  /**
   * Verify that this instance still owns the distributed sync lock.
   * Errors are marked so the publisher aborts the whole batch instead of
   * continuing with a lost lock.
   */
  private async assertClusterLockOwnership(type: string): Promise<void> {
    const cluster = this.cluster as unknown as
      | { isLockOwner?: (name: string) => Promise<boolean> }
      | undefined;
    if (!cluster || typeof cluster.isLockOwner !== 'function') return;
    const owned = await cluster.isLockOwner(`sync:${type}`);
    if (!owned) {
      const error = new Error(
        `Lost the distributed lock for sync:${type}; aborting to avoid concurrent writers`
      );
      (error as unknown as { fencing?: boolean }).fencing = true;
      throw error;
    }
  }

  /** Publish/success/failure counters for the Prometheus endpoint. */
  private recordPublishResults(results: TxResult[]): void {
    const monitor = this.monitor;
    if (!monitor) return;
    const succeeded = results.filter((r) => r.status === 'success').length;
    const failed = results.filter((r) => r.status === 'failed').length;
    try {
      if (succeeded > 0) monitor.recordPublish(succeeded);
      if (failed > 0) monitor.recordFailure(failed);
      // [Audit 2026-12-07 #12 P2] recordGas had no call site anywhere in src,
      // so the fides_gas_used histogram ("Gas used per sync transaction")
      // stayed empty and no dashboard could show real gas cost.
      // One observation per confirmed transaction: publishSingle returns
      // exactly one TxResult per transaction. Skipped and dry-run results
      // carry gasUsed 0n and failed ones must not be counted, so only a
      // successful result with a positive bigint is observed.
      if (typeof monitor.recordGas === 'function') {
        for (const r of results) {
          if (r.status === 'success' && typeof r.gasUsed === 'bigint' && r.gasUsed > BigInt(0)) {
            monitor.recordGas(r.gasUsed);
          }
        }
      }
    } catch (error) {
      logger.debug('Failed to record publish metrics', { error: (error as Error).message });
    }
  }

  /** Number of profiles waiting to be published. */
  private setPendingUpdates(count: number): void {
    if (!this.monitor) return;
    try {
      this.monitor.setPendingUpdates(count);
    } catch (error) {
      logger.debug('Failed to record pending updates', { error: (error as Error).message });
    }
  }

  /** Total number of addresses seen in the last collection. */
  private setAddressesTotal(count: number): void {
    if (!this.monitor) return;
    try {
      this.monitor.setAddressesTotal(count);
    } catch (error) {
      logger.debug('Failed to record address total', { error: (error as Error).message });
    }
  }

  /**
   * Per-source collection failures of the last round.
   * [AUDIT FIX 2026-12-08 P1] 采集失败必须能被调用方看到，而不是被静默降级为部分数据。
   */
  private getCollectionErrors(): string[] {
    const collector = this.collector as unknown as
      | { getCollectionErrors?: () => Record<string, string> }
      | undefined;
    if (!collector || typeof collector.getCollectionErrors !== 'function') return [];
    try {
      const errors = collector.getCollectionErrors();
      return Object.values(errors || {});
    } catch (error) {
      logger.debug('Failed to read collection errors', { error: (error as Error).message });
      return [];
    }
  }

  /**
   * Per-source reachability. The collector knows which source failed; the
   * gauge drives the "data source unreachable" alert.
   */
  private reportDataSourceHealth(): void {
    const monitor = this.monitor;
    if (!monitor) return;
    const collector = this.collector as unknown as
      | { getSourceHealth?: () => Record<string, boolean> }
      | undefined;
    if (!collector || typeof collector.getSourceHealth !== 'function') return;
    try {
      const health = collector.getSourceHealth();
      for (const [source, healthy] of Object.entries(health)) {
        monitor.setDataSourceDown(source, !healthy);
      }
    } catch (error) {
      logger.debug('Failed to record data source health', { error: (error as Error).message });
    }
  }

  /** Sync outcome for the metrics endpoint and the failure alert. */
  private recordSyncOutcome(job: SyncJob): void {
    const monitor = this.monitor;
    if (!monitor) return;
    const durationSec = job.completedAt
      ? Math.max(0, (job.completedAt.getTime() - job.startedAt.getTime()) / 1000)
      : 0;
    try {
      monitor.recordSync(job.type, job.status === 'failed' ? 'failed' : 'success', durationSec);
    } catch (error) {
      logger.debug('Failed to record sync metrics', { error: (error as Error).message });
    }
  }

  /**
   * Release lock if cluster mode
   */
  private async releaseLock(type: string): Promise<void> {
    if (this.cluster) {
      try {
        await this.cluster.releaseLock(`sync:${type}`);
      } catch (err) {
        logger.error('Failed to release lock', { error: (err as Error).message });
      }
    }
  }

  /**
   * Get all jobs (running and historical)
   */
  getJobs(): SyncJob[] {
    return Array.from(this.jobs.values()).sort((a, b) => 
      b.startedAt.getTime() - a.startedAt.getTime()
    );
  }

  /**
   * Get a specific job by ID
   */
  getJob(id: string): SyncJob | undefined {
    return this.jobs.get(id);
  }

  /**
   * Stop all scheduled jobs
   */
  async stop(): Promise<void> {
    for (const task of this.tasks) {
      task.stop();
    }
    this.tasks = [];
    this.isRunning = false;
    // 获取再释放 mutex，表示所有已进入队列的同步均已结束。
    const release = await this.localMutex.acquire();
    release();
    logger.info('Scheduler stopped');
  }

  /**
   * Check if scheduler is running
   */
  isActive(): boolean {
    return this.isRunning;
  }
}

export default JobScheduler;
