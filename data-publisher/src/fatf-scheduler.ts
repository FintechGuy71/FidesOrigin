import cron, { ScheduledTask } from 'node-cron';
import { FATFCollector } from './fatf-collector';
import { OpenSanctionsCollector } from './opensanctions-collector';
import { AddressEnricher } from './address-enricher';
import { FATFPublisher, requiresIsolatedWriter } from './fatf-publisher';
import { config } from './config';
import logger from './logger';

/**
 * Outcome of a single FATF pipeline run.
 *
 * [Audit 2026-12-07 #08 P3] runPipeline() used to return Promise<void> and
 * swallowed every error, so a caller (cron, tests, the scheduler in
 * index.ts) could not tell a successful run from a failed one — the only
 * signal was a log line. The pipeline now returns a result object.
 */
export interface FATFPipelineResult {
  status: 'success' | 'failed' | 'skipped';
  onlineVerified?: boolean;
  error?: string;
  addressesEnriched: number;
  published: number;
  simulated: number;
  failed: number;
  skipped: number;
  elapsedMs: number;
}

/**
 * FATFScheduler — weekly orchestrator for the full FATF pipeline:
 *
 *  1. FATFCollector.collect()           — country-level risk lists
 *  2. OpenSanctionsCollector             — address-level OFAC SDN crypto entries
 *  3. AddressEnricher.enrich()          — cross-reference → boosted tiers
 *  4. FATFPublisher.publish()           — write on-chain
 *
 * Cron: every Monday at 03:17 UTC (`17 3 * * 1`).
 */
export class FATFScheduler {
  private fatfCollector: FATFCollector;
  private openSanctions: OpenSanctionsCollector;
  private enricher: AddressEnricher;
  private publisher?: FATFPublisher;
  private task?: ScheduledTask;
  private running = false;

  constructor(opts?: {
    fatfCollector?: FATFCollector;
    openSanctions?: OpenSanctionsCollector;
    enricher?: AddressEnricher;
    publisher?: FATFPublisher;
  }) {
    this.fatfCollector = opts?.fatfCollector ?? new FATFCollector({
      blacklistUrl: config.fatf.blacklistUrl,
      greylistUrl: config.fatf.greylistUrl,
      useFallback: config.fatf.useFallback,
    });
    this.openSanctions = opts?.openSanctions ?? new OpenSanctionsCollector({ timeout: config.fatf.ofacTimeout });
    this.enricher = opts?.enricher ?? new AddressEnricher();
    this.publisher = opts?.publisher;
  }

  /**
   * Start the weekly cron job.
   * [Audit-Fix #29] Note: The cron job starts immediately, but the first pipeline run
   * is deferred until the first cron tick. This avoids running the pipeline during
   * service startup when other components (e.g., publisher) may not be fully initialized.
   * If immediate execution is needed, call runPipeline() explicitly after start().
   */
  start(): void {
    if (!config.fatf.enabled) {
      logger.info('FATFScheduler: disabled via config, skipping');
      return;
    }
    if (requiresIsolatedWriter()) {
      logger.warn('FATFScheduler: skipping live Sepolia schedule outside PUBLISHER_FATF_ONLY mode');
      return;
    }
    if (this.task) {
      logger.warn('FATFScheduler already running');
      return;
    }

    const cronExpr = config.fatf.cron;
    if (!cron.validate(cronExpr)) throw new Error(`Invalid FATF cron expression: ${cronExpr}`);
    logger.info('FATFScheduler: scheduling', { cron: cronExpr });

    this.task = cron.createTask(cronExpr, async () => {
      // [Audit 2026-12-07 #08 P3] runPipeline() 现在返回结果对象而不是 void，
      // 但原来的 cron 回调直接丢弃它 —— 每周任务失败与否依旧只有 runPipeline
      // 内部那条 log。这里把结果落到一条结构化日志上，status 非 success 时升级为 error。
      const result = await this.runPipeline();
      if (result.status !== 'success') {
        logger.error('FATFScheduler: scheduled pipeline did not complete successfully', {
          status: result.status,
          onlineVerified: result.onlineVerified,
          error: result.error,
          addressesEnriched: result.addressesEnriched,
          published: result.published,
          simulated: result.simulated,
          failed: result.failed,
          skipped: result.skipped,
          elapsedMs: result.elapsedMs,
        });
      }
    }, {
      timezone: 'UTC',
      noOverlap: true,
    });
    // node-cron v4 的 createTask() 只构造任务，不会排程；必须显式 start()。
    // 缺少这一行时日志照样打印 "started"，但每周任务永不触发（FATF 富化链路在
    // 生产姿态 FATF_DRY_RUN=false 下完全没有执行路径）。
    this.task.start();

    logger.info('FATFScheduler: started');
  }

  /**
   * Stop the cron job.
   */
  async stop(): Promise<void> {
    if (this.task) {
      this.task.stop();
      this.task = undefined;
    }
    while (this.running) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    logger.info('FATFScheduler: stopped');
  }

  /**
   * Execute the full FATF enrichment pipeline.
   * Can be called manually or via cron.
   *
   * [Audit 2026-12-07 #08 P3] Returns a result instead of void so the caller
   * can tell success from failure. The error is still logged (and not
   * re-thrown) because the cron callback has nowhere to report it to.
   */
  async runPipeline(): Promise<FATFPipelineResult> {
    if (this.running) {
      logger.warn('FATFScheduler: pipeline already running, skipping');
      return {
        status: 'skipped',
        error: 'A FATF pipeline run is already in progress',
        addressesEnriched: 0,
        published: 0,
        simulated: 0,
        failed: 0,
        skipped: 0,
        elapsedMs: 0,
      };
    }

    this.running = true;
    const startedAt = Date.now();

    logger.info('═══════════════════════════════════════');
    logger.info('  FATF Pipeline — started');
    logger.info('═══════════════════════════════════════');

    try {
      // ─── Step 1: FATF country lists ───
      logger.info('[1/4] Collecting FATF country lists...');
      const fatfCountries = await this.fatfCollector.collectOnline();
      const blacklistCount = fatfCountries.filter(c => c.listType === 'blacklist').length;
      const greylistCount = fatfCountries.filter(c => c.listType === 'greylist').length;
      logger.info(`[1/4] FATF lists: ${blacklistCount} blacklist + ${greylistCount} greylist = ${fatfCountries.length} total`);

      // ─── Step 2: OpenSanctions OFAC SDN crypto entries ───
      logger.info('[2/4] Collecting OFAC SDN crypto addresses from OpenSanctions...');
      const { entries: ofacEntries } = await this.openSanctions.collectVerifiedFTM();
      logger.info(`[2/4] OpenSanctions: ${ofacEntries.length} crypto-related entries`);

      if (ofacEntries.length === 0) {
        logger.warn('FATFScheduler: no OFAC crypto entries collected, aborting pipeline');
        return {
          status: 'skipped',
          error: 'No OFAC crypto entries were collected',
          addressesEnriched: 0,
          published: 0,
          simulated: 0,
          failed: 0,
          skipped: 0,
          elapsedMs: Date.now() - startedAt,
        };
      }

      // ─── Step 3: Cross-reference enrichment ───
      logger.info('[3/4] Enriching addresses with FATF jurisdiction data...');
      const enrichments = this.enricher.enrich(ofacEntries, fatfCountries);
      const ethAddresses = [...enrichments.values()].filter(e => e.address.match(/^0x[0-9a-fA-F]{40}$/));

      const critical = ethAddresses.filter(e => e.boostedTier === 'CRITICAL').length;
      const high = ethAddresses.filter(e => e.boostedTier === 'HIGH').length;
      const medium = ethAddresses.filter(e => e.boostedTier === 'MEDIUM').length;

      logger.info(`[3/4] Enrichment complete: ${enrichments.size} total addresses`, {
        ethAddresses: ethAddresses.length,
        critical,
        high,
        medium,
      });

      if (ethAddresses.length === 0) {
        logger.warn('FATFScheduler: no Ethereum addresses to publish, aborting');
        return {
          status: 'skipped',
          error: 'No Ethereum addresses to publish',
          addressesEnriched: enrichments.size,
          published: 0,
          simulated: 0,
          failed: 0,
          skipped: 0,
          elapsedMs: Date.now() - startedAt,
        };
      }

      // ─── Step 4: Publish to RiskRegistry ───
      logger.info('[4/4] Publishing to RiskRegistry...');

      // Filter to only Ethereum addresses for on-chain publishing
      const ethEnrichments = new Map<string, typeof ethAddresses[0]>();
      for (const [addr, jur] of enrichments) {
        if (addr.match(/^0x[0-9a-fA-F]{40}$/)) {
          ethEnrichments.set(addr, jur);
        }
      }

      if (!this.publisher) {
        // Initialise publisher on first run
        const publisher = new FATFPublisher();
        await publisher.initialize();
        this.publisher = publisher;
      }

      const onlineVerified = ethAddresses.every(entry => entry.onlineVerified === true);
      const results = await this.publisher.publish(ethEnrichments);
      const published = results.filter(r => r.status === 'success').length;
      const simulated = results.filter(r => r.status === 'dry-run').length;
      const failed = results.filter(r => r.status === 'failed').length;
      // [Audit 2026-12-07 #08 P2] 频率窗口内被跳过的地址单独计数，
      // 否则它们和真正的失败混在一起，看不出制裁数据有没有写上链。
      const skipped = results.filter(r => r.status === 'skipped').length;

      const reported = new Set(results.map(r => r.address));
      const complete = results.length === ethEnrichments.size
        && reported.size === ethEnrichments.size
        && [...ethEnrichments.keys()].every(addr => reported.has(addr));
      const error = !complete ? 'FATF publish results do not match the requested addresses'
        : failed > 0 ? `${failed} FATF updates failed` : undefined;
      const status = error ? 'failed' : skipped === results.length ? 'skipped' : 'success';
      const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
      logger.info('═══════════════════════════════════════');
      logger.log(error ? 'error' : 'info', `FATF Pipeline — ${status}`, {
        error,
        elapsed: `${elapsed}s`,
        totalAddresses: ethEnrichments.size,
        onlineVerified,
        published,
        simulated,
        failed,
        skipped,
        critical,
        high,
        medium,
      });
      logger.info('═══════════════════════════════════════');

      return {
        status,
        error,
        onlineVerified,
        addressesEnriched: enrichments.size,
        published,
        simulated,
        failed,
        skipped,
        elapsedMs: Date.now() - startedAt,
      };

    } catch (error) {
      const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
      logger.error('FATFScheduler: pipeline FAILED', {
        error: (error as Error).stack,
        elapsed: `${elapsed}s`,
      });
      // [Audit 2026-12-07 #08 P3] 错误不再被完全吞掉：结果对象里带上原因，
      // 调用方（cron / 测试 / index.ts）可以据此判断这一轮是否成功。
      return {
        status: 'failed',
        error: (error as Error).message,
        addressesEnriched: 0,
        published: 0,
        simulated: 0,
        failed: 0,
        skipped: 0,
        elapsedMs: Date.now() - startedAt,
      };
    } finally {
      this.running = false;
    }
  }

  /**
   * Whether the pipeline is currently running.
   */
  isRunning(): boolean {
    return this.running;
  }
}

export default FATFScheduler;
