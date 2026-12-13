/**
 * Etherscan 静态标记地址导入
 * 不依赖API，直接导入已知的Etherscan标签地址
 *
 * [FIX 2026-12-08 P1] 修复：
 *   1) 制裁条目统一取自规范地址表（src/adapters/canonicalAddresses.js）：
 *      原列表里 Tornado Cash Router 只有 39 个 hex（永远无法入库）、
 *      10 ETH / 1000 ETH 池是笔误变体、0.1 ETH 池是伪造地址、
 *      且同一批池合约被标成 GRAYLIST/85（与其它脚本的 BLACKLIST/100 冲突 ——
 *      谁最后跑谁说了算）；
 *   2) 审计日志改用 prisma.syncLog（此前模型不存在 → TypeError → 进程仍 0 退出）；
 *   3) 入口失败以非 0 退出码结束。
 */

const { createPrismaClient } = require('../src/utils/prismaClient');
require('dotenv').config();

const {
  CANONICAL_SANCTIONED_ADDRESSES,
} = require('../src/adapters/canonicalAddresses');

const prisma = createPrismaClient();

// [FIX 2026-12-09 P2] --dry-run：不连库、不写库、不写审计日志，只报告影响面。
//   此前批量写库既无 dry-run 也无确认/快照。
const DRY_RUN = process.argv.includes('--dry-run');

/**
 * Etherscan 已标记的地址列表。
 * 制裁条目一律来自规范地址表（分类/分值随规范表 = BLACKLIST/100）；
 * 其余为公开标签的【非制裁】合约，仅作白名单/参考。
 */
const ETHERSCAN_TAGGED_ADDRESSES = [
  // ========== 受制裁条目（规范地址表，唯一权威来源） ==========
  ...CANONICAL_SANCTIONED_ADDRESSES.map((entry) => ({
    address: entry.address,
    name: entry.entity,
    category: entry.category || 'BLACKLIST',
    riskScore: Number.isFinite(entry.riskScore) ? entry.riskScore : 100,
    tags: entry.tags || ['OFAC', 'SDN', 'Sanctioned'],
  })),
  
  // ========== 交易所 - 白名单 ==========
  { address: '0x3f5ce5fbfe3e9af3971dd833d26ba9b5c936f0be', name: 'Binance Hot Wallet', category: 'WHITELIST', riskScore: 0, tags: ['Binance', 'Exchange', 'Hot Wallet'] },
  { address: '0xd551234ae421e3bcba99a0da6d736074f22192ff', name: 'Binance 4', category: 'WHITELIST', riskScore: 0, tags: ['Binance', 'Exchange'] },
  { address: '0x564286362092d8e7936f0549571a803b203aaced', name: 'Binance 5', category: 'WHITELIST', riskScore: 0, tags: ['Binance', 'Exchange'] },
  { address: '0x0681d8db095565fe8a346fa0277bffde9c0edbbf', name: 'Binance 6', category: 'WHITELIST', riskScore: 0, tags: ['Binance', 'Exchange'] },
  { address: '0x4ad64983349c49defe8d8e4621e5e0c4c06f589c', name: 'Binance 7', category: 'WHITELIST', riskScore: 0, tags: ['Binance', 'Exchange'] },
  { address: '0xbe0eb53f46cd790cd13851d5eff43d12404d33e8', name: 'Binance 8', category: 'WHITELIST', riskScore: 0, tags: ['Binance', 'Exchange'] },
  
  // ========== 稳定币 ==========
  { address: '0xdac17f958d2ee523a2206206994597c13d831ec7', name: 'Tether USD', category: 'WHITELIST', riskScore: 0, tags: ['USDT', 'Tether', 'Stablecoin'] },
  { address: '0xc6cde7c39eb2f0f0095f41570af89efc2c1ea828', name: 'Tether Treasury', category: 'WHITELIST', riskScore: 0, tags: ['USDT', 'Tether', 'Treasury'] },
  { address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', name: 'USD Coin', category: 'WHITELIST', riskScore: 0, tags: ['USDC', 'Circle', 'Stablecoin'] },
  { address: '0x55fe002aeff02f77364de339a1292923a15844b8', name: 'Circle Treasury', category: 'WHITELIST', riskScore: 0, tags: ['USDC', 'Circle', 'Treasury'] },
  { address: '0x6b175474e89094c44da98b954eedeac495271d0f', name: 'Dai Stablecoin', category: 'WHITELIST', riskScore: 0, tags: ['DAI', 'MakerDAO', 'Stablecoin'] },
  
  // ========== DeFi协议 ==========
  { address: '0x7d2768de32b0b80b7a3454c06bdac94a69ddc7a9', name: 'Aave Lending Pool', category: 'WHITELIST', riskScore: 0, tags: ['Aave', 'DeFi', 'Lending'] },
  { address: '0x1f9840a85d5af5bf1d1762f925bdaddc4201f984', name: 'Uniswap Token', category: 'WHITELIST', riskScore: 0, tags: ['Uniswap', 'DeFi', 'DEX'] },
  { address: '0xe592427a0aece92de3edee1f18e0157c05861564', name: 'Uniswap V3 Router', category: 'WHITELIST', riskScore: 0, tags: ['Uniswap', 'DeFi', 'Router'] },
  { address: '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45', name: 'Uniswap V3 Universal Router', category: 'WHITELIST', riskScore: 0, tags: ['Uniswap', 'DeFi', 'Router'] },
  
  // ========== 已知风险地址 ==========
  { address: '0x098b716b8aaf21512996dc57eb0615e2383e2f96', name: 'Phishing Contract', category: 'BLACKLIST', riskScore: 100, tags: ['Phishing', 'Scam', 'Malicious'] },
  // [FIX 2026-12-08] 移除伪造字面量 0x9d5e8a8b6f5a7c4d3e2f1a0b9c8d7e6f5a4b3c2d
  //   （"Known Scam" 无可核验来源，不得以 100 分黑名单入库 —— 会误封无辜地址）
];

async function importStaticAddresses() {
  console.log('╔════════════════════════════════════════╗');
  console.log('║   Etherscan 静态标记地址导入            ║');
  console.log('╚════════════════════════════════════════╝\n');
  
  console.log(`准备导入: ${ETHERSCAN_TAGGED_ADDRESSES.length} 个地址\n`);

  // [FIX 2026-12-09 P2] dry-run 提前返回：完全不碰数据库
  if (DRY_RUN) {
    console.log('🧪 [DRY-RUN] 未连接数据库、未写库、未写审计日志');
    for (const item of ETHERSCAN_TAGGED_ADDRESSES) {
      console.log(`   ${item.category.padEnd(10)} ${item.riskScore}  ${item.address}  ${item.name}`);
    }
    await prisma.$disconnect();
    return;
  }
  
  let newCount = 0;
  let updatedCount = 0;
  let errorCount = 0;
  const errorDetails = [];
  
  for (const item of ETHERSCAN_TAGGED_ADDRESSES) {
    try {
      const riskData = {
        address: item.address.toLowerCase(),
        chain: 'ethereum',
        category: item.category,
        label: item.name.toLowerCase().replace(/\s+/g, '_'),
        riskScore: item.riskScore,
        tags: JSON.stringify(item.tags),
        sources: JSON.stringify(['Etherscan', 'Static']),
        metadata: JSON.stringify({
          name: item.name,
          source: 'Etherscan_Tags',
          importType: 'Static',
          addedAt: new Date().toISOString(),
        }),
      };
      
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
        updatedCount++;
      } else {
        await prisma.riskAddress.create({
          data: riskData,
        });
        newCount++;
      }
      
    } catch (error) {
      errorCount++;
      errorDetails.push({ address: item.address, error: error.message });
      console.error(`❌ 错误 ${item.address}:`, error.message);
    }
  }
  
  // 记录同步日志（prisma.syncLog）
  let logged = true;
  try {
    await prisma.syncLog.create({
      data: {
        source: 'Etherscan_Static',
        addressesCount: ETHERSCAN_TAGGED_ADDRESSES.length,
        newCount: newCount,
        updatedCount: updatedCount,
        status: errorCount > 0 ? 'PARTIAL' : 'SUCCESS',
        details: JSON.stringify({ errors: errorCount, errorDetails }),
      },
    });
  } catch (error) {
    logged = false;
    console.error('❌ 审计日志写入失败（prisma.syncLog）:', error.message);
  }
  
  // 打印统计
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
  console.log('║            导入完成统计                 ║');
  console.log('╚════════════════════════════════════════╝\n');
  
  console.log(`✅ 导入结果: 新增 ${newCount}, 更新 ${updatedCount}, 错误 ${errorCount}`);
  console.log(`\n📊 数据库总计: ${stats._count.address} 个地址`);
  
  for (const cat of byCategory) {
    const emoji = cat.category === 'BLACKLIST' ? '🚨' : cat.category === 'GRAYLIST' ? '⚠️' : '✅';
    console.log(`   ${emoji} ${cat.category}: ${cat._count.address}`);
  }
  
  console.log(`\n⏳ 待同步到链上: ${pendingSync}`);
  
  await prisma.$disconnect();
  
  console.log('\n✅ Etherscan 静态数据导入完成！');

  // [FIX 2026-12-08 P1] 失败必须以非 0 退出码结束
  if (!logged) {
    console.error('❌ 审计日志写入失败 —— 整轮失败');
    process.exit(1);
  }
  if (errorCount > 0) {
    console.error(`❌ ${errorCount} 条导入失败 —— 整轮失败`);
    process.exit(1);
  }
}

// [FIX 2026-12-08 P1] 入口必须以非 0 退出码结束（此前是 importStaticAddresses().catch(console.error)）
importStaticAddresses().catch((error) => {
  console.error('❌ Etherscan 静态导入失败:', error);
  process.exit(1);
});
