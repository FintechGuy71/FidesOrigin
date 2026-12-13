/**
 * FidesOrigin 自动化风险数据同步系统 — 入口文件
 *
 * 功能：
 * 1. 定时从多个数据源抓取风险地址
 * 2. 聚合、清洗、去重
 * 3. 生成 Merkle 树并同步到链上
 * 4. 进程守护与自动重连（高可用）
 *
 * 模块结构：
 *   index.js       — 入口（本文件）
 *   scheduler.js   — Cron 调度 + 主同步流程
 *   merkleBuilder.js — Merkle Tree 构建
 *   chainSyncer.js — 链上同步 + KMS 签名
 *   alertManager.js — 告警通知
 */

'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
require('dotenv').config();

const { createPrismaClient } = require('./utils/prismaClient');
const { defaultLogger: secureLog } = require('./utils/logger');
const { setupGlobalErrorHandlers } = require('./utils/errors');
const { HealthCheckServer } = require('./utils/healthCheck');
// [P2 修复] 接线 utils/gracefulShutdown.js：此前全仓无引用 → 停机顺序加固是死代码
const { GracefulShutdown } = require('./utils/gracefulShutdown');

// 模块导入
const { sendAlert } = require('./alertManager');
const { initBlockchain, getProvider } = require('./chainSyncer');
const { scheduleSyncJobs, cleanupTimersAndListeners, setShuttingDown } = require('./scheduler');

// ==================== Prisma 客户端 ====================
let prisma;
function getPrisma() {
  // Importing the logger or error hooks should not open a database.
  return prisma ??= createPrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });
}

// ==================== 审计日志（轻量级，供模块共享）====================
class AuditLogger {
  constructor(database) {
    this.database = database;
    this.logs = [];
    this.maxBufferSize = 1000;
    this.flushInterval = 60000;
    this.fallbackLogPath = path.join(process.cwd(), 'audit.log');
    this._timer = null;
    this._activeFlush = null;
    this.startFlushTimer();
  }

  writeFallback(batch) {
    if (batch.length === 0) return;
    fs.appendFileSync(
      this.fallbackLogPath,
      batch.map(item => JSON.stringify(item)).join('\n') + '\n',
      { mode: 0o600 },
    );
  }

  log(action, details = {}) {
    this.logs.push({ timestamp: new Date().toISOString(), action, details, pid: process.pid, hostname: os.hostname() });
    if (['SYNC_STARTED', 'SYNC_COMPLETED', 'SYNC_FAILED', 'MERKLE_ROOT_UPDATED'].includes(action)) void this.flush();
    if (this.logs.length >= this.maxBufferSize) void this.flush();
    // 数据库长期不可用且已有 flush 在途时，旧记录持久化到兜底文件后出队，
    // 保证内存有硬上限；绝不同时回灌已落盘的批次。
    if (this.logs.length > this.maxBufferSize * 2) {
      const overflow = this.logs.splice(0, this.logs.length - this.maxBufferSize);
      try { this.writeFallback(overflow); } catch (error) { secureLog.error('[Audit] 兜底写入失败:', error.message); }
    }
  }

  async flush() {
    if (this._activeFlush) return this._activeFlush;
    if (this.logs.length === 0) return;
    const batch = this.logs.splice(0, this.logs.length);
    const operation = (async () => {
      try {
        await (this.database ?? getPrisma()).auditLog.createMany({ data: batch, skipDuplicates: true });
      } catch (error) {
        try {
          this.writeFallback(batch);
        } catch (fallbackError) {
          secureLog.error('[Audit] 数据库与文件写入均失败:', fallbackError.message);
          this.logs = [...batch, ...this.logs].slice(-this.maxBufferSize);
        }
      }
    })();
    this._activeFlush = operation;
    try {
      await operation;
    } finally {
      if (this._activeFlush === operation) this._activeFlush = null;
    }
  }

  startFlushTimer() {
    if (this._timer) return;
    this._timer = setInterval(() => { void this.flush(); }, this.flushInterval);
    this._timer.unref();
  }

  destroy() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }
}

const auditLogger = new AuditLogger();

// ==================== 健康检查 ====================
let healthCheckServer = null;

// ==================== 数据库连接 ====================
async function connectDatabase() {
  let lastError;
  for (let attempt = 1; attempt <= 10; attempt++) {
    try { await getPrisma().$connect(); secureLog.info('[DB] 数据库连接成功'); return; }
    catch (error) {
      lastError = error;
      secureLog.error(`[DB] 连接失败 (尝试 ${attempt}/10):`, error.message);
      if (attempt < 10) await new Promise(r => setTimeout(r, Math.min(1000 * 2 ** (attempt - 1), 30000)));
    }
  }
  throw lastError;
}

// ==================== 优雅关闭 ====================
// [P2 修复] 用 utils/gracefulShutdown.js 统一管理关闭顺序与超时：
// 该模块此前全仓无引用，声称的「停机顺序加固」是死代码。
const shutdownManager = new GracefulShutdown({
  timeout: parseInt(process.env.GRACEFUL_SHUTDOWN_TIMEOUT_MS || '10000', 10),
});

// 优先级从高到低执行（高优先级先执行）
shutdownManager.register('stop-cron-jobs', () => cleanupTimersAndListeners(auditLogger), 100);
shutdownManager.register('flush-audit-log', () => auditLogger.flush(), 90);
shutdownManager.register('stop-health-check', async () => {
  if (healthCheckServer) await healthCheckServer.stop();
}, 80);
shutdownManager.register('disconnect-database', () => prisma?.$disconnect(), 70);
shutdownManager.register('destroy-provider', () => {
  const provider = getProvider();
  if (provider && typeof provider.destroy === 'function') provider.destroy();
}, 60);

async function gracefulShutdown(signal) {
  if (signal) setShuttingDown(true);
  secureLog.info(`[Shutdown] 收到 ${signal} 信号，开始优雅关闭...`);
  return shutdownManager.shutdown(signal || 'MANUAL');
}

// ==================== 进程守护 ====================
function setupProcessGuardian() {
  // [findings/16 P2-12 定性修正] 这里只负责「补一条告警」，退出策略由 utils/errors.js 的
  // setupGlobalErrorHandlers 单点决定（main() 里先注册）：
  //   - uncaughtException：errors.js 默认 exitOnUncaught=true，延迟 exitDelayMs 后
  //     process.exit(1)，所以本 handler 不需要、也不应该再调 process.exit
  //     （重复退出会与告警发送窗口竞争）。
  //   - unhandledRejection：errors.js 默认 exitOnUnhandled=false，仅 isFatal(reason) 才退出，
  //     即「记录后继续」——这是 errors.js:339-340 的既定策略，并被
  //     test/audit2026-utils-healthcheck-errors.test.js 锁定；本 handler 不推翻它。
  process.on('uncaughtException', (error) => {
    secureLog.error('[Guardian] 未捕获异常:', error.message);
    sendAlert(`[CRITICAL] 未捕获异常: ${error.message}`).catch(() => {});
  });
  process.on('unhandledRejection', (reason) => {
    secureLog.error('[Guardian] 未处理的 Promise 拒绝:', reason);
    sendAlert(`[CRITICAL] Promise 拒绝: ${reason}`).catch(() => {});
  });
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGHUP', () => gracefulShutdown('SIGHUP'));
}

/**
 * [findings/16 P2-12 修复] 注册全局错误处理器与进程守护。
 *
 * 此前 main() 里写的是无参 `setupGlobalErrorHandlers()`，实测有两个后果：
 *   1) logger 为 undefined → errors.js:348 的 `logger || console` 退回 console.error，
 *      绕过 winston 的脱敏（sanitizeForLog / redactObject）、时间戳、pid/hostname 与文件轮转；
 *   2) exitDelayMs 默认 1000ms 小于 alertManager.js:15 的 alertAxios.timeout 10000ms，
 *      guardian 在 uncaughtException 时 fire-and-forget 的 sendAlert 会在请求完成前
 *      被 process.exit(1) 截断（探针实测：webhook 响应时 socketAliveAtResponse=false）。
 *
 * 留出覆盖告警超时的窗口；可用 ALERT_EXIT_DELAY_MS 覆盖（设回 1000 即还原旧行为）。
 * 提取为函数并导出，是为了让这段逻辑可被单元测试直接驱动 —— main() 受
 * `require.main === module` 保护，任何测试都进不去。
 */
function configureGlobalErrorHandlers() {
  // 非法 ALERT_EXIT_DELAY_MS 不能交给 errors.js:345 的 Number.isFinite 判定 ——
  // 那里判定失败会静默回退到 1000ms，重新引入「告警被 process.exit 截断」的缺陷。
  const raw = process.env.ALERT_EXIT_DELAY_MS;
  const parsed = parseInt(raw === undefined ? '11000' : raw, 10);
  const exitDelayMs = Number.isFinite(parsed) && parsed > 0 ? parsed : 11000;
  if (raw !== undefined && exitDelayMs !== parsed) {
    secureLog.warn(`[Main] ALERT_EXIT_DELAY_MS 非法（${raw}），回退到 ${exitDelayMs}ms`);
  }
  // 打印实际采用值，供运维核对，也让回归测试不必依赖墙钟时间
  secureLog.info(`[Main] 全局错误处理器退出延迟: ${exitDelayMs}ms`);
  setupGlobalErrorHandlers(secureLog, { exitDelayMs });
  setupProcessGuardian();
}

// ==================== 主函数 ====================
async function main() {
  try {
    secureLog.info('========================================');
    secureLog.info('  FidesOrigin Auto Risk Data Sync');
    secureLog.info('========================================');
    secureLog.info(`[Main] PID: ${process.pid}, Node: ${process.version}`);

    configureGlobalErrorHandlers();
    getPrisma();
    await connectDatabase();

    const healthPort = parseInt(process.env.HEALTH_CHECK_PORT || '3001');
    healthCheckServer = new HealthCheckServer({ port: healthPort, prisma, provider: null });
    healthCheckServer.start();

    await initBlockchain(healthCheckServer);
    scheduleSyncJobs(prisma, auditLogger, healthCheckServer);

    auditLogger.log('SERVICE_STARTED', { pid: process.pid });
    secureLog.info('[Main] 服务启动完成，等待定时任务触发...');
    process.stdin.resume();
  } catch (error) {
    secureLog.error('[Main] 启动失败:', error.message);
    secureLog.error(error.stack);
    await sendAlert(`[CRITICAL] 服务启动失败: ${error.message}`);
    process.exit(1);
  }
}

// ==================== 导出（向后兼容）====================
module.exports = {
  get prisma() { return getPrisma(); },
  AuditLogger,
  runSyncCycle: () => require('./scheduler').runSyncCycle(getPrisma(), auditLogger),
  gracefulShutdown,
  // [findings/16 P2-12] 测试接缝：main() 不可测，导出注册函数供单元测试驱动
  configureGlobalErrorHandlers,
};

// ==================== 启动 ====================
if (require.main === module) {
  main();
}
