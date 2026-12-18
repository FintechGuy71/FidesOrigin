/**
 * Batch Sync Script — entrypoint for K8s CronJob
 * Performs a one-shot full data sync and exits.
 */
import { DataCollector } from '../src/collector';
import { DataProcessor } from '../src/processor';
import { BlockchainPublisher } from '../src/publisher';
import { config } from '../src/config';
import { scheduledProfiles, usesDailyRegistry } from '../src/daily-registry';
import logger from '../src/logger';

async function main(): Promise<void> {
  logger.info('═══════════════════════════════════════════');
  logger.info('  FidesOrigin Batch Sync (one-shot)');
  logger.info('═══════════════════════════════════════════');

  const startTime = Date.now();

  try {
    const collector = new DataCollector(config.dataSources);
    const processor = new DataProcessor();
    const publisher = new BlockchainPublisher(config.publisher);

    // initialize() also starts a queue consumer. On the daily registry first
    // determine whether this one-shot job has any independent work.
    const deferInitialization = usesDailyRegistry(config.publisher);
    if (!deferInitialization) await publisher.initialize();

    // Collect data from all enabled sources
    logger.info('Collecting data from sources...');
    const rawData = await collector.collectAll();
    // [AUDIT FIX 2026-12-08 P1] 采集失败不能被静默吞掉：部分数据会被当成完整数据发布。
    const collectionErrors = Object.entries(collector.getCollectionErrors());
    if (collectionErrors.length > 0) {
      const detail = collectionErrors.map(([id, message]) => `${id}: ${message}`).join('; ');
      throw new Error(
        `Collection failed for ${collectionErrors.length} source(s): ${detail}`
      );
    }
    logger.info(`Collected ${rawData.length} raw records`);

    // Process and deduplicate
    logger.info('Processing risk profiles...');
    const profiles = scheduledProfiles(config.publisher, await processor.process(rawData));
    logger.info(`Processed ${profiles.length} unique profiles`);
    if (deferInitialization) await publisher.initialize();

    // Get on-chain state for delta
    logger.info('Fetching on-chain state...');
    const addresses = profiles.map(p => p.address);
    const onChainData = await publisher.getOnChainData(addresses);
    logger.info(`Found ${onChainData.size} existing on-chain profiles`);

    // Filter to only changed profiles
    const changedProfiles = profiles.filter(p => {
      const onChain = onChainData.get(p.address);
      if (!onChain) return true;
      return (
        onChain.score !== p.riskScore ||
        onChain.tier !== p.tier ||
        onChain.sanctioned !== p.isSanctioned
      );
    });

    logger.info(`${changedProfiles.length} profiles need updating`);

    if (changedProfiles.length === 0) {
      logger.info('No updates required — everything is up to date');
      process.exit(0);
    }

    // Publish updates
    logger.info('Publishing updates to blockchain...');
    const results = await publisher.publish(changedProfiles);

    const successCount = results.filter(r => r.status === 'success').length;
    const failedCount = results.filter(r => r.status === 'failed').length;
    const otherCount = results.length - successCount - failedCount;
    const duration = (Date.now() - startTime) / 1000;

    logger.info('Batch sync complete', {
      total: results.length,
      success: successCount,
      failed: failedCount,
      other: otherCount,
      durationSec: duration,
    });

    // [Audit 2026-12-08 P3] The exit code was derived from failedCount only,
    // so a run where every publish ended in another status (e.g. 'skipped' or
    // 'pending') reported success to the K8s CronJob. Only a fully successful
    // run exits 0.
    if (otherCount > 0) {
      logger.warn('Some publishes ended in a non-success status', { other: otherCount });
    }

    if (failedCount > 0 || otherCount > 0 || results.length === 0) {
      process.exit(1);
    }

    process.exit(0);
  } catch (error) {
    logger.error('Batch sync failed', { error: (error as Error).stack });
    process.exit(1);
  }
}

main();
