/**
 * Chainalysis API 测试和数据抓取脚本
 * 测试API连接并尽可能获取数据
 *
 * [FIX 2026-12-08 P1] 三处修复：
 *   1) 地址来源统一到规范地址表（src/adapters/canonicalAddresses.js）——
 *      原脚本硬编码的 Tornado 10 ETH / 1000 ETH 池是笔误变体（…b39dbf / …c3b53f291），
 *      真实池合约漏查（假阴性），笔误地址反而被当成真地址；
 *   2) 筛查错误不再被当成「未制裁」：
 *      原 catch 里 `error.response?.status === 404 || error.response?.status === 200`
 *      —— 200 分支在 catch 中不可达，401/403/429/5xx 会被上层 catch 收进 errors[]
 *      只打印不失败，于是「API 挂了」被报成「制裁地址: 0」+ SUCCESS 审计行；
 *      现在只有 404 算干净，其余一律算失败并让整轮失败；
 *   3) 审计日志改用 prisma.syncLog（此前模型不存在 → TypeError → 进程仍 0 退出），
 *      且状态不再是硬编码 SUCCESS。
 */

const axios = require('axios');
const { createPrismaClient } = require('../src/utils/prismaClient');
require('dotenv').config();

const {
  canonicalAddresses,
  CANONICAL_SANCTIONED_ADDRESSES,
} = require('../src/adapters/canonicalAddresses');

const prisma = createPrismaClient();

/**
 * 待筛查地址 = 规范制裁地址表（单一权威来源）+ 明确标注的对照组地址。
 * 【禁止】在此处硬编码任何地址字面量：写错一个字符就是漏封或误封。
 */
const SCREEN_REFERENCE_ADDRESSES = [
  { address: '0xdac17f958d2ee523a2206206994597c13d831ec7', note: 'USDT 合约（对照组，非制裁）' },
];

const KNOWN_ADDRESSES = canonicalAddresses().concat(
  SCREEN_REFERENCE_ADDRESSES.map((a) => a.address)
);

class ChainalysisDataFetcher {
  constructor() {
    this.apiKey = process.env.CHAINALYSIS_API_KEY;
    // Chainalysis Sanctions Screening API (free tier)
    this.baseURL = 'https://api.chainalysis.com/api/v1';
    
    this.client = axios.create({
      baseURL: this.baseURL,
      headers: {
        'X-API-Key': this.apiKey,
        'Content-Type': 'application/json',
      },
      timeout: 30000,
    });
    
    // 频率限制：免费版 5000 requests / 5 minutes
    this.rateLimitDelay = 200; // 5 req/sec safe
    this.requestCount = 0;
  }

  /**
   * 测试API连接
   */
  async testConnection() {
    console.log('🔍 测试 Chainalysis API 连接...\n');
    
    try {
      // 使用一个已知地址测试
      const testAddress = CANONICAL_SANCTIONED_ADDRESSES[0].address;
      
      const response = await this.client.post('/sanctions/screening', {
        address: testAddress,
        network: 'Ethereum',
      });
      
      console.log('✅ API 连接成功！');
      console.log('📊 API 响应示例:');
      console.log(JSON.stringify(response.data, null, 2));
      
      return { success: true, data: response.data };
      
    } catch (error) {
      console.error('❌ API 连接失败:', error.message);
      if (error.response) {
        console.error('状态码:', error.response.status);
        console.error('响应:', error.response.data);
      }
      return { success: false, error: error.message };
    }
  }

  /**
   * 筛查地址列表
   *
   * @returns {Promise<{sanctionedAddresses: Array, errors: Array}>}
   *   errors 非空 = 本轮筛查【不可信】，调用方必须让整轮失败。
   */
  async screenAddresses(addresses) {
    console.log(`\n📤 开始筛查 ${addresses.length} 个地址...`);
    console.log(`⏱️  预计耗时: ${Math.ceil(addresses.length * 1.1)} 秒\n`);
    
    const sanctionedAddresses = [];
    const errors = [];
    
    for (let i = 0; i < addresses.length; i++) {
      const address = addresses[i];
      
      try {
        const result = await this.screenAddress(address);
        
        if (result && result.isSanctioned) {
          sanctionedAddresses.push(result);
          console.log(`✅ [${i + 1}/${addresses.length}] ${address.slice(0, 20)}... - 制裁名单！`);
        } else {
          console.log(`⭕ [${i + 1}/${addresses.length}] ${address.slice(0, 20)}... - 正常`);
        }
        
        this.requestCount++;
        
      } catch (error) {
        // [FIX 2026-12-08 P1] 筛查失败必须被记录并让整轮失败，
        // 绝不能把「查不到」当成「查过了、干净」。
        const status = error.response?.status ?? 'network_error';
        errors.push({ address, status, error: error.message });
        console.error(`❌ [${i + 1}/${addresses.length}] ${address.slice(0, 20)}... - 筛查失败 (${status}): ${error.message}`);
      }
      
      // 频率限制
      if (i < addresses.length - 1) {
        await this.sleep(this.rateLimitDelay);
      }
    }
    
    console.log(`\n📊 筛查完成:`);
    console.log(`   总请求: ${this.requestCount}`);
    console.log(`   制裁地址: ${sanctionedAddresses.length}`);
    console.log(`   失败: ${errors.length}`);
    
    return { sanctionedAddresses, errors };
  }

  /**
   * 筛查单个地址
   *
   * @returns {Promise<object|null>} 被制裁时返回记录；确认干净时返回 null；
   *   失败时【抛错】（调用方据此判定本轮不可信）。
   */
  async screenAddress(address) {
    try {
      const response = await this.client.post('/sanctions/screening', {
        address: address,
        network: 'Ethereum',
      });
      
      const data = response.data;
      
      // Chainalysis v1 response: { identifications: [...] }
      const ids = data.identifications || [];
      
      if (ids.length > 0) {
        return {
          address: address.toLowerCase(),
          chain: 'ethereum',
          category: 'BLACKLIST',
          label: 'sanctioned',
          riskScore: 100,
          isSanctioned: true,
          tags: JSON.stringify(ids.map(s => s.category || s.list || 'OFAC')),
          sources: JSON.stringify(['Chainalysis']),
          metadata: JSON.stringify({
            identifications: ids,
            screenedAt: new Date().toISOString(),
          }),
        };
      }
      
      return null; // HTTP 200 且无 identifications = 未被制裁
      
    } catch (error) {
      // [FIX 2026-12-08 P1] 只有 404 视为「干净」。
      //   401 key 被拒 / 403 无权限 / 429 限流 / 5xx 服务端错误 / 网络错误
      //   —— 全部是「查不了」，不是「查过了没问题」。
      if (error.response?.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * 保存到数据库
   */
  async saveToDatabase(addresses) {
    console.log(`\n💾 保存 ${addresses.length} 个制裁地址到数据库...`);
    
    let newCount = 0;
    let updatedCount = 0;
    const writeErrors = [];
    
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
              sources: this.mergeSources(existing.sources, addr.sources),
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
      } catch (error) {
        writeErrors.push({ address: addr.address, error: error.message });
        console.error(`保存失败 ${addr.address}:`, error.message);
      }
    }
    
    return { newCount, updatedCount, writeErrors };
  }

  /**
   * 写审计日志（prisma.syncLog）
   *
   * [FIX 2026-12-08 P1] 此前 prisma.syncLog 不存在 → TypeError → 数据写完但审计行缺失，
   * 且入口 .catch(console.error) 让进程 0 退出。
   * 现在：审计行写失败 = 整轮失败（返回 false，调用方 exit 1）。
   */
  async writeSyncLog(payload) {
    try {
      await prisma.syncLog.create({ data: payload });
      return true;
    } catch (error) {
      console.error('❌ 审计日志写入失败（prisma.syncLog）:', error.message);
      return false;
    }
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

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// 主函数
async function main() {
  console.log('========================================');
  console.log('Chainalysis API 测试与数据抓取');
  console.log('========================================\n');
  
  const fetcher = new ChainalysisDataFetcher();
  
  // 1. 测试API连接
  const testResult = await fetcher.testConnection();
  
  if (!testResult.success) {
    console.error('\n❌ API 测试失败，退出');
    await fetcher.writeSyncLog({
      source: 'Chainalysis_API',
      addressesCount: KNOWN_ADDRESSES.length,
      newCount: 0,
      updatedCount: 0,
      status: 'FAILED',
      details: JSON.stringify({ phase: 'testConnection', error: testResult.error || null }),
    });
    await prisma.$disconnect();
    process.exit(1);
  }
  
  // 2. 筛查地址列表
  console.log('\n========================================');
  console.log('开始筛查地址列表');
  console.log('========================================');
  
  const { sanctionedAddresses, errors } = await fetcher.screenAddresses(KNOWN_ADDRESSES);
  
  // 3. [FIX 2026-12-08 P1] 筛查失败 → 整轮失败（绝不写 SUCCESS）
  if (errors.length > 0) {
    console.error(`\n❌ ${errors.length} 个地址筛查失败 —— 本轮结果不可信，拒绝写入并以非 0 退出。`);
    console.error('   （401/403 = key 或权限问题，429 = 限流，5xx = 上游故障 —— 都不是「未制裁」）');
    const logged = await fetcher.writeSyncLog({
      source: 'Chainalysis_API',
      addressesCount: KNOWN_ADDRESSES.length,
      newCount: 0,
      updatedCount: 0,
      status: 'FAILED',
      details: JSON.stringify({ apiRequests: fetcher.requestCount, screeningErrors: errors }),
    });
    await prisma.$disconnect();
    process.exit(logged ? 1 : 1);
  }
  
  // 4. 保存到数据库
  let saved = { newCount: 0, updatedCount: 0, writeErrors: [] };
  if (sanctionedAddresses.length > 0) {
    saved = await fetcher.saveToDatabase(sanctionedAddresses);
  }
  
  // 5. 写审计日志
  const status = saved.writeErrors.length > 0 ? 'PARTIAL' : 'SUCCESS';
  const logged = await fetcher.writeSyncLog({
    source: 'Chainalysis_API',
    addressesCount: sanctionedAddresses.length,
    newCount: saved.newCount,
    updatedCount: saved.updatedCount,
    status,
    details: JSON.stringify({
      apiRequests: fetcher.requestCount,
      screened: KNOWN_ADDRESSES.length,
      writeErrors: saved.writeErrors,
    }),
  });
  
  // 6. 打印最终统计
  console.log('\n========================================');
  console.log('最终结果');
  console.log('========================================');
  
  const stats = await prisma.riskAddress.aggregate({
    _count: { address: true },
    _sum: { riskScore: true },
  });
  
  const blacklistCount = await prisma.riskAddress.count({
    where: { category: 'BLACKLIST' }
  });
  
  console.log(`📊 数据库统计:`);
  console.log(`   总地址数: ${stats._count.address}`);
  console.log(`   黑名单数: ${blacklistCount}`);
  console.log(`   本次筛查: ${KNOWN_ADDRESSES.length} 个地址`);
  console.log(`   发现制裁: ${sanctionedAddresses.length} 个`);
  console.log(`   API请求: ${fetcher.requestCount} 次`);
  
  if (sanctionedAddresses.length > 0) {
    console.log('\n🚨 制裁地址列表:');
    for (const addr of sanctionedAddresses) {
      const metadata = JSON.parse(addr.metadata || '{}');
      console.log(`   ${addr.address.slice(0, 30)}... - ${metadata.entity || 'Unknown'}`);
    }
  }
  
  await prisma.$disconnect();

  if (!logged) {
    console.error('\n❌ 审计日志写入失败 —— 整轮失败');
    process.exit(1);
  }

  if (saved.writeErrors.length > 0) {
    console.error(`\n❌ ${saved.writeErrors.length} 条写入失败 —— 整轮失败`);
    process.exit(1);
  }

  console.log('\n✅ 完成！');
}

// [FIX 2026-12-08 P1] 入口必须以非 0 退出码结束：
//   此前是 main().catch(console.error) —— 崩溃也 exit 0，
//   cron / GitHub Actions / 运维脚本全部把失败当成功。
// require.main 守卫：让本模块可被测试 require（否则 import 即触发真实抓取）。
if (require.main === module) {
  main().catch((error) => {
    console.error('❌ Chainalysis 抓取失败:', error);
    process.exit(1);
  });
}

module.exports = { ChainalysisDataFetcher, KNOWN_ADDRESSES, SCREEN_REFERENCE_ADDRESSES };
