/**
 * 风险数据同步服务
 * 协调各个数据源适配器，进行数据聚合和存储
 *
 * [FIX 2026-12-08 P1] 生产路径改用【加固版】OFAC 适配器（src/adapters/ofacAdapter.js，
 * 解析 OFAC SDN XML）：
 *   审查确认此前的生产路径用的是 ofacSimpleAdapter（自由文本正则抓取），
 *   导致 SAX 解析 / 链维度去重 / SSRF 防护 / 体积上限 / 单条故障隔离等加固全部落空，
 *   而实际生效的路径保留了「正则抓到任意 0x+40hex 即当作已核验制裁地址」的弱点。
 *   现：生产 OFAC 源 = OFACAdapter（结构化、高置信、失败即抛错）。
 *   ofacSimpleAdapter 降级为【仅辅助】，其产出一律标注 low_confidence，不再作为生产源注册。
 */

const crypto = require('crypto');
const { OFACAdapter } = require('./adapters/ofacAdapter');
const { ChainalysisAdapter } = require('./adapters/chainalysisAdapter');
const { OpenSourceEnhancedAdapter } = require('./adapters/openSourceEnhancedAdapter');
const { EtherscanAdapter } = require('./adapters/etherscanAdapter');
const { DatabaseService } = require('./services/databaseService');
require('dotenv').config();

class RiskDataSyncService {
  constructor() {
    this.db = new DatabaseService();

    // 初始化适配器
    this.adapters = {
      ofac: new OFACAdapter(),
      chainalysis: new ChainalysisAdapter(process.env.CHAINALYSIS_API_KEY),
      opensource: new OpenSourceEnhancedAdapter(),
      etherscan: new EtherscanAdapter(),
    };
  }

  /**
   * 按能力分派抓取入口。
   *
   * [FIX 2026-12-08 P2] 不同适配器暴露的入口名不同：
   *   ofac/chainalysis → fetchSanctions()
   *   opensource        → fetchAllRiskAddresses()
   *   etherscan         → fetchKnownRiskAddresses()
   * 原实现无条件调用 fetchSanctions() → 导入 etherscan / opensource 时抛
   * "adapter.fetchSanctions is not a function"，两个源在 CLI 路径上完全不可用。
   */
  async fetchAddresses(adapter) {
    if (!adapter) throw new Error('适配器不存在');
    if (adapter === this.adapters?.chainalysis) return adapter.fetchSanctions({ requireComplete: true });
    if (typeof adapter.fetchSanctions === 'function') return adapter.fetchSanctions();
    if (typeof adapter.fetchAllRiskAddresses === 'function') return adapter.fetchAllRiskAddresses();
    if (typeof adapter.fetchKnownRiskAddresses === 'function') return adapter.fetchKnownRiskAddresses();
    throw new Error(
      '适配器未实现任何抓取入口（fetchSanctions / fetchAllRiskAddresses / fetchKnownRiskAddresses）'
    );
  }

  async saveBatch(addresses, source) {
    // saveAddresses reports per-row failures even when its transaction resolves.
    const result = await this.db.saveAddresses(addresses, source);
    const { newCount, updatedCount, errors } = result || {};
    if (errors !== 0 || !Number.isSafeInteger(newCount) || newCount < 0 ||
        !Number.isSafeInteger(updatedCount) || updatedCount < 0 || newCount + updatedCount !== addresses.length) {
      throw new Error(`Incomplete database write for ${source}`);
    }
    return result;
  }

  /**
   * 运行一次性导入（历史数据）
   */
  async runHistoricalImport() {
    console.log('\n========================================');
    console.log('FidesOrigin 历史数据一次性导入');
    console.log('开始时间:', new Date().toISOString());
    console.log('========================================\n');

    const results = {};

    try {
      // 1. OFAC SDN 数据（加固版：结构化 XML 解析）
      console.log('【数据源 1/3】OFAC SDN 官方制裁名单');
      const ofacAddresses = await this.fetchAddresses(this.adapters.ofac);
      if (ofacAddresses.length > 0) {
        results.ofac = await this.saveBatch(ofacAddresses, 'OFAC_SDN');
      }

      // 2. Chainalysis 数据
      console.log('\n【数据源 2/3】Chainalysis Sanctions');
      if (this.adapters.chainalysis.isAvailable()) {
        const chainalysisAddresses = await this.fetchAddresses(this.adapters.chainalysis);
        if (chainalysisAddresses.length > 0) {
          results.chainalysis = await this.saveBatch(chainalysisAddresses, 'Chainalysis');
        }
      } else {
        console.warn('  跳过 Chainalysis，未配置 API 密钥');
        results.chainalysis = { skipped: true, reason: 'API key not configured' };
      }

      // 3. 开源社区数据
      console.log('\n【数据源 3/3】开源社区');
      const openSourceAddresses = await this.fetchAddresses(this.adapters.opensource);
      if (openSourceAddresses.length > 0) {
        results.opensource = await this.saveBatch(openSourceAddresses, 'OpenSource');
      }

      // 打印统计
      console.log('\n========================================');
      console.log('导入完成！');
      console.log('========================================');

      const stats = await this.db.getStats();
      console.log('\n数据库统计:');
      console.log(`  总地址数: ${stats.total}`);
      console.log(`  黑名单: ${stats.blacklist}`);
      console.log(`  灰名单: ${stats.graylist}`);
      console.log(`  白名单: ${stats.whitelist}`);
      console.log(`  待同步: ${stats.unsynced}`);

      console.log('\n各数据源导入详情:');
      for (const [source, result] of Object.entries(results)) {
        if (result && !result.skipped) {
          console.log(`  ${source}: 新增 ${result.newCount}, 更新 ${result.updatedCount}`);
        }
      }

      return { success: true, stats, results };

    } catch (error) {
      // [High Fix] Don't leak internal error details to callers
      const errorId = crypto.randomUUID();
      console.error(`[errorId=${errorId}] 导入失败:`, error);
      return {
        success: false,
        errorId,
        message: '历史数据导入失败，请联系管理员并提供 errorId',
      };
    } finally {
      await this.db.disconnect();
    }
  }

  /**
   * 运行单个数据源同步
   */
  async syncSingleSource(sourceName) {
    const adapter = this.adapters[sourceName];
    if (!adapter) {
      throw new Error(`未知数据源: ${sourceName}`);
    }

    console.log(`\n【同步】${sourceName}`);
    // 失败（API 不可用等）会在这里抛错 → 不再产出「成功的空名单」
    const addresses = await this.fetchAddresses(adapter);

    if (addresses.length === 0) {
      console.log(`  无新数据`);
      return { success: true, count: 0 };
    }

    const result = await this.saveBatch(addresses, sourceName);
    console.log(`  完成: 新增 ${result.newCount}, 更新 ${result.updatedCount}`);

    return { success: true, ...result };
  }

  /**
   * 获取数据源状态
   */
  async getDataSourceStatus() {
    const status = {};

    for (const [name, adapter] of Object.entries(this.adapters)) {
      const keyed = typeof adapter.isAvailable === 'function';
      const available = !keyed || adapter.isAvailable();
      status[name] = { available, hasApiKey: keyed && available };
    }

    return status;
  }
}

// 如果直接运行此文件
if (require.main === module) {
  const service = new RiskDataSyncService();

  // 默认运行历史数据导入
  service.runHistoricalImport().then(result => {
    if (result.success) {
      console.log('\n✅ 历史数据导入成功完成！');
      process.exit(0);
    } else {
      console.error('\n❌ 导入失败:', result.error);
      process.exit(1);
    }
  });
}

module.exports = { RiskDataSyncService };
