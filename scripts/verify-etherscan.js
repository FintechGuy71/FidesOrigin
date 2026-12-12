'use strict';

/**
 * scripts/verify-etherscan.js
 *
 * 验证已部署合约的源码（Etherscan）。
 *
 * [P1-8 Fix] 原实现的问题：
 *   1. `require('../deployments/sepolia-latest.json')` —— 该文件**从来不存在**
 *      （权威产物在 apps/contracts/deployments/<network>-latest.json），
 *      import 阶段就 MODULE_NOT_FOUND；
 *   2. `ADDRESSES.X.address` 假定了一种地址形状，但 deploy-full.js 写的是字符串；
 *   3. 单个合约验证失败只打印警告，整体仍以退出码 0 结束 —— 绿灯假象。
 *
 * 现在：
 *   - 用 scripts/lib/ops.js 的 loadDeploymentRecord() 读取**真实**部署产物，
 *     并用 contractAddress() 兼容「字符串」与「{ address }」两种形状；
 *   - 逐个合约验证，任一失败即以非零退出码结束。
 *
 * ⚠️ 已知依赖缺口：源码验证需要 @nomicfoundation/hardhat-verify 插件，
 *    而 apps/contracts 当前并未安装它（apps/ 不在本次修复范围内）。
 *    脚本会检测该任务是否存在并给出明确提示，而不是把异常吞掉。
 *
 * 环境变量:
 *   ETHERSCAN_API_KEY  Etherscan API Key（必填）
 *   DEPLOYMENT_FILE    可选，指定部署记录文件
 */

const { getHre } = require('./lib/hardhat.cjs');
const { loadDeploymentRecord, contractAddress } = require('./lib/ops');

// 需要验证的合约（按部署产物里的名字匹配）
const CONTRACT_NAMES = [
  'RiskRegistry',
  'PolicyEngine',
  'ComplianceEngine',
  'DiamondComplianceEngine',
  'FidesCompliance',
  'QuarantineVault',
  'MerkleRiskRegistry',
  'CompliantStableCoin',
  'TestUSD',
];

/**
 * 从部署产物里挑出待验证的合约。
 * @param {object} contracts
 * @returns {Array<{name: string, address: string}>}
 */
function pickContracts(contracts) {
  const out = [];
  const seen = new Set();
  for (const name of CONTRACT_NAMES) {
    const address = contractAddress(contracts, name);
    if (!address || seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    out.push({ name, address });
  }
  return out;
}

async function verifyAll() {
  const apiKey = process.env.ETHERSCAN_API_KEY;
  if (!apiKey) {
    console.error('❌ 错误: ETHERSCAN_API_KEY 未设置');
    console.log('   请前往 https://etherscan.io/myapikey 创建 API Key');
    console.log('   然后添加到 .env 文件: ETHERSCAN_API_KEY=your_key');
    process.exit(1);
  }

  const hre = await getHre();

  const { file, record } = loadDeploymentRecord({ network: 'sepolia' });
  console.log('🔍 Etherscan 源码验证');
  console.log('   部署记录:', file);
  console.log('   网络:    ', hre.network.name);
  console.log('');

  const contracts = pickContracts(record.contracts);
  if (contracts.length === 0) {
    throw new Error('部署记录里没有可验证的合约: ' + file);
  }

  // hardhat-verify 插件未安装时，hre.run('verify:verify') 会抛错；
  // 这里提前检测，给出可执行的提示而不是让它被吞掉。
  let verifyTaskAvailable = true;
  try {
    await hre.run('verify:verify', { address: '0x0000000000000000000000000000000000000000' });
  } catch (e) {
    if (/task|not found|not a task/i.test(String(e.message))) {
      verifyTaskAvailable = false;
    }
  }

  if (!verifyTaskAvailable) {
    console.error('❌ hardhat 未提供 verify:verify 任务。');
    console.error('   源码验证需要安装并注册 @nomicfoundation/hardhat-verify 插件：');
    console.error('     cd apps/contracts && npm install @nomicfoundation/hardhat-verify');
    console.error('     并在 apps/contracts/hardhat.config.ts 的 plugins 中加入 hardhatVerify。');
    console.error('   （apps/contracts 不在本次修复范围内，故此处只报告不修改。）');
    process.exit(1);
  }

  let failed = 0;

  for (const { name, address } of contracts) {
    console.log(`📦 Verifying ${name} at ${address}...`);
    try {
      await hre.run('verify:verify', { address, network: 'sepolia' });
      console.log(`   ✅ ${name} verified successfully\n`);
    } catch (error) {
      const message = String(error.message || error);
      if (message.includes('Already Verified')) {
        console.log(`   ℹ️  ${name} already verified\n`);
      } else {
        failed++;
        console.error(`   ❌ ${name} verification failed: ${message.slice(0, 200)}\n`);
      }
    }
    // Etherscan API 限流：每秒 5 个请求
    await new Promise((r) => setTimeout(r, 3000));
  }

  console.log('\n🏁 Verification complete!');
  console.log('   查看合约页面:');
  contracts.forEach(({ name, address }) => {
    console.log(`   - ${name}: https://sepolia.etherscan.io/address/${address}`);
  });

  if (failed > 0) {
    console.error(`❌ ${failed} 个合约验证失败`);
    process.exit(1);
  }
}

verifyAll().catch((error) => {
  console.error('💥 验证失败:', error.message || error);
  process.exit(1);
});
