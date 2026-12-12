'use strict';

/**
 * scripts/e2e-sepolia.js
 *
 * Sepolia 端到端测试：mint → transfer → 风险档案 → 发行方策略。
 *
 * [P1-8 Fix] 原实现的问题：
 *   1. `require('../deployments/sepolia-latest.json')` —— 该文件**从来不存在**
 *      （根目录 deployments/ 没有该文件，权威产物在 apps/contracts/deployments/），
 *      import 阶段就 MODULE_NOT_FOUND，测试从未真正跑过；
 *   2. `registry.addTag(testAddr, tag, reason)` 传了 3 个参数 ——
 *      RiskRegistry 根本没有 addTag，RiskRegistryV2.addTag 只有 2 个参数；
 *   3. `registry.riskProfiles(addr)` 返回的是结构体，不是数组下标；
 *   4. `policy.setIssuerPolicy(addr, ...7 个平铺参数)` 与合约签名不符 ——
 *      真实签名是 (address, IssuerPolicy struct)，且 struct 有 8 个字段；
 *   5. `policy.getIssuerPolicyVersion` / `policy.rollbackToVersion` **不存在**；
 *   6. `main().catch(console.error)` 让失败以退出码 0 结束。
 *
 * 现在：
 *   - 用 scripts/lib/ops.js 的 loadDeploymentRecord() 读取**真实**部署产物
 *     （apps/contracts/deployments/<network>-latest.json 优先），
 *     并用 contractAddress() 兼容「字符串」与「{ address }」两种形状；
 *   - 风险档案走 RiskRegistry.updateRiskProfile(addr, score, tier, tags, sanctioned)，
 *     读取走 getRiskProfile(addr) 的 5 元组；
 *   - 发行方策略走 setIssuerPolicy(addr, IssuerPolicy struct)，读回用
 *     公开映射 issuerPolicies(addr)（合约没有版本号/回滚接口）；
 *   - 任一步失败即以非零退出码结束。
 *
 * 用法:
 *   node scripts/e2e-sepolia.js
 *   DEPLOYMENT_FILE=<path> node scripts/e2e-sepolia.js
 */

const { getHre } = require('./lib/hardhat.cjs');
const { loadDeploymentRecord, contractAddress } = require('./lib/ops');

const RiskTier = { UNKNOWN: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

/**
 * 从部署产物里解析合约地址（兼容多种命名与两种地址形状）。
 * @param {object} contracts
 * @param {string[]} names 候选名称，按优先级排列
 * @returns {string}
 */
function resolveAddress(contracts, names) {
  for (const name of names) {
    const address = contractAddress(contracts, name);
    if (address) return address;
  }
  throw new Error(
    '部署产物里找不到合约: ' + names.join(' / ') +
    '\n请确认部署记录包含这些合约（可用 DEPLOYMENT_FILE 指定其它记录）。'
  );
}

async function main() {
  console.log('🧪 E2E Test (Sepolia)');

  const hre = await getHre();
  const { ethers } = hre;

  const [deployer] = await ethers.getSigners();
  console.log('   Deployer:', deployer.address);
  console.log('   Network: ', hre.network.name);

  const { file, record } = loadDeploymentRecord({ network: 'sepolia' });
  console.log('   部署记录:', file);
  const contracts = record.contracts;

  const stableCoinAddress = resolveAddress(contracts, ['CompliantStableCoin', 'TestUSD']);
  const registryAddress = resolveAddress(contracts, ['RiskRegistry']);
  const policyAddress = resolveAddress(contracts, ['PolicyEngine']);

  const fUSD = await ethers.getContractAt('CompliantStableCoin', stableCoinAddress);
  const registry = await ethers.getContractAt('RiskRegistry', registryAddress);
  const policy = await ethers.getContractAt('PolicyEngine', policyAddress);

  const decimals = await fUSD.decimals();
  const testAddr = '0x1234567890123456789012345678901234567890';

  // ========== 测试 1: mint ==========
  console.log('\n[1/5] Mint 1000 tokens...');
  const mintTx = await fUSD.mint(deployer.address, ethers.parseUnits('1000', decimals));
  await mintTx.wait();
  const balance = await fUSD.balanceOf(deployer.address);
  console.log('   ✅ Minted:', ethers.formatUnits(balance, decimals));

  // ========== 测试 2: 正常转账 ==========
  console.log('\n[2/5] Normal transfer...');
  const tx2 = await fUSD.transfer(testAddr, ethers.parseUnits('100', decimals));
  await tx2.wait();
  const bal2 = await fUSD.balanceOf(testAddr);
  console.log('   ✅ Transfer success:', ethers.formatUnits(bal2, decimals));

  // ========== 测试 3: 写入风险档案 ==========
  // [P1-8 Fix] RiskRegistry 没有 addTag；打标签用 updateRiskProfile(..., tags, ...)。
  console.log('\n[3/5] Mark test address as sanctioned...');
  const tagTx = await registry.updateRiskProfile(
    testAddr,
    95,
    RiskTier.CRITICAL,
    [ethers.encodeBytes32String('SANCTIONED')],
    true
  );
  await tagTx.wait();

  // getRiskProfile 返回 5 元组：(riskScore, tier, tags, lastUpdated, sanctioned)
  const [score, tier, tags, lastUpdated, sanctioned] = await registry.getRiskProfile(testAddr);
  console.log(`   ✅ riskScore=${score} tier=${tier} tags=${tags.length} sanctioned=${sanctioned}`);
  if (!sanctioned) {
    throw new Error('风险档案写入失败：sanctioned 仍为 false');
  }

  // ========== 测试 4: 制裁地址转账应被拦截 ==========
  console.log('\n[4/5] Transfer to sanctioned address (should fail)...');
  let blocked = false;
  try {
    const tx4 = await fUSD.transfer(testAddr, ethers.parseUnits('50', decimals));
    await tx4.wait();
    console.log('   ❌ 转账本应被拦截，但成功了');
  } catch (e) {
    blocked = true;
    console.log('   ✅ Blocked as expected:', String(e.message).slice(0, 120));
  }
  if (!blocked) {
    throw new Error('制裁地址的转账没有被拦截，合规链路异常');
  }

  // ========== 测试 5: 设置发行方策略 ==========
  // [P1-8 Fix] setIssuerPolicy(address, IssuerPolicy struct) —— struct 有 8 个字段；
  // 合约没有 getIssuerPolicyVersion / rollbackToVersion，读回用公开映射 issuerPolicies。
  console.log('\n[5/5] Set issuer policy...');
  const policyTx = await policy.setIssuerPolicy(deployer.address, {
    maxTxAmount: ethers.parseUnits('1000000', decimals),
    dailyLimit: ethers.parseUnits('500', decimals),
    allowMediumRisk: true,
    allowHighRisk: false,
    blockMixer: true,
    requireDestinationKYC: false,
    cooldownPeriod: 0,
    blockedTokens: [],
  });
  await policyTx.wait();

  const stored = await policy.issuerPolicies(deployer.address);
  console.log(`   ✅ Policy stored: maxTx=${stored.maxTxAmount} dailyLimit=${stored.dailyLimit}`);
  if (stored.dailyLimit !== ethers.parseUnits('500', decimals)) {
    throw new Error('发行方策略读回值与写入值不一致');
  }

  console.log('\n🎉 All E2E tests passed!');
}

main().catch((error) => {
  console.error('💥 E2E 测试失败:', error.message || error);
  process.exit(1);
});
