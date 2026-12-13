/**
 * Etherscan API 测试和数据抓取
 * 测试API Key并获取风险地址数据
 *
 * [FIX 2026-12-08 P1] 三处修复：
 *   1) 地址来源统一到规范地址表（src/adapters/canonicalAddresses.js）：
 *      原脚本里的 Tornado Cash Router 只有 39 个 hex（永远无法通过地址格式校验），
 *      10 ETH / 1000 ETH 池是笔误变体（…b39dbf / …c3b53f291）——
 *      真实池合约查不到（漏封），笔误地址反而被当成真地址写库；
 *      余额查询用的示例地址也只有 39 个 hex。
 *   2) 审计日志改用 prisma.syncLog（此前模型不存在 → TypeError → 进程仍 0 退出），
 *      状态不再是硬编码 SUCCESS；
 *   3) Etherscan 查询失败不再被写成 "transactionCount: 0 / isContract: false"
 *      （那看起来像真实观测值），改为 null + 显式 error 字段，并让整轮以非 0 退出。
 */

const axios = require('axios');
const { createPrismaClient } = require('../src/utils/prismaClient');
require('dotenv').config();

const {
  CANONICAL_SANCTIONED_ADDRESSES,
} = require('../src/adapters/canonicalAddresses');

const prisma = createPrismaClient();

const API_KEY = process.env.ETHERSCAN_API_KEY;
const BASE_URL = 'https://api.etherscan.io/api';

/**
 * 余额查询用的公开示例地址（Binance 热钱包）。
 * [FIX 2026-12-08] 原字面量只有 39 个 hex（0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb），
 * 与仓库内其它位置（packages/sdk 的测试、apps/api 的测试）不一致 ——
 * 现统一为 40 hex 的规范写法：0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee。
 */
const EXAMPLE_ACCOUNT = '0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee';

/**
 * 已知的标记合约地址列表（来自 Etherscan 标签）。
 * 制裁条目一律取自规范地址表；其余为公开标签的【非制裁】合约（仅用于补充元数据）。
 */
const TAGGED_CONTRACTS = [
  // 规范制裁地址表（单一权威来源）
  ...CANONICAL_SANCTIONED_ADDRESSES.map((entry) => ({
    address: entry.address,
    name: entry.entity,
  })),
  
  // 公开标签的非制裁合约（白名单 / 参考）
  { address: '0x3f5ce5fbfe3e9af3971dd833d26ba9b5c936f0be', name: 'Binance Hot Wallet' },
  { address: '0xd551234ae421e3bcba99a0da6d736074f22192ff', name: 'Binance 4' },
  
  { address: '0xdac17f958d2ee523a2206206994597c13d831ec7', name: 'Tether USD' },
  { address: '0xc6cde7c39eb2f0f0095f41570af89efc2c1ea828', name: 'Tether Treasury' },
  
  { address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', name: 'USD Coin' },
  { address: '0x55fe002aeff02f77364de339a1292923a15844b8', name: 'Circle Treasury' },
  
  { address: '0x098b716b8aaf21512996dc57eb0615e2383e2f96', name: 'Phishing Contract' },
];

async function testAPI() {
  console.log('🔍 测试 Etherscan API 连接...\n');
  
  try {
    // 测试获取账户余额
    const response = await axios.get(BASE_URL, {
      params: {
        module: 'account',
        action: 'balance',
        address: EXAMPLE_ACCOUNT,
        tag: 'latest',
        apikey: API_KEY,
      },
      timeout: 30000,
    });
    
    if (response.data.status === '1') {
      console.log('✅ API Key 有效！');
      console.log(`   余额查询成功: ${response.data.result} wei\n`);
      return true;
    } else {
      console.log('❌ API 返回错误:', response.data.message);
      return false;
    }
    
  } catch (error) {
    console.error('❌ API 测试失败:', error.message);
    return false;
  }
}

/**
 * 取合约信息。查询失败时返回 null（而不是伪装成「不是合约」）。
 */
async function getContractInfo(address) {
  try {
    // 获取合约ABI（如果是合约）
    const response = await axios.get(BASE_URL, {
      params: {
        module: 'contract',
        action: 'getabi',
        address: address,
        apikey: API_KEY,
      },
      timeout: 30000,
    });
    
    if (response.data.status === '1') {
      return { isContract: true, abi: response.data.result };
    }
    // Etherscan 明确回答「不是合约」→ 这是真实观测，不是失败
    return { isContract: false };
  } catch (error) {
    // [FIX 2026-12-08 P2] 失败不能伪装成观测值
    return null;
  }
}

/**
 * 取交易笔数。查询失败时返回 null（而不是 0 —— 0 与「查不到」无法区分）。
 */
async function getTransactionCount(address) {
  try {
    const response = await axios.get(BASE_URL, {
      params: {
        module: 'proxy',
        action: 'eth_getTransactionCount',
        address: address,
        tag: 'latest',
        apikey: API_KEY,
      },
      timeout: 30000,
    });
    
    if (response.data.result) {
      return parseInt(response.data.result, 16);
    }
    return null;
  } catch (error) {
    // [FIX 2026-12-08 P2] 失败不能伪装成观测值
    return null;
  }
}

async function fetchAndSaveData() {
  console.log('\n📦 开始抓取 Etherscan 数据...\n');
  console.log(`目标: ${TAGGED_CONTRACTS.length} 个标记地址`);
  console.log('⏱️  预计耗时: 约30秒\n');
  
  const results = {
    new: 0,
    updated: 0,
    errors: 0,
    errorDetails: [],
  };
  
  for (let i = 0; i < TAGGED_CONTRACTS.length; i++) {
    const item = TAGGED_CONTRACTS[i];
    
    try {
      console.log(`[${i + 1}/${TAGGED_CONTRACTS.length}] ${item.name}`);
      
      // 获取合约信息 / 交易笔数（失败返回 null，不写成 0/false）
      const contractInfo = await getContractInfo(item.address);
      const txCount = await getTransactionCount(item.address);
      
      // 判断类别
      let category = 'GRAYLIST';
      let riskScore = 50;
      
      if (item.name.includes('Tornado Cash')) {
        category = 'BLACKLIST';
        riskScore = 100;
      } else if (item.name.includes('Phishing') || item.name.includes('Exploit')) {
        category = 'BLACKLIST';
        riskScore = 100;
      } else if (item.name.includes('Binance') || item.name.includes('Tether') || item.name.includes('Circle')) {
        category = 'WHITELIST';
        riskScore = 0;
      }
      
      // 准备数据
      const lookupFailed = contractInfo === null || txCount === null;
      const metadata = {
        name: item.name,
        isContract: contractInfo === null ? null : contractInfo.isContract,
        transactionCount: txCount,
        etherscanVerified: contractInfo === null ? null : contractInfo.isContract,
        addedAt: new Date().toISOString(),
      };
      if (lookupFailed) {
        metadata.lookupError = 'Etherscan lookup failed — 该行的交易笔数/合约标记不可信';
        results.errors++;
        results.errorDetails.push({ address: item.address, name: item.name });
        console.log(`   ⚠️  查询失败（数据不可信）：${item.name}`);
        // 失败时【不写入】该行 —— 宁可少一条，也不能把「查不到」写成「交易 0 笔」
        continue;
      }
      
      const riskData = {
        address: item.address.toLowerCase(),
        chain: 'ethereum',
        category: category,
        label: item.name.toLowerCase().replace(/\s+/g, '_'),
        riskScore: riskScore,
        tags: JSON.stringify([item.name, contractInfo.isContract ? 'Contract' : 'EOA']),
        sources: JSON.stringify(['Etherscan']),
        metadata: JSON.stringify(metadata),
      };
      
      // 保存到数据库
      const existing = await prisma.riskAddress.findUnique({
        where: { address: riskData.address },
      });
      
      if (existing) {
        await prisma.riskAddress.update({
          where: { address: riskData.address },
          data: {
            ...riskData,
            sources: JSON.stringify([...new Set([...JSON.parse(existing.sources || '[]'), 'Etherscan'])]),
            updatedAt: new Date(),
          },
        });
        results.updated++;
        console.log(`   ✅ 更新: ${item.name}`);
      } else {
        await prisma.riskAddress.create({
          data: riskData,
        });
        results.new++;
        console.log(`   ✅ 新增: ${item.name}`);
      }
      
    } catch (error) {
      results.errors++;
      results.errorDetails.push({ address: item.address, name: item.name, error: error.message });
      console.log(`   ❌ 错误: ${error.message}`);
    }
    
    // 频率限制：200ms间隔（5次/秒）
    await new Promise(r => setTimeout(r, 200));
  }
  
  return results;
}

async function printStats() {
  const stats = await prisma.riskAddress.aggregate({
    _count: { address: true },
  });
  
  const byCategory = await prisma.riskAddress.groupBy({
    by: ['category'],
    _count: { address: true },
  });
  
  const pendingSync = await prisma.riskAddress.count({
    where: { syncedToChain: false },
  });
  
  console.log('\n╔════════════════════════════════════════╗');
  console.log('║           数据库最终统计                ║');
  console.log('╚════════════════════════════════════════╝\n');
  
  console.log(`📊 总地址数: ${stats._count.address}`);
  
  for (const cat of byCategory) {
    const emoji = cat.category === 'BLACKLIST' ? '🚨' : cat.category === 'GRAYLIST' ? '⚠️' : '✅';
    console.log(`   ${emoji} ${cat.category}: ${cat._count.address}`);
  }
  
  console.log(`\n⏳ 待同步: ${pendingSync}`);
}

/**
 * 写审计日志（prisma.syncLog）——写失败即整轮失败。
 */
async function writeSyncLog(payload) {
  try {
    await prisma.syncLog.create({ data: payload });
    return true;
  } catch (error) {
    console.error('❌ 审计日志写入失败（prisma.syncLog）:', error.message);
    return false;
  }
}

async function main() {
  console.log('╔════════════════════════════════════════╗');
  console.log('║     Etherscan API 测试与数据抓取        ║');
  console.log('╚════════════════════════════════════════╝\n');
  
  // 1. 测试API
  const apiWorking = await testAPI();
  
  if (!apiWorking) {
    console.error('\n❌ API 测试失败，退出');
    await writeSyncLog({
      source: 'Etherscan_API',
      addressesCount: TAGGED_CONTRACTS.length,
      newCount: 0,
      updatedCount: 0,
      status: 'FAILED',
      details: JSON.stringify({ phase: 'testAPI' }),
    });
    await prisma.$disconnect();
    process.exit(1);
  }
  
  // 2. 抓取数据
  const results = await fetchAndSaveData();
  
  // 3. 记录同步日志（状态反映真实结果，不再硬编码 SUCCESS）
  const status = results.errors > 0 ? 'PARTIAL' : 'SUCCESS';
  const logged = await writeSyncLog({
    source: 'Etherscan_API',
    addressesCount: TAGGED_CONTRACTS.length,
    newCount: results.new,
    updatedCount: results.updated,
    status,
    details: JSON.stringify({ errors: results.errors, errorDetails: results.errorDetails }),
  });
  
  // 4. 打印统计
  await printStats();
  
  await prisma.$disconnect();
  
  console.log('\n✅ Etherscan 数据抓取完成！');
  console.log(`\n📈 结果: 新增 ${results.new}, 更新 ${results.updated}, 错误 ${results.errors}`);

  // [FIX 2026-12-08 P1] 失败必须以非 0 退出码结束
  if (!logged) {
    console.error('❌ 审计日志写入失败 —— 整轮失败');
    process.exit(1);
  }
  if (results.errors > 0) {
    console.error(`❌ ${results.errors} 个地址查询失败 —— 整轮失败（不能把「查不到」当成真实数据入库）`);
    process.exit(1);
  }
}

// [FIX 2026-12-08 P1] 入口必须以非 0 退出码结束（此前是 main().catch(console.error)）
main().catch((error) => {
  console.error('❌ Etherscan 抓取失败:', error);
  process.exit(1);
});
