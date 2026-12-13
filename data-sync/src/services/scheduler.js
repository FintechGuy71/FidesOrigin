/**
 * 增量同步调度器（服务层）
 *
 * 负责：
 * 1. 管理各数据源的增量同步游标 (lastSyncCursor)
 * 2. 根据 SYNC_MODE 环境变量控制同步策略
 * 3. 增量数据量超过阈值时自动 fallback 到 full sync
 * 4. 与 DLQ 集成，记录单条记录同步失败
 *
 * 注：此文件为服务层调度器，主 Cron 调度逻辑在 src/scheduler.js
 */

'use strict';

const { createPrismaClient } = require('../utils/prismaClient');
const { defaultLogger: secureLog } = require('../utils/logger');
const { DLQService, INCREMENTAL_FALLBACK_THRESHOLD } = require('./dlq');
const { SanctionsDataManager } = require('../../sanctions-sync');

// ==================== 同步模式 ====================
const SYNC_MODE = process.env.SYNC_MODE || 'auto'; // incremental | full | auto

// ==================== 数据源定义 ====================
const DATA_SOURCE_KEYS = {
  OFAC: 'ofac',
  UN: 'un',
  HMT: 'hmt',
  EU: 'eu',
};

// ==================== 增量同步调度器 ====================
class IncrementalSyncScheduler {
  constructor(prismaInstance) {
    this.prisma = prismaInstance || createPrismaClient();
    this.isExternalPrisma = !!prismaInstance;
    this.dlq = new DLQService(this.prisma);
    this.sanctionsManager = new SanctionsDataManager();
  }

  async init() {
    await this.sanctionsManager.ensureCacheDir();
    secureLog.info('[IncrementalScheduler] 初始化完成');
  }

  /**
   * 获取数据源的同步配置（含游标）
   */
  async getSourceConfig(sourceKey) {
    const name = this._mapSourceKeyToName(sourceKey);

    // [FIX 2026-12-09 P3-3] 旧实现是 findUnique + create 的 check-then-act：
    // 两个进程首次同步同一数据源时，后者的 create 撞 name 的 @unique 抛 P2002，
    // 异常冒泡出 resolveSyncMode → 被 syncSource 的 catch 吞掉并错误地回退到「缓存数据」。
    // 改用 upsert（where: { name } 是 schema 里真实的 @unique 键），消除竞态。
    const config = await this.prisma.dataSourceConfig.upsert({
      where: { name },
      update: {},
      create: {
        name,
        enabled: true,
        lastSyncMode: 'full',
      },
    });

    return config;
  }

  /**
   * 更新数据源的同步游标和模式
   */
  async updateSourceCursor(sourceKey, cursor, mode) {
    const name = this._mapSourceKeyToName(sourceKey);

    await this.prisma.dataSourceConfig.update({
      where: { name },
      data: {
        lastSyncCursor: cursor,
        lastSyncMode: mode,
        lastSync: new Date(),
      },
    });

    secureLog.info(`[IncrementalScheduler] 更新游标: ${name}, cursor=${cursor}, mode=${mode}`);
  }

  /**
   * 判断当前应使用哪种同步模式
   *
   * @param {string} sourceKey - 数据源标识
   * @param {number} incrementalCount - 增量数据预估量
   * @returns {Promise<string>} 'incremental' | 'full'
   */
  async resolveSyncMode(sourceKey, incrementalCount = 0) {
    const envMode = SYNC_MODE;

    // 环境变量强制模式
    if (envMode === 'full') return 'full';
    if (envMode === 'incremental') return 'incremental';

    // auto 模式：根据数据量智能判断
    if (envMode === 'auto') {
      // 如果预估增量数据量超过阈值，fallback 到 full sync
      if (incrementalCount > INCREMENTAL_FALLBACK_THRESHOLD) {
        secureLog.warn(
          `[IncrementalScheduler] ${sourceKey} 增量数据量 ${incrementalCount} > 阈值 ${INCREMENTAL_FALLBACK_THRESHOLD}，` +
          `fallback 到 full sync`
        );
        return 'full';
      }

      // 如果没有游标（首次同步），也走 full sync
      const config = await this.getSourceConfig(sourceKey);
      if (!config.lastSyncCursor) {
        secureLog.info(`[IncrementalScheduler] ${sourceKey} 无历史游标，使用 full sync`);
        return 'full';
      }

      return 'incremental';
    }

    // 默认 fallback
    return 'full';
  }

  /**
   * 执行单个数据源的增量同步
   *
   * @param {string} sourceKey - 数据源标识 (ofac, un, hmt, eu)
   * @param {object} options - 同步选项
   * @param {Function} options.processRecord - 单条记录处理函数，接收 entry，返回 Promise<void>
   * @returns {Promise<object>} 同步结果
   */
  async syncSource(sourceKey, options = {}) {
    const startTime = Date.now();
    const config = await this.getSourceConfig(sourceKey);

    secureLog.info(`[IncrementalScheduler] 开始同步: ${sourceKey}, 上次游标=${config.lastSyncCursor || '无'}`);

    let mode;
    let entries = [];
    let cursor;
    let fetchError = null;

    try {
      // Step 1: 获取增量数据
      const fetchResult = await this._fetchIncrementalData(sourceKey, config);
      entries = fetchResult.entries || [];
      cursor = fetchResult.cursor;
      fetchError = fetchResult.error;

      // [FIX 2026-12-09 P2-1] 适配器返回体并不总有 cursor 字段：
      //   - OFAC 的两个 304 分支只带 lastModified（sanctions-sync.js:728 / :747）；
      //   - 不支持 fetchIncremental 的源（UN/HMT/EU）走 _fetchFullData，用 fetchedAt 作游标。
      // 旧实现 `cursor = fetchResult.cursor` 在 304 时为 undefined → Step 4 的 `if (cursor)` 恒假
      // → lastSyncCursor / lastSync 永不推进，运维无法判断「最近一次同步」是什么时候。
      // 现在按 显式 cursor → lastModified → fetchedAt → 原游标 依次回退。
      if (!cursor) {
        cursor = fetchResult.lastModified || fetchResult.fetchedAt || config.lastSyncCursor || null;
      }
      if (fetchResult.notModified) {
        secureLog.info(`[IncrementalScheduler] ${sourceKey} 上游返回 304（数据无变更），沿用原游标`);
      }

      // Step 2: 解析同步模式
      mode = await this.resolveSyncMode(sourceKey, entries.length);

      // 如果解析为 full 但实际获取的是增量数据，清空 entries 重新全量拉取
      if (mode === 'full' && config.lastSyncCursor) {
        secureLog.info(`[IncrementalScheduler] ${sourceKey} 切换到 full sync，重新拉取全量数据`);
        const fullResult = await this._fetchFullData(sourceKey);
        entries = fullResult.entries || [];
        cursor = fullResult.cursor || cursor;
      }

      // [FIX 2026-12-09 P2-2] fetchError 此前取出后从未被读取：
      // 适配器「部分拉取失败」会被当成 0 条记录的正常成功，SyncHistory 写成 SUCCESS。
      if (fetchError) {
        secureLog.warn(`[IncrementalScheduler] ${sourceKey} 适配器报告部分失败: ${fetchError}`);
      }

      secureLog.info(`[IncrementalScheduler] ${sourceKey} 拉取到 ${entries.length} 条记录, mode=${mode}`);

    } catch (error) {
      secureLog.error(`[IncrementalScheduler] ${sourceKey} 数据拉取失败: ${error.message}`);
      // 失败时尝试使用缓存数据
      const cached = await this.sanctionsManager.readCache(sourceKey);
      if (cached && cached.entries) {
        entries = cached.entries;
        cursor = cached.fetchedAt;
        mode = 'full'; // 缓存视为全量
        secureLog.info(`[IncrementalScheduler] ${sourceKey} 使用缓存数据: ${entries.length} 条`);
      } else {
        throw error;
      }
    }

    // Step 3: 逐条处理记录（带 DLQ 失败记录）
    const processRecord = options.processRecord;
    let processed = 0;
    let failed = 0;
    const failedRecordIds = [];

    if (typeof processRecord === 'function') {
      for (const entry of entries) {
        try {
          await processRecord(entry, sourceKey);
          processed++;
        } catch (error) {
          failed++;
          // [FIX 2026-12-09 P3-2] 旧兜底 ID `unknown-${failed}` 每轮从 1 重新计数：
          // 不同轮次的第 N 个失败条目拿到同一个 recordId，而 DLQ 的查找键是 (source, recordId)
          // → 后一轮覆盖前一轮的死信记录（error / retryCount 被重置），历史丢失、计数失真。
          // 加上本轮起始时间戳保证跨轮唯一。
          const recordId = entry.uid || entry.sourceId || `unknown-${startTime}-${failed}`;
          failedRecordIds.push(recordId);

          // 记录到 DLQ
          // [FIX 2026-12-09 P2-5] recordFailure 内部是 Prisma 写操作：DB 不可用时它抛出，
          // 而这个 await 位于 catch 块内（外层 try 已结束）→ 异常冒泡出 syncSource，
          // 该数据源剩余条目全部不再处理，且这批失败记录在 DLQ 里一条都没有。
          // 现在降级为只记日志，保证循环继续处理剩余条目。
          try {
            await this.dlq.recordFailure(sourceKey, recordId, error);
          } catch (dlqError) {
            secureLog.error(
              `[IncrementalScheduler] ${sourceKey} 死信写入失败（该条失败记录未进 DLQ）: ${recordId}, ${dlqError.message}`
            );
          }
          secureLog.warn(`[IncrementalScheduler] ${sourceKey} 记录处理失败: ${recordId}, ${error.message}`);
        }
      }
    } else {
      // 如果没有提供处理函数，只返回数据不处理
      processed = entries.length;
      secureLog.info(`[IncrementalScheduler] ${sourceKey} 未提供 processRecord，仅返回数据`);
    }

    // Step 4: 更新游标
    // [FIX 2026-12-09 P2-3] 旧实现无条件推进游标（注释明说「即使部分失败也更新游标」），
    // 而 DLQ 行只存 source/recordId/error、不存业务载荷 → 失败条目既不会被下一轮重拉覆盖，
    // 也无法由 retryHandler 重放（拿不到原始 payload），永久丢失。
    // 现在：有失败就不推进游标，让下一轮拉取重新覆盖这些条目（processRecord 是幂等 upsert）。
    // 304（数据无变更）不属于失败，仍会推进 lastSync。
    if (cursor && failed === 0) {
      await this.updateSourceCursor(sourceKey, cursor, mode);
    } else if (cursor) {
      secureLog.warn(
        `[IncrementalScheduler] ${sourceKey} 本轮有 ${failed} 条失败，游标不推进（下一轮重新拉取覆盖失败条目）`
      );
    }

    const duration = Date.now() - startTime;

    // Step 5: 写入 SyncHistory 日志
    try {
      await this.prisma.syncHistory.create({
        data: {
          source: sourceKey,
          addressesCount: entries.length,
          newCount: processed,
          updatedCount: 0, // 由上层计算
          // [FIX 2026-12-09 P2-2] 适配器报告的部分失败必须降级状态，不能记成 SUCCESS。
          status: (failed === 0 && !fetchError) ? 'SUCCESS' : (failed < entries.length ? 'PARTIAL' : 'ERROR'),
          details: JSON.stringify({
            mode,
            processed,
            failed,
            fetchError: fetchError || null,
            failedRecordIds: failedRecordIds.slice(0, 50), // 限制长度
            duration,
          }),
        },
      });
    } catch (logError) {
      secureLog.error(`[IncrementalScheduler] SyncHistory 写入失败: ${logError.message}`);
    }

    secureLog.info(
      `[IncrementalScheduler] ${sourceKey} 同步完成: mode=${mode}, ` +
      `total=${entries.length}, processed=${processed}, failed=${failed}, ${duration}ms`
    );

    return {
      source: sourceKey,
      mode,
      total: entries.length,
      processed,
      failed,
      failedRecordIds,
      cursor,
      duration,
    };
  }

  /**
   * 执行所有数据源的同步
   */
  async syncAllSources(options = {}) {
    secureLog.info('[IncrementalScheduler] ====== 开始全量数据源同步 ======');

    const sources = Object.values(DATA_SOURCE_KEYS);
    const results = [];

    // 先处理 DLQ 重试
    // [FIX 2026-12-09 P2-7] 旧实现无 try/catch：processRetries 抛出（DB 抖动）会让整个
    // syncAllSources 抛错，本轮四个数据源一个都不会同步。现在重试失败只记日志。
    if (options.retryHandler) {
      try {
        await this.dlq.processRetries(options.retryHandler);
      } catch (retryError) {
        secureLog.error(`[IncrementalScheduler] DLQ 重试阶段失败（不影响本轮主同步）: ${retryError.message}`);
      }
    }

    // 串行同步各数据源（避免并发请求过多）
    for (const sourceKey of sources) {
      try {
        const result = await this.syncSource(sourceKey, options);
        results.push(result);
      } catch (error) {
        secureLog.error(`[IncrementalScheduler] ${sourceKey} 同步异常: ${error.message}`);
        results.push({
          source: sourceKey,
          mode: 'error',
          total: 0,
          processed: 0,
          // [FIX 2026-12-09 P2-4] 旧实现把整体失败的数据源计为 failed: 0，
          // 四个源全挂时汇总日志仍打印「failed=0」，只读 totalFailed 的监控会把本次同步判成功。
          failed: 1,
          error: error.message,
        });
      }
    }

    // 同步结束后检查永久失败并告警
    // [FIX 2026-12-09 P2-7] 告警查询失败不得让整轮同步结果丢失。
    try {
      await this.dlq.alertPermanentFailures();
    } catch (alertError) {
      secureLog.error(`[IncrementalScheduler] 永久失败告警检查失败: ${alertError.message}`);
    }

    const totalProcessed = results.reduce((sum, r) => sum + (r.processed || 0), 0);
    const totalFailed = results.reduce((sum, r) => sum + (r.failed || 0), 0);
    const errorSources = results.filter((r) => r.mode === 'error').map((r) => r.source);

    secureLog.info(
      `[IncrementalScheduler] ====== 全量同步完成: ` +
      `processed=${totalProcessed}, failed=${totalFailed}` +
      (errorSources.length > 0 ? `, 异常源=${errorSources.join(',')}` : '') +
      ` ======`
    );

    return {
      results,
      totalProcessed,
      totalFailed,
      // [FIX 2026-12-09 P2-4] 调用方不应再靠 totalFailed === 0 判断成功。
      ok: totalFailed === 0 && errorSources.length === 0,
      errorSources,
    };
  }

  /**
   * 获取各数据源的同步状态摘要
   */
  async getSyncStatus() {
    const configs = await this.prisma.dataSourceConfig.findMany({
      orderBy: { name: 'asc' },
    });

    const pendingFailures = await this.prisma.syncFailure.groupBy({
      by: ['source'],
      where: { status: { in: ['pending', 'retrying'] } },
      _count: { id: true },
    });

    const permanentFailures = await this.prisma.syncFailure.groupBy({
      by: ['source'],
      where: { status: 'permanent_failure' },
      _count: { id: true },
    });

    const pendingMap = {};
    for (const p of pendingFailures) pendingMap[p.source] = p._count.id;

    const permanentMap = {};
    for (const p of permanentFailures) permanentMap[p.source] = p._count.id;

    return configs.map((c) => ({
      name: c.name,
      enabled: c.enabled,
      lastSync: c.lastSync,
      lastSyncCursor: c.lastSyncCursor,
      lastSyncMode: c.lastSyncMode,
      pendingFailures: pendingMap[c.name] || 0,
      permanentFailures: permanentMap[c.name] || 0,
    }));
  }

  // ==================== 私有方法 ====================

  /**
   * 拉取增量数据（基于游标）
   */
  async _fetchIncrementalData(sourceKey, config) {
    const adapter = this._getAdapter(sourceKey);
    if (!adapter) {
      throw new Error(`Unknown source: ${sourceKey}`);
    }

    // 如果适配器支持增量拉取，传入游标
    if (typeof adapter.fetchIncremental === 'function') {
      return adapter.fetchIncremental(config.lastSyncCursor);
    }

    // 否则 fallback 到全量拉取
    secureLog.warn(`[IncrementalScheduler] ${sourceKey} 不支持增量拉取，fallback 到全量`);
    return this._fetchFullData(sourceKey);
  }

  /**
   * 拉取全量数据
   */
  async _fetchFullData(sourceKey) {
    const adapter = this._getAdapter(sourceKey);
    if (!adapter) {
      throw new Error(`Unknown source: ${sourceKey}`);
    }

    const result = await adapter.fetch();

    return {
      entries: result.entries || [],
      cursor: result.fetchedAt || new Date().toISOString(),
    };
  }

  _getAdapter(sourceKey) {
    const adapters = this.sanctionsManager.adapters;
    return adapters[sourceKey] || null;
  }

  _mapSourceKeyToName(sourceKey) {
    const map = {
      ofac: 'ofac',
      un: 'un',
      hmt: 'hmt',
      eu: 'eu',
    };
    return map[sourceKey] || sourceKey;
  }

  /**
   * 关闭连接
   */
  async disconnect() {
    await this.dlq.disconnect();
    if (!this.isExternalPrisma) {
      await this.prisma.$disconnect();
    }
  }
}

module.exports = {
  IncrementalSyncScheduler,
  SYNC_MODE,
  DATA_SOURCE_KEYS,
};
