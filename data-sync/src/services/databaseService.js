/**
 * 数据库服务
 * 封装Prisma操作
 */

const { createPrismaClient } = require('../utils/prismaClient');
const { createLogger } = require('../utils/logger');
const logger = createLogger('databaseService');

// 白名单常量
const ALLOWED_CHAINS = new Set(['ethereum', 'bsc', 'polygon', 'arbitrum', 'optimism', 'base']);
const ALLOWED_CATEGORIES = new Set(['BLACKLIST', 'GRAYLIST', 'WHITELIST', 'UNKNOWN']);
const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

// 原型污染防护：移除危险键
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * 递归清理对象中的原型污染键
 */
function sanitizeObject(obj) {
  if (!obj || typeof obj !== 'object') return {};
  // [FIX 2026-12-09 P3-5] 数组不再被静默清空成 {}。
  // 注：当前两个调用点都先过 parseJsonObject（它已过滤数组），因此本分支现不可达；
  // 保留为防御性加固，避免将来新增调用点时再次静默丢数据。
  if (Array.isArray(obj)) {
    return obj.map((item) => (item !== null && typeof item === 'object' ? sanitizeObject(item) : item));
  }
  const clean = {};
  for (const key of Object.keys(obj)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const val = obj[key];
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      clean[key] = sanitizeObject(val);
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

class DatabaseService {
  constructor() {
    this.prisma = createPrismaClient();
  }

  /**
   * 验证地址数据格式
   */
  assertAddress(addr) {
    if (!addr || typeof addr !== 'object') {
      throw new Error('invalid address object');
    }
    if (typeof addr.address !== 'string' || !ADDRESS_RE.test(addr.address)) {
      throw new Error('invalid address format');
    }
    if (addr.chain && !ALLOWED_CHAINS.has(addr.chain)) {
      throw new Error(`invalid chain: ${addr.chain}`);
    }
    if (addr.category && !ALLOWED_CATEGORIES.has(addr.category)) {
      throw new Error(`invalid category: ${addr.category}`);
    }
  }

  /**
   * 限制 limit 参数范围
   */
  clampLimit(v, def, max) {
    const n = Number.parseInt(v, 10);
    if (!Number.isFinite(n) || n <= 0) return def;
    return Math.min(n, max);
  }

  /**
   * 保存地址列表（批量upsert）
   * 修复：使用 Serializable 事务包裹整个批次，消除 TOCTOU 竞态
   */
  async saveAddresses(addresses, source) {
    // 入参验证
    if (!Array.isArray(addresses)) {
      throw new Error('addresses must be an array');
    }
    if (addresses.length === 0) {
      return { newCount: 0, updatedCount: 0, errors: 0 };
    }
    if (typeof source !== 'string' || source.length === 0 || source.length > 100) {
      throw new Error('invalid source');
    }
    if (addresses.length > 10000) {
      throw new Error('addresses batch too large (max 10000)');
    }

    // [FIX 2026-12-09 P3-4] 关键结果行必须进结构化日志（此前用 console.log，无级别、不进日志文件）
    logger.info(`[Database] 开始保存 ${addresses.length} 个地址...`);

    let newCount = 0;
    let updatedCount = 0;
    let errors = [];

    // 将循环 + SyncLog 写入合并到同一事务中，保证原子性
    // Serializable 隔离级别消除 TOCTOU 竞态条件
    // [FIX 2026-12-09 P2-12] 旧实现只在注释里写了 P2034 重试伪代码：
    // 一次序列化冲突就让整批（含已成功的行）回滚，异常直接抛给调用方，
    // 而逐行 catch 收集的 errors 明细随事务回滚一并丢失。
    // 现实现最多 3 次指数退避重试；每次重试前重置累加器，避免重复计数。
    const MAX_TX_RETRIES = 3;
    const runBatch = async (tx) => {
      newCount = 0;
      updatedCount = 0;
      errors = [];
      for (const addr of addresses) {
        try {
          // 验证地址数据
          this.assertAddress(addr);

          // 标准化地址数据
          const normalizedAddr = this.normalizeAddressData(addr, source);

          // 在 Serializable 事务中，findUnique + update/create 是安全的
          // 不会出现并发竞态
          const existing = await tx.riskAddress.findUnique({
            where: { address: normalizedAddr.address },
          });

          if (existing) {
            await tx.riskAddress.update({
              where: { address: normalizedAddr.address },
              data: {
                category: normalizedAddr.category,
                label: normalizedAddr.label,
                riskScore: normalizedAddr.riskScore,
                tags: normalizedAddr.tags,
                sources: this.mergeSources(existing.sources, normalizedAddr.sources),
                metadata: this.mergeMetadata(existing.metadata, normalizedAddr.metadata),
                updatedAt: new Date(),
              },
            });
            updatedCount++;
          } else {
            await tx.riskAddress.create({
              data: normalizedAddr,
            });
            newCount++;
          }
        } catch (error) {
          // 仅记录稳定的错误码与脱敏摘要到数据库
          errors.push({
            address: (addr && addr.address) || 'unknown',
            code: error.code || 'UNKNOWN',
            message: String(error.message || '').split('\n')[0].slice(0, 120),
          });
          // 完整堆栈写入受访问控制的日志系统
          logger.error('Failed to save address', {
            address: addr && addr.address,
            error: error.message,
            code: error.code,
          });
        }
      }

      // 同步日志在同一事务中写入，保证数据一致性
      await tx.syncLog.create({
        data: {
          source: source,
          addressesCount: addresses.length,
          newCount: newCount,
          updatedCount: updatedCount,
          status: errors.length === 0 ? 'SUCCESS' : (errors.length < addresses.length ? 'PARTIAL' : 'ERROR'),
          details: errors.length > 0 ? JSON.stringify(errors.slice(0, 10)) : null,
        },
      });
    };

    for (let attempt = 0; attempt < MAX_TX_RETRIES; attempt++) {
      try {
        await this.prisma.$transaction(runBatch, { isolationLevel: 'Serializable' });
        break;
      } catch (error) {
        const isSerializationConflict = Boolean(error) && error.code === 'P2034';
        if (!isSerializationConflict || attempt >= MAX_TX_RETRIES - 1) throw error;
        const delayMs = 100 * Math.pow(2, attempt);
        logger.warn(
          `[Database] Serializable 事务冲突 (P2034)，${delayMs}ms 后重试（第 ${attempt + 1}/${MAX_TX_RETRIES} 次）`
        );
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }

    logger.info(`[Database] 保存完成: 新增 ${newCount}, 更新 ${updatedCount}, 错误 ${errors.length}`);

    return { newCount, updatedCount, errors: errors.length };
  }

  /**
   * 归一化风险分 —— 必须是 0-100 的整数。
   *
   * [FIX 2026-12-09 P2-9] 旧实现 `typeof addr.riskScore === 'number' ? clamp(x) : 0`：
   *   - NaN 满足 typeof === 'number'，而 Math.min/max 对 NaN 仍返回 NaN → 写入 Prisma Int 列被拒
   *     → 该行被逐行 catch 丢弃，只在 errors 里留一条 Prisma 校验消息；
   *   - 小数（55.5）同样被 Prisma 拒绝 → 该行被丢弃；
   *   - 字符串形式的分数（'95'）被静默降级为 0（把高危地址变成安全地址）。
   * 现在：非有限数直接抛错进入错误明细（可定位），小数截断，越界夹取，字符串按数值解析。
   */
  normalizeRiskScore(value) {
    if (value === null || value === undefined) return 0;
    const n = Number(value);
    if (!Number.isFinite(n)) {
      throw new Error(`invalid riskScore: ${String(value)}`);
    }
    return Math.min(100, Math.max(0, Math.trunc(n)));
  }

  /**
   * 解析来源列表 —— sources 可能是数组 / JSON 数组字符串 / 单个字符串。
   *
   * [FIX 2026-12-09 P2-10] 旧实现 `parseJsonArray(addr.sources || [source])`：
   * 单个字符串（如 'OFAC_SDN'）为真值 → 进入 parseJsonArray → JSON.parse 失败 → 回退 []，
   * 且 `source` 参数根本没被用上 → 来源溯源标签静默丢失。
   */
  resolveSourceList(value, source) {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return [source];
      // 以 `[` 或 `{` 开头 = 【序列化尝试】而非标签字面量 → 解析失败必须回落 [source]，
      // 否则 "{not json}" 这类畸形串会被当成来源标签写进库（与 `[not json` 分支不一致）。
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        return this.parseJsonArray(trimmed, [source]);
      }
      return [trimmed];
    }
    if (value === null || value === undefined) return [source];
    return this.parseJsonArray(value, [source]);
  }

  /**
   * 标准化地址数据，确保与 Prisma schema 兼容
   */
  normalizeAddressData(addr, source) {
    return {
      address: addr.address.toLowerCase(),
      chain: addr.chain || 'ethereum',
      category: addr.category || 'UNKNOWN',
      label: typeof addr.label === 'string' ? addr.label.slice(0, 200) : 'unknown',
      riskScore: this.normalizeRiskScore(addr.riskScore),
      tags: this.ensureJsonString(this.parseJsonArray(addr.tags)),
      sources: this.ensureJsonString(this.parseJsonArray(this.resolveSourceList(addr.sources, source))),
      // [FIX 2026-12-09 P2-11] 新增路径此前绕过 sanitizeObject（只有 mergeMetadata 走净化），
      // 与代码声明的「含原型污染防护」不一致。两处现在共用同一净化入口。
      metadata: this.ensureJsonString(sanitizeObject(this.parseJsonObject(addr.metadata))),
      syncedToChain: false,
    };
  }

  /**
   * 确保值为 JSON 字符串
   */
  ensureJsonString(value) {
    if (value === null || value === undefined) return '[]';
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value);
    } catch {
      return '[]';
    }
  }

  /**
   * 合并来源列表
   */
  mergeSources(existing, new_) {
    const existingArr = this.parseJsonArray(existing);
    const newArr = this.parseJsonArray(new_);
    const merged = [...new Set([...existingArr, ...newArr])];
    return JSON.stringify(merged);
  }

  /**
   * 合并元数据（含原型污染防护）
   */
  mergeMetadata(existing, new_) {
    const existingObj = sanitizeObject(this.parseJsonObject(existing));
    const newObj = sanitizeObject(this.parseJsonObject(new_));
    const merged = { ...existingObj, ...newObj, updatedAt: new Date().toISOString() };
    return JSON.stringify(merged);
  }

  /**
   * 安全解析 JSON 数组字段（处理字符串或对象）
   */
  parseJsonArray(value, fallback = []) {
    if (Array.isArray(value)) return value;
    if (value == null) return fallback;
    if (typeof value === 'object') return fallback; // 非数组的 object 不应当作数组
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  /**
   * 安全解析 JSON 对象字段（处理字符串或对象）
   */
  parseJsonObject(value, fallback = {}) {
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : fallback;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }

  /**
   * 获取统计信息
   */
  async getStats() {
    const total = await this.prisma.riskAddress.count();
    const blacklist = await this.prisma.riskAddress.count({ where: { category: 'BLACKLIST' } });
    const graylist = await this.prisma.riskAddress.count({ where: { category: 'GRAYLIST' } });
    const whitelist = await this.prisma.riskAddress.count({ where: { category: 'WHITELIST' } });
    const unsynced = await this.prisma.riskAddress.count({ where: { syncedToChain: false } });

    return {
      total,
      blacklist,
      graylist,
      whitelist,
      unsynced,
    };
  }

  /**
   * 获取最近的同步日志
   */
  async getRecentLogs(limit = 10) {
    const safeLimit = this.clampLimit(limit, 10, 500);
    return this.prisma.syncLog.findMany({
      orderBy: { timestamp: 'desc' },
      take: safeLimit,
    });
  }

  /**
   * 获取需要同步到链上的地址（单页）
   *
   * [FIX 2026-12-08 P1] 两处修复：
   *   1. findMany 缺 orderBy —— 数据库不保证返回顺序，于是「每次取到的 100 行」
   *      完全不确定：同一批地址被反复选中，另一些地址永远轮不到。
   *      现按主键 id 升序（确定性，且可作为翻页游标）。
   *   2. 单页硬上限（默认 100）+ 调用方不循环 —— 第 101 条之后的地址永远同步不到。
   *      见 getAllUnsyncedAddresses()（主键游标翻页，直到取尽）。
   *
   * @param {number} limit 单页条数上限
   * @param {{cursor?: string}} options cursor = 上一页最后一行主键
   */
  async getUnsyncedAddresses(limit = 100, options = {}) {
    const safeLimit = this.clampLimit(limit, 100, 500);
    const where = { syncedToChain: false };
    if (options && options.cursor) {
      where.id = { gt: options.cursor };
    }
    return this.prisma.riskAddress.findMany({
      where,
      orderBy: { id: 'asc' },
      take: safeLimit,
    });
  }

  /**
   * 分页取尽全部未同步地址（主键游标翻页）
   *
   * [FIX 2026-12-08 P1] 旧实现只取一页（上限 100），而 blockchainService.syncToChain()
   * 没有外层循环 —— 每次同步最多处理 100 条地址，第 101 条起永远不会被同步。
   * 现按主键游标逐页取尽；游标严格推进，即使某些行始终未被标记同步也不会死循环。
   *
   * @param {{pageSize?: number, maxPages?: number, cursor?: string}} options
   * @returns {Promise<Array<object>>}
   */
  async getAllUnsyncedAddresses(options = {}) {
    const opts = options || {};
    const pageSize = this.clampLimit(opts.pageSize, 500, 500);
    const maxPages = this.clampLimit(opts.maxPages, 200, 10000);
    const all = [];
    let cursor = opts.cursor || null;

    for (let page = 0; page < maxPages; page++) {
      const rows = await this.getUnsyncedAddresses(pageSize, { cursor });
      if (!rows || rows.length === 0) break;
      all.push(...rows);
      const last = rows[rows.length - 1];
      if (!last || !last.id) break;        // 没有主键 → 无法推进游标，停止
      cursor = last.id;
      if (rows.length < pageSize) break;   // 已是最后一页
    }
    return all;
  }

  /**
   * 标记为已同步
   */
  async markAsSynced(addresses) {
    if (!Array.isArray(addresses) || addresses.length === 0) return;

    const addressesList = addresses
      .map(a => (a && typeof a.address === 'string') ? a.address.toLowerCase() : null)
      .filter(addr => addr !== null && ADDRESS_RE.test(addr));

    if (addressesList.length === 0) return;

    await this.prisma.riskAddress.updateMany({
      where: { address: { in: addressesList } },
      data: { syncedToChain: true, syncedAt: new Date() },
    });
  }

  /**
   * 延迟创建 DLQ（死信队列）实例
   *
   * 复用同一份 prisma client（DLQService 收到外部实例时不会自行 disconnect）。
   */
  _getDLQ() {
    if (!this._dlq) {
      // 延迟 require：避免把 dlq -> alertManager -> axios 整条链拉进模块加载期
      const { DLQService, MAX_RETRIES } = require('./dlq');
      this._dlq = new DLQService(this.prisma);
      this._dlqMaxRetries = MAX_RETRIES;
    }
    return this._dlq;
  }

  /**
   * 将彻底失败的批次写入死信记录（SyncFailure 表 / sync_failures）
   *
   * [FIX 2026-12-08 P1] 本方法此前【根本不存在】：
   *   blockchainService 的两个调用点（优雅停机保存重试队列、重试耗尽写死信）
   *   都抛 TypeError，并被外层只记日志的 try/catch 吞掉 →
   *   停机时整条重试队列静默丢失、彻底失败的批次从未落过任何死信记录。
   *   现复用 DLQService（仓库内既有的死信队列抽象）真正写库。
   *
   * @param {Array<object>|object} batch 批次（地址行数组）
   * @param {Error|string} error 失败原因
   * @param {{status?: string, source?: string, retryCount?: number}} options
   *        status 默认 'permanent_failure'；优雅停机场景传 'pending' 表示待重试
   * @returns {Promise<{recorded: number, errors: Array<object>}>}
   */
  async markAsFailedPermanently(batch, error, options = {}) {
    const rows = Array.isArray(batch) ? batch : (batch ? [batch] : []);
    if (rows.length === 0) return { recorded: 0, errors: [] };

    const opts = options || {};
    const message = error instanceof Error ? error.message : String(error || 'Unknown error');
    const source = opts.source || 'blockchain_sync';
    const status = opts.status || 'permanent_failure';
    const dlq = this._getDLQ();
    const maxRetries = this._dlqMaxRetries || 3;
    const retryCount = Number.isInteger(opts.retryCount)
      ? opts.retryCount
      : (status === 'permanent_failure' ? maxRetries : 0);

    const errors = [];
    let recorded = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const address = row && typeof row.address === 'string' ? row.address.toLowerCase() : null;
      const recordId = address || `batch-${i}`;
      try {
        // retryCount >= MAX_RETRIES → DLQ 记为 permanent_failure；否则 pending（待重试）
        await dlq.recordFailure(source, recordId, message, { retryCount });
        recorded++;
      } catch (err) {
        errors.push({ recordId, error: err.message });
        logger.error('写入死信记录失败', { recordId, error: err.message });
      }
    }

    if (errors.length > 0) {
      logger.warn(`死信记录写入部分失败：成功 ${recorded} 条，失败 ${errors.length} 条`);
    } else {
      logger.info(`死信记录已写入：${recorded} 条（source=${source}, status=${status}）`);
    }
    return { recorded, errors };
  }

  /**
   * 关闭连接
   */
  async disconnect() {
    await this.prisma.$disconnect();
  }
}

module.exports = { DatabaseService };