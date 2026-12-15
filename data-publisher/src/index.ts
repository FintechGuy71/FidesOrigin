import { DataCollector } from './collector';
import { DataProcessor } from './processor';
import { BlockchainPublisher } from './publisher';
import { JobScheduler } from './scheduler';
import { MonitorServer } from './monitor';
import { ClusterCoordinator } from './cluster-coordinator';
import { FATFPublisher } from './fatf-publisher';
import { FATFScheduler } from './fatf-scheduler';
import { BatchScheduler } from './batch-scheduler';
import { config } from './config';
import logger from './logger';

/**
 * FidesOrigin Data Publisher
 * Self-hosted on-chain data publishing service
 * Replaces Chainlink Functions with autonomous data pipeline
 */
async function main(): Promise<void> {
  logger.info('═══════════════════════════════════════');
  logger.info('  FidesOrigin Data Publisher v1.0.0');
  logger.info('  Self-hosted on-chain compliance data');
  logger.info(`  Instance: ${config.cluster.instanceId}`);
  logger.info('═══════════════════════════════════════');

  let cluster: ClusterCoordinator | undefined;

  try {
    // Initialize cluster coordinator (if enabled)
    if (config.cluster.enabled) {
      logger.info('Cluster mode enabled, connecting to Redis...');
      cluster = new ClusterCoordinator(config.cluster);
      await cluster.connect();
      cluster.startHeartbeat();
      logger.info('Cluster coordinator ready');
    }

    // Initialize components
    logger.info('Initializing components...');

    let publisher: BlockchainPublisher | undefined;
    let scheduler: JobScheduler | undefined;
    let weekly: FATFPublisher | undefined;
    let monitor: MonitorServer;
    if (config.fatf.only) {
      // Ordinary initialize() also starts the queue subscriber, even if both
      // regular schedulers are disabled. Do not construct it in this mode.
      weekly = new FATFPublisher();
      await weekly.initialize();
      monitor = new MonitorServer(weekly);
      logger.info('FATF-only mode. Regular, queue and batch writes disabled.');
    } else {
      publisher = new BlockchainPublisher(config.publisher);
      await publisher.initialize();
      monitor = new MonitorServer(publisher);
      publisher.startDeferredCountReporting(monitor);
      if (config.scheduler.enabled) {
        scheduler = new JobScheduler(
          new DataCollector(config.dataSources), new DataProcessor(), publisher, cluster, monitor
        );
        scheduler.start();
      }
    }

    // Start FATF pipeline (weekly)
    let fatfScheduler: FATFScheduler | undefined;
    if (config.fatf.enabled) {
      fatfScheduler = new FATFScheduler({ publisher: weekly });
      fatfScheduler.start();

      if (config.fatf.dryRun && !config.fatf.only) {
        logger.info('Running FATF pipeline in dry-run mode for initial verification...');
        // [Audit 2026-12-07 #08 P3] runPipeline() 已改为返回 FATFPipelineResult 且
        // 不再吞掉错误，原来的 .catch() 因此永远不会触发、结果也被丢弃。
        // 这里消费结果对象，让启动期这一轮的成功/失败可观测。
        fatfScheduler.runPipeline().then(result => {
          if (result.status === 'success') {
            logger.info('FATF initial pipeline completed', {
              addressesEnriched: result.addressesEnriched,
              published: result.published,
              simulated: result.simulated,
              failed: result.failed,
              skipped: result.skipped,
              elapsedMs: result.elapsedMs,
            });
          } else {
            logger.error('FATF initial pipeline did not complete successfully', {
              status: result.status,
              error: result.error,
              addressesEnriched: result.addressesEnriched,
              published: result.published,
              simulated: result.simulated,
              failed: result.failed,
              skipped: result.skipped,
              elapsedMs: result.elapsedMs,
            });
          }
        }).catch(err => {
          logger.error('FATF initial pipeline failed', { error: (err as Error).stack });
        });
      }
    }

    let batchScheduler: BatchScheduler | undefined;
    if (config.batchSync.enabled) {
      const batchSyncOpts = {
        incremental: process.env.BATCH_SYNC_INCREMENTAL === 'true',
        days: process.env.BATCH_SYNC_DAYS ? parseInt(process.env.BATCH_SYNC_DAYS, 10) : 7,
        dryRun: process.env.BATCH_SYNC_DRY_RUN === 'true' ? true : undefined,
      };
      batchScheduler = new BatchScheduler(
        process.env.BATCH_SYNC_CRON || '30 3 * * *',
        batchSyncOpts
      );
      batchScheduler.start();
    }

    monitor.start();
    let shuttingDown = false;
    const shutdown = async (signal: string, exitCode: number = 0) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`Received ${signal}, shutting down gracefully...`);
      const stops = [
        scheduler?.stop(),
        batchScheduler?.stop(),
        fatfScheduler?.stop(),
      ].filter((task): task is Promise<void> => Boolean(task));
      const stopResults = await Promise.allSettled(stops);
      for (const result of stopResults) {
        if (result.status === 'rejected') {
          logger.error('Scheduler cleanup failed', { error: String(result.reason) });
        }
      }
      await monitor.stop().catch(err => {
        logger.error('Monitor cleanup failed', { error: (err as Error).message });
      });
      await publisher?.close().catch(err => {
        logger.error('Publisher cleanup failed', { error: (err as Error).message });
      });
      if (cluster) {
        await cluster.disconnect().catch(err => {
          logger.error('Cluster cleanup failed', { error: (err as Error).message });
        });
      }
      logger.info('Shutdown complete');
      process.exit(exitCode);
    };

    process.on('SIGINT', () => { void shutdown('SIGINT'); });
    process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
    process.on('uncaughtException', (err) => {
      logger.error('Uncaught exception', { error: err.stack });
      // Never leave a half-alive process with its monitor closed and cron still active.
      void shutdown('uncaughtException', 1);
    });
    process.on('unhandledRejection', (reason) => {
      logger.error('Unhandled rejection', { reason });
      void shutdown('unhandledRejection', 1);
    });

    logger.info('Data publisher ready and running');

    // If DRY_RUN, run a test sync immediately when scheduled collection is enabled.
    if (config.publisher.dryRun && scheduler) {
      logger.info('Running test sync in dry-run mode...');
      await scheduler.runFullSync();
    }

  } catch (error) {
    logger.error('Failed to start data publisher', { error: (error as Error).stack });
    if (cluster) {
      await cluster.disconnect().catch(() => {});
    }
    process.exit(1);
  }
}

main();
