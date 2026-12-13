/**
 * Dead Letter Queue 服务
 *
 * 负责：
 * 1. 记录失败的同步任务到 Prisma SyncFailure 表
 * 2. 指数退避重试策略（最多 3 次）
 * 3. 超过重试次数 → 标记 permanent_failure + 告警
 * 4. 提供 reprocessFailures() 手动重试接口
 */

'use strict';

const { createPrismaClient } = require('../utils/prismaClient');
const { defaultLogger: secureLog } = require('../utils/logger');
const { sendAlert } = require('../alertManager');

// ==================== 重试配置 ====================
const MAX_RETRIES = 3;
const RETRY_BACKOFF_MINUTES = [1, 5, 15]; // 指数退避：第1次1min，第2次5min，第3次15min
const INCREMENTAL_FALLBACK_THRESHOLD = 5000; // 增量数据量超过此阈值 fallback 到 full sync

// ==================== DLQ Service ====================
class DLQService {
  constructor(prismaInstance) {
    // 允许注入已有的 PrismaClient（如 databaseService 中的实例）
    this.prisma = prismaInstance || createPrismaClient();
    this.isExternalPrisma = !!prismaInstance;
  }

  /**
   * 记录同步失败
   *
   * [Audit-Fix #28] Note on upsert behavior: The where clause for Prisma upsert requires a unique constraint.
   * Since `source + recordId` may not have a unique constraint in the Prisma schema, this method
   * falls back to findFirst + create/update (the _recordFailureFallback method).
   * Consider adding a @@unique([source, recordId]) constraint to the SyncFailure model for native upserts.
   *
   * @param {string} source - 数据源名称 (ofac, un, hmt, eu, chainalysis...)
   * @param {string} recordId - 失败记录的标识符
   * @param {string|Error} error - 错误信息
   * @param {object} options - 可选参数
   * @param {number} options.retryCount - 初始重试次数（默认 0）
   * @param {Date} options.nextRetryAt - 下次重试时间
   * @returns {Promise<object>} 创建的失败记录
   */
  async recordFailure(source, recordId, error, options = {}) {
    if (!source || typeof source !== 'string') {
      throw new Error('DLQ recordFailure: source is required');
    }
    if (!recordId && recordId !== 0) {
      throw new Error('DLQ recordFailure: recordId is required');
    }

    const errorMessage = error instanceof Error ? error.message : String(error || 'Unknown error');
    const errorStack = error instanceof Error ? error.stack : null;

    const retryCount = options.retryCount || 0;
    const nextRetryAt = options.nextRetryAt || this._computeNextRetryAt(retryCount);

    // [FIX 2026-12-09 P3-1] errorStack 此前取而不用：DLQ 表只有 error 列，排障拿不到堆栈。
    // 只写进受访问控制的日志，不落业务表（避免把内部路径/参数写进 sync_failures）。
    if (errorStack) {
      secureLog.error(`[DLQ] 失败堆栈: source=${source}, recordId=${recordId}\n${String(errorStack).slice(0, 4000)}`);
    }

    // [FIX 2026-12-09 P2-6] 旧实现先跑 `upsert({ where: {} })`：Prisma 要求 where 至少含一个唯一键
    // （SyncFailure 只有 id 可用，且 schema 没有 @@unique([source, recordId])），因此【每一次】死信写入
    // 都先制造并吞掉一个校验异常，再打一条误导性的「upsert 失败」警告才落到 fallback。
    // 现在直接走 findFirst + create/update（语义等价，去掉异常路径与噪音）。
    // 若将来 schema 补上 @@unique([source, recordId])，可改回原生 upsert。
    const failure = await this._recordFailureFallback(source, recordId, errorMessage, retryCount, nextRetryAt);
    secureLog.warn(`[DLQ] 记录失败: source=${source}, recordId=${recordId}, retry=${retryCount}, status=${failure && failure.status}`);
    return failure;
  }

  /**
   * Fallback: findFirst + create/update（处理复合唯一键场景）
   */
  async _recordFailureFallback(source, recordId, errorMessage, retryCount, nextRetryAt) {
    const existing = await this.prisma.syncFailure.findFirst({
      where: { source, recordId: String(recordId) },
      orderBy: { createdAt: 'desc' },
    });

    if (existing) {
      return this.prisma.syncFailure.update({
        where: { id: existing.id },
        data: {
          error: errorMessage.slice(0, 2000),
          retryCount,
          status: retryCount >= MAX_RETRIES ? 'permanent_failure' : 'pending',
          nextRetryAt,
          updatedAt: new Date(),
        },
      });
    }

    return this.prisma.syncFailure.create({
      data: {
        source,
        recordId: String(recordId),
        error: errorMessage.slice(0, 2000),
        retryCount,
        status: retryCount >= MAX_RETRIES ? 'permanent_failure' : 'pending',
        nextRetryAt,
      },
    });
  }

  /**
   * 夹取查询上限 —— 非整数 / 非正数一律回落到默认值。
   * [FIX 2026-12-09 P2-8] 供 getPermanentFailures / getPendingFailures 使用。
   */
  _clampLimit(value, def, max) {
    const n = Number.parseInt(value, 10);
    if (!Number.isFinite(n) || n <= 0) return def;
    return Math.min(n, max);
  }

  /**
   * 计算下次重试时间
   */
  _computeNextRetryAt(retryCount) {
    const delayMinutes = RETRY_BACKOFF_MINUTES[Math.min(retryCount, RETRY_BACKOFF_MINUTES.length - 1)] || 15;
    return new Date(Date.now() + delayMinutes * 60 * 1000);
  }

  /**
   * 处理待重试的失败记录
   * 由调度器在同步周期开始前调用
   *
   * @param {Function} retryHandler - 重试处理函数，接收 failure 对象，返回 Promise<boolean>（true=成功）
   * @returns {Promise<object>} 重试统计
   */
  async processRetries(retryHandler) {
    if (typeof retryHandler !== 'function') {
      secureLog.info('[DLQ] 未提供 retryHandler，跳过重试处理');
      return { processed: 0, resolved: 0, failed: 0 };
    }

    const now = new Date();

    // 查询所有待重试的记录（pending 且 nextRetryAt <= now，或 retrying 状态）
    const pendingFailures = await this.prisma.syncFailure.findMany({
      where: {
        OR: [
          { status: 'pending', nextRetryAt: { lte: now } },
          { status: 'retrying' },
        ],
        retryCount: { lt: MAX_RETRIES },
      },
      orderBy: { nextRetryAt: 'asc' },
      take: 100, // 每次最多处理 100 条
    });

    secureLog.info(`[DLQ] 开始处理重试: ${pendingFailures.length} 条记录`);

    let resolved = 0;
    let failed = 0;

    for (const failure of pendingFailures) {
      try {
        // 标记为 retrying
        await this.prisma.syncFailure.update({
          where: { id: failure.id },
          data: { status: 'retrying', updatedAt: new Date() },
        });

        // 调用业务重试处理器
        const success = await retryHandler(failure);

        if (success) {
          await this.prisma.syncFailure.update({
            where: { id: failure.id },
            data: { status: 'resolved', updatedAt: new Date() },
          });
          resolved++;
          secureLog.info(`[DLQ] 重试成功: ${failure.source}/${failure.recordId}`);
        } else {
          // 重试失败，递增计数
          const newRetryCount = failure.retryCount + 1;
          const newStatus = newRetryCount >= MAX_RETRIES ? 'permanent_failure' : 'pending';
          const newNextRetryAt = newStatus === 'pending' ? this._computeNextRetryAt(newRetryCount) : null;

          await this.prisma.syncFailure.update({
            where: { id: failure.id },
            data: {
              retryCount: newRetryCount,
              status: newStatus,
              nextRetryAt: newNextRetryAt,
              updatedAt: new Date(),
            },
          });
          failed++;
          secureLog.warn(`[DLQ] 重试失败: ${failure.source}/${failure.recordId}, retry=${newRetryCount}, status=${newStatus}`);
        }
      } catch (error) {
        // 重试处理器本身抛异常
        const newRetryCount = failure.retryCount + 1;
        const newStatus = newRetryCount >= MAX_RETRIES ? 'permanent_failure' : 'pending';

        // [FIX 2026-12-09 P2-7] 异常分支里的 update 此前没有自己的保护：DB 抖动时它抛出的异常
        // 会逃出 processRetries → syncAllSources 的 await 无 try/catch → 本轮四个数据源一个都不同步。
        // 现在失败只记日志，不中断其余记录的重试。
        try {
          await this.prisma.syncFailure.update({
            where: { id: failure.id },
            data: {
              retryCount: newRetryCount,
              status: newStatus,
              nextRetryAt: newStatus === 'pending' ? this._computeNextRetryAt(newRetryCount) : null,
              error: `Retry handler error: ${error.message}`.slice(0, 2000),
              updatedAt: new Date(),
            },
          });
        } catch (updateError) {
          secureLog.error(`[DLQ] 重试状态更新失败（记录将停留在 retrying，等下一轮重新捞出）: ${failure.source}/${failure.recordId}: ${updateError.message}`);
        }
        failed++;
        secureLog.error(`[DLQ] 重试异常: ${failure.source}/${failure.recordId}: ${error.message}`);
      }
    }

    secureLog.info(`[DLQ] 重试处理完成: ${pendingFailures.length} 处理, ${resolved} 成功, ${failed} 失败`);
    return { processed: pendingFailures.length, resolved, failed };
  }

  /**
   * 获取永久失败的记录（用于告警）
   */
  /**
   * @param {string|null} source 可选数据源过滤
   * @param {{limit?: number}} options limit 默认 500，上限 5000
   * [FIX 2026-12-09 P2-8] 旧实现没有 take，一次把整张表读进内存
   * （与同文件 processRetries / reprocessFailures 的 take: 100 不一致）。
   */
  async getPermanentFailures(source = null, options = {}) {
    const where = { status: 'permanent_failure' };
    if (source) where.source = source;

    const limit = this._clampLimit((options || {}).limit, 500, 5000);

    return this.prisma.syncFailure.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: limit,
    });
  }

  /**
   * 获取所有未解决的失败记录
   */
  /**
   * @param {string|null} source 可选数据源过滤
   * @param {{limit?: number}} options limit 默认 500，上限 5000
   * [FIX 2026-12-09 P2-8] 同 getPermanentFailures：补上 take。
   */
  async getPendingFailures(source = null, options = {}) {
    const where = {
      status: { in: ['pending', 'retrying'] },
    };
    if (source) where.source = source;

    const limit = this._clampLimit((options || {}).limit, 500, 5000);

    return this.prisma.syncFailure.findMany({
      where,
      orderBy: { nextRetryAt: 'asc' },
      take: limit,
    });
  }

  /**
   * 手动重试永久失败的记录
   * 提供 reprocessFailures() 接口供运维手动触发
   *
   * @param {string} source - 可选，指定数据源过滤
   * @param {Function} retryHandler - 重试处理函数
   * @returns {Promise<object>} 重试统计
   */
  async reprocessFailures(source = null, retryHandler) {
    if (typeof retryHandler !== 'function') {
      throw new Error('DLQ reprocessFailures: retryHandler is required');
    }

    const where = { status: 'permanent_failure' };
    if (source) where.source = source;

    const permanentFailures = await this.prisma.syncFailure.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });

    secureLog.info(`[DLQ] 手动重试永久失败记录: ${permanentFailures.length} 条`);

    let resolved = 0;
    let failed = 0;

    for (const failure of permanentFailures) {
      try {
        // 重置状态为 retrying，重置 retryCount 为 0 允许重新计数
        await this.prisma.syncFailure.update({
          where: { id: failure.id },
          data: { status: 'retrying', retryCount: 0, updatedAt: new Date() },
        });

        const success = await retryHandler(failure);

        if (success) {
          await this.prisma.syncFailure.update({
            where: { id: failure.id },
            data: { status: 'resolved', updatedAt: new Date() },
          });
          resolved++;
        } else {
          // 手动重试也失败，回到 pending 状态，重试计数归 1
          await this.prisma.syncFailure.update({
            where: { id: failure.id },
            data: {
              status: 'pending',
              retryCount: 1,
              nextRetryAt: this._computeNextRetryAt(1),
              updatedAt: new Date(),
            },
          });
          failed++;
        }
      } catch (error) {
        // [FIX 2026-12-09 P2-7] 同 processRetries：异常分支的 update 自身必须有保护，
        // 否则一次 DB 抖动会中断整批手动重试。
        try {
          await this.prisma.syncFailure.update({
            where: { id: failure.id },
            data: {
              status: 'pending',
              retryCount: 1,
              nextRetryAt: this._computeNextRetryAt(1),
              error: `Manual retry error: ${error.message}`.slice(0, 2000),
              updatedAt: new Date(),
            },
          });
        } catch (updateError) {
          secureLog.error(`[DLQ] 手动重试状态更新失败: ${failure.source}/${failure.recordId}: ${updateError.message}`);
        }
        failed++;
        secureLog.error(`[DLQ] 手动重试异常: ${failure.source}/${failure.recordId}: ${error.message}`);
      }
    }

    secureLog.info(`[DLQ] 手动重试完成: ${permanentFailures.length} 处理, ${resolved} 成功, ${failed} 失败`);
    return { processed: permanentFailures.length, resolved, failed };
  }

  /**
   * 告警：永久失败的记录通知
   * 在同步周期结束后调用
   */
  async alertPermanentFailures(source = null) {
    // [FIX 2026-12-09 P2-8] 旧实现把整张 permanent_failure 表读进内存，只为算一个总数与按 source 分组。
    // 现在用 count + groupBy 在数据库侧聚合：内存占用与表大小无关，总数也仍然准确
    // （若只给 getPermanentFailures 加 take，告警里的总数会被截断成上限值）。
    const where = { status: 'permanent_failure' };
    if (source) where.source = source;

    const total = await this.prisma.syncFailure.count({ where });

    if (total === 0) {
      secureLog.info('[DLQ] 无永久失败记录');
      return { alerted: false, count: 0, bySource: {} };
    }

    // 按 source 分组统计（数据库侧）
    const grouped = await this.prisma.syncFailure.groupBy({
      by: ['source'],
      where,
      _count: { id: true },
    });
    const bySource = {};
    for (const g of grouped) {
      bySource[g.source] = g._count.id;
    }

    const summary = Object.entries(bySource)
      .map(([s, c]) => `${s}: ${c}`)
      .join(', ');

    const message = `[DLQ ALERT] 同步死信队列存在 ${total} 条永久失败记录 (${summary})。需要人工介入处理。`;

    secureLog.error(`[DLQ] ${message}`);

    try {
      await sendAlert(message);
    } catch (alertError) {
      // [FIX 2026-12-09 P3-14] 旧实现吞掉发送失败却仍返回 alerted: true，
      // 调用方（src/scheduler.js:505 / services/scheduler.js:286）据此误判「已告警」。
      secureLog.error(`[DLQ] 告警发送失败: ${alertError.message}`);
      return { alerted: false, count: total, bySource, error: alertError.message };
    }

    return { alerted: true, count: total, bySource };
  }

  /**
   * 清理已解决的旧记录（可选，定期任务）
   */
  async cleanupResolved(olderThanDays = 30) {
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);

    const result = await this.prisma.syncFailure.deleteMany({
      where: {
        status: 'resolved',
        updatedAt: { lt: cutoff },
      },
    });

    secureLog.info(`[DLQ] 清理已解决记录: ${result.count} 条 (>${olderThanDays}天)`);
    return result.count;
  }

  /**
   * 关闭连接
   */
  async disconnect() {
    if (!this.isExternalPrisma) {
      await this.prisma.$disconnect();
    }
  }
}

module.exports = {
  DLQService,
  MAX_RETRIES,
  RETRY_BACKOFF_MINUTES,
  INCREMENTAL_FALLBACK_THRESHOLD,
};
