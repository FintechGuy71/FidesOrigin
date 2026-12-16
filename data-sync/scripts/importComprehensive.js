#!/usr/bin/env node

/**
 * 综合数据导入脚本
 * 同时导入多个数据源
 *
 * [FIX 2026-12-08 P1] 修复：
 *   1) OpenSourceAdapter 从 enhanced 模块导出 → 实际不存在 → new undefined() 直接崩溃；
 *      改为 OpenSourceEnhancedAdapter（openSourceEnhancedAdapter.js 的真实导出名）；
 *   2) importOFAC() 实调的是 opensource 适配器的 getOFACAddresses()，
 *      而生产 OFAC 源已切到结构化 XML 版 OFACAdapter（src/adapters/ofacAdapter.js）——
 *      改为 await this.adapters.ofac.fetchSanctions()（失败即抛错，不再静默返回空名单）；
 *   3) 各数据源失败此前只打印一行、sync log 硬编码 status: 'SUCCESS'；
 *      现按失败累积出 PARTIAL/FAILED + 明细，并在失败时以非 0 退出码结束。
 */

const { createPrismaClient } = require('../src/utils/prismaClient');
const { OpenSourceEnhancedAdapter } = require('../src/adapters/openSourceEnhancedAdapter');
const { EtherscanAdapter } = require('../src/adapters/etherscanAdapter');
const { OFACAdapter } = require('../src/adapters/ofacAdapter');
const { ChainalysisAdapter } = require('../src/adapters/chainalysisAdapter');
const { toRiskAddress } = require('../src/adapters/chainalysisScreening');
require('dotenv').config();

const prisma = createPrismaClient();

class ComprehensiveDataImporter {
  constructor() {
    this.adapters = {
      opensource: new OpenSourceEnhancedAdapter(),
      etherscan: new EtherscanAdapter(),
      ofac: new OFACAdapter(),
      chainalysis: new ChainalysisAdapter(process.env.CHAINALYSIS_API_KEY),
    };
    
    this.stats = {
      totalImported: 0,
      newCount: 0,
      updatedCount: 0,
      bySource: {},
      byCategory: {
        BLACKLIST: 0,
        GRAYLIST: 0,
        WHITELIST: 0,
      },
    };

    // [FIX 2026-12-09 P2] --dry-run：只抓取与统计，不写库、不写审计日志。
    //   此前批量写库既无 dry-run 也无确认/快照 —— 一次跑错范围就会静默改写
    //   所有既有地址的 category/riskScore，且没有任何回滚产物。
    this.dryRun = process.argv.includes('--dry-run');

    // [FIX 2026-12-08 P1] 失败必须被累积并反映到审计日志里（此前只 console.error 一行）
    this.failures = [];
    this.skipped = [];
  }

  async importAll() {
    console.log('╔════════════════════════════════════════╗');
    console.log('║   FidesOrigin - 综合风险数据导入        ║');
    console.log('╚════════════════════════════════════════╝\n');
    
    const startTime = Date.now();
    
    // 1. 导入开源数据源
    await this.importOpenSource();
    
    // 2. 导入Etherscan数据（如果配置了API Key）
    await this.importEtherscan();
    
    // 3. 导入OFAC数据（结构化 XML 适配器，失败即抛错）
    await this.importOFAC();
    
    // 4. 仅在已配置时筛查 Chainalysis 候选地址
    await this.importChainalysis();
    
    // 打印统计（同时写审计日志并返回真实状态）
    const result = await this.printStats(startTime);
    
    await prisma.$disconnect();
    return result;
  }

  async importOpenSource() {
    console.log('\n📦 数据源 1/4: 开源风险地址库');
    console.log('─────────────────────────────────');
    
    try {
      const addresses = await this.adapters.opensource.fetchAllRiskAddresses();
      const result = await this.saveToDatabase(addresses, 'OpenSource');
      
      this.stats.bySource['OpenSource'] = result;
      console.log(`   ✅ 完成: 新增 ${result.newCount}, 更新 ${result.updatedCount}`);
      
    } catch (error) {
      console.error(`   ❌ 失败:`, error.message);
      this.failures.push({ source: 'OpenSource', error: error.message });
    }
  }

  async importEtherscan() {
    console.log('\n📦 数据源 2/4: Etherscan标签');
    console.log('─────────────────────────────────');
    
    if (!this.adapters.etherscan.isAvailable()) {
      console.log('   ⏭️  跳过: API Key未配置');
      console.log('   💡 提示: 在.env中设置 ETHERSCAN_API_KEY');
      this.skipped.push({ source: 'Etherscan', reason: 'API key not configured' });
      return;
    }
    
    try {
      const addresses = await this.adapters.etherscan.fetchKnownRiskAddresses();
      const result = await this.saveToDatabase(addresses, 'Etherscan');
      
      this.stats.bySource['Etherscan'] = result;
      console.log(`   ✅ 完成: 新增 ${result.newCount}, 更新 ${result.updatedCount}`);
      
    } catch (error) {
      console.error(`   ❌ 失败:`, error.message);
      this.failures.push({ source: 'Etherscan', error: error.message });
    }
  }

  async importOFAC() {
    console.log('\n📦 数据源 3/4: OFAC SDN官方名单');
    console.log('─────────────────────────────────');
    
    try {
      // [FIX 2026-12-08 P1] 生产 OFAC 源 = 结构化 XML 适配器（src/adapters/ofacAdapter.js）
      //   它在所有源都拉取失败时【抛错】—— 不再返回空名单冒充「查过了，都不制裁」。
      const addresses = await this.adapters.ofac.fetchSanctions();
      const result = await this.saveToDatabase(addresses, 'OFAC');
      
      this.stats.bySource['OFAC'] = result;
      console.log(`   ✅ 完成: 新增 ${result.newCount}, 更新 ${result.updatedCount}`);
      
    } catch (error) {
      console.error(`   ❌ 失败:`, error.message);
      this.failures.push({ source: 'OFAC', error: error.message });
    }
  }

  async importChainalysis() {
    console.log('\n📦 数据源 4/4: Chainalysis');
    console.log('─────────────────────────────────');
    if (!this.adapters.chainalysis.isAvailable()) {
      console.warn('   跳过 Chainalysis，未配置 API 密钥');
      this.skipped.push({ source: 'Chainalysis', reason: 'API key not configured' });
      return;
    }
    
    try {
      // [FIX 2026-12-08 P1] chainalysisAdapter 失败即抛错（不再静默返回空名单）
      const addresses = await this.adapters.chainalysis.fetchSanctions({ requireComplete: true });
      const result = await this.saveToDatabase(addresses.map(toRiskAddress), 'Chainalysis');
      
      this.stats.bySource['Chainalysis'] = result;
      console.log(`   ✅ 完成: 新增 ${result.newCount}, 更新 ${result.updatedCount}`);
      
    } catch (error) {
      console.error(`   ❌ 失败:`, error.message);
      this.failures.push({ source: 'Chainalysis', error: error.message });
    }
  }

  async saveToDatabase(addresses, source) {
    let newCount = 0;
    let updatedCount = 0;
    const writeErrors = [];

    // [FIX 2026-12-09 P2] dry-run 完全不碰数据库（既不 findUnique 也不 create/update）
    if (this.dryRun) {
      console.log(`   🧪 [DRY-RUN] ${source}: 抓到 ${addresses.length} 个地址（未写库）`);
      this.stats.totalImported += addresses.length;
      return { newCount: 0, updatedCount: 0, total: addresses.length, writeErrors: [], dryRun: true };
    }

    for (const addr of addresses) {
      try {
        const existing = await prisma.riskAddress.findUnique({
          where: { address: addr.address },
        });
        
        if (existing) {
          // 更新
          await prisma.riskAddress.update({
            where: { address: addr.address },
            data: {
              category: addr.category,
              riskScore: addr.riskScore,
              label: addr.label,
              sources: this.mergeSources(existing.sources, addr.sources),
              tags: this.mergeSources(existing.tags, addr.tags),
              metadata: this.mergeMetadata(existing.metadata, addr.metadata),
              updatedAt: new Date(),
            },
          });
          updatedCount++;
        } else {
          // 创建
          await prisma.riskAddress.create({
            data: addr,
          });
          newCount++;
        }
        
        // 统计分类
        this.stats.byCategory[addr.category] = (this.stats.byCategory[addr.category] || 0) + 1;
        
      } catch (error) {
        console.error(`   保存失败 ${addr.address}:`, error.message);
        writeErrors.push({ address: addr.address, error: error.message });
      }
    }
    
    this.stats.totalImported += addresses.length;
    this.stats.newCount += newCount;
    this.stats.updatedCount += updatedCount;
    
    if (writeErrors.length) {
      this.failures.push({ source, error: `${writeErrors.length} 条写入失败`, details: writeErrors });
    }
    
    return { newCount, updatedCount, total: addresses.length, writeErrors };
  }

  mergeSources(existing, new_) {
    const existingArr = JSON.parse(existing || '[]');
    const newArr = JSON.parse(new_ || '[]');
    return JSON.stringify([...new Set([...existingArr, ...newArr])]);
  }

  mergeMetadata(existing, new_) {
    const existingObj = existing ? JSON.parse(existing) : {};
    const newObj = new_ ? JSON.parse(new_) : {};
    return JSON.stringify({ ...existingObj, ...newObj, updatedAt: new Date().toISOString() });
  }

  async printStats(startTime) {
    const duration = ((Date.now() - startTime) / 1000).toFixed(1);

    // [FIX 2026-12-09 P2] dry-run 不查库、不写审计日志（logged=false 是如实反映）
    if (this.dryRun) {
      console.log('\n🧪 [DRY-RUN] 未写库、未写审计日志');
      console.log(`   抓取到 ${this.stats.totalImported} 个地址；失败源 ${this.failures.length} 个；跳过 ${this.skipped.length} 个`);
      for (const f of this.failures) console.error(`   - ${f.source}: ${f.error}`);
      return { logged: false, dryRun: true, status: 'DRY_RUN' };
    }
    
    // 获取数据库最新统计
    const totalInDb = await prisma.riskAddress.count();
    const blacklistCount = await prisma.riskAddress.count({ where: { category: 'BLACKLIST' } });
    const graylistCount = await prisma.riskAddress.count({ where: { category: 'GRAYLIST' } });
    const whitelistCount = await prisma.riskAddress.count({ where: { category: 'WHITELIST' } });
    const pendingSync = await prisma.riskAddress.count({ where: { syncedToChain: false } });
    
    console.log('\n╔════════════════════════════════════════╗');
    console.log('║            导入完成统计                 ║');
    console.log('╚════════════════════════════════════════╝\n');
    
    console.log(`⏱️  耗时: ${duration} 秒\n`);
    
    console.log('📊 数据源详情:');
    for (const [source, stats] of Object.entries(this.stats.bySource)) {
      console.log(`   ${source}: 新增 ${stats.newCount}, 更新 ${stats.updatedCount}`);
    }
    
    console.log('\n📈 数据库统计:');
    console.log(`   总地址数: ${totalInDb}`);
    console.log(`   ├─ 黑名单: ${blacklistCount}`);
    console.log(`   ├─ 灰名单: ${graylistCount}`);
    console.log(`   ├─ 白名单: ${whitelistCount}`);
    console.log(`   └─ 待同步: ${pendingSync}`);
    
    // [FIX 2026-12-08 P1] 状态反映真实结果，不再硬编码 SUCCESS
    const succeeded = Object.keys(this.stats.bySource).length;
    const status = this.failures.length === 0
      ? 'SUCCESS'
      : (succeeded > 0 ? 'PARTIAL' : 'FAILED');
    
    // 记录同步日志（prisma.syncLog）
    let logged = true;
    try {
      await prisma.syncLog.create({
        data: {
          source: 'Comprehensive_Import',
          addressesCount: this.stats.totalImported,
          newCount: this.stats.newCount,
          updatedCount: this.stats.updatedCount,
          status,
          details: JSON.stringify({
            duration: `${duration}s`,
            bySource: this.stats.bySource,
            byCategory: this.stats.byCategory,
            failures: this.failures,
            skipped: this.skipped,
          }),
        },
      });
    } catch (error) {
      logged = false;
      console.error('❌ 审计日志写入失败（prisma.syncLog）:', error.message);
    }
    
    if (this.failures.length) {
      console.error(`\n❌ ${this.failures.length} 个数据源失败 —— 审计状态: ${status}`);
      for (const f of this.failures) {
        console.error(`   - ${f.source}: ${f.error}`);
      }
    }
    
    console.log('\n✅ 所有数据已导入完成！');
    console.log('\n下一步:');
    console.log('   1. 运行链上同步: node scripts/syncToChain.js');
    console.log('   2. 查看系统状态: node scripts/checkStatus.js\n');

    return { logged, status };
  }
}

// 运行导入
const importer = new ComprehensiveDataImporter();
importer.importAll()
  .then((result) => {
    // [FIX 2026-12-09 P2] dry-run：只要有源失败就以非 0 退出，但不因「没写审计日志」而失败
    if (result && result.dryRun) {
      if (importer.failures.length > 0) {
        console.error(`❌ [DRY-RUN] ${importer.failures.length} 个数据源失败`);
        process.exit(1);
      }
      return;
    }
    // [FIX 2026-12-08 P1] 失败必须以非 0 退出码结束（此前是 .catch(console.error)）
    if (!result || !result.logged) {
      console.error('❌ 审计日志写入失败 —— 整轮失败');
      process.exit(1);
    }
    if (importer.failures.length > 0) {
      console.error(`❌ ${importer.failures.length} 个数据源失败 —— 整轮失败`);
      process.exit(1);
    }
  })
  .catch((error) => {
    console.error('❌ 综合导入失败:', error);
    process.exit(1);
  });
