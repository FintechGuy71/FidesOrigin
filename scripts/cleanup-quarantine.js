'use strict';

/**
 * scripts/cleanup-quarantine.js
 *
 * 巡检并清理 QuarantineVault 的隔离状态，同时核对钱包账本。
 *
 * [P1-1 Fix] 原实现的问题：
 *   1. 调用不存在的 vault.getAllRecords(0, 100)；
 *   2. 调用不存在的 wallet.releaseQuarantinedFunds(recordId)
 *      （钱包真实接口是 releaseQuarantinedAssets(token, amount, recordId)）；
 *   3. 兜底路径调用 vault.release(recordId, walletAddress) —— 合约要求 to == address(0)，
 *      且 walletAddress 默认是**零地址**，即使能跑通也会把资金打到零地址；
 *   4. main().catch(console.error) 让失败以退出码 0 结束。
 *
 * 现在：
 *   - 用真实接口 getRecordIdsPaginated + getRecord 枚举；
 *   - 钱包创建的记录走 wallet.releaseQuarantinedAssets（同步钱包账本），
 *     其余记录走 vault.releaseFunds（退给 originalOwner）；
 *   - 地址预检：必须是合法且非零的 EVM 地址；
 *   - 只做核对与释放，**不转移任何资金**（原实现的"手工同步"注释同样没有对应实现）。
 *
 * 环境变量:
 *   WALLET_ADDRESS  合规钱包地址（必填）
 *   VAULT_ADDRESS   隔离仓地址（**必填**：本脚本会释放资金，不回退到注册表默认值；
 *                   落在 deprecated 段的地址会被拒绝，除非显式设置 ALLOW_DEPRECATED_ADDRESS=1）
 *   TOKEN_ADDRESS   代币地址（必填，用于账本核对）
 */

const { getHre } = require('./lib/hardhat.cjs');
const {
  assertEvmAddress,
  assertExpectedChain,
  assertContractCode,
  assertContractSelectors,
  resolveRegistryAddress,
} = require('./lib/ops');

const PAGE_SIZE = 100;
// [P1 Fix 2026-12-10] 隔离仓地址改由权威注册表解析。下面这些函数是本脚本真正调用的：
// 旧代合约缺少其中任何一个时调用会以空 revert data 失败，这里提前 fail-loud。
const REQUIRED_VAULT_FUNCTIONS = [
  'getRecordCount()',
  'getRecordIdsPaginated(uint256,uint256)',
  'getRecord(bytes32)',
  'releaseFunds(bytes32)',
];

const ERC20_ABI = [
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
];

async function listRecords(vault) {
  const total = Number(await vault.getRecordCount());
  const out = [];
  for (let offset = 0; offset < total; offset += PAGE_SIZE) {
    const ids = await vault.getRecordIdsPaginated(offset, PAGE_SIZE);
    for (const id of ids) {
      out.push({ id, record: await vault.getRecord(id) });
    }
  }
  return out;
}

async function main() {
  console.log('╔════════════════════════════════════════╗');
  console.log('║   Cleaning Up Quarantine State         ║');
  console.log('╚════════════════════════════════════════╝\n');

  const hre = await getHre();
  const { ethers } = hre;

  // [P2 Fix] 拒绝在非预期链上执行任何写操作（默认 Sepolia，可用 EXPECTED_CHAIN_ID 覆盖）
  await assertExpectedChain(ethers.provider);

  const [deployer] = await ethers.getSigners();
  console.log('🔑 Cleaner:', deployer.address);

  const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
  // [P1 Fix 2026-12-10] 地址改由权威注册表解析；deprecated 段的地址一律拒绝。
  const vaultRef = resolveRegistryAddress('QuarantineVault', { env: 'VAULT_ADDRESS', required: true });
  const vaultAddress = vaultRef.address;
  const tokenAddress = assertEvmAddress(process.env.TOKEN_ADDRESS, 'TOKEN_ADDRESS');
  await assertContractCode(ethers.provider, walletAddress, 'CompliantSmartWallet');
  await assertContractSelectors(ethers.provider, vaultAddress, REQUIRED_VAULT_FUNCTIONS, 'QuarantineVault');
  console.log('   Wallet:', walletAddress);
  console.log('   Vault: ', vaultAddress, '(' + vaultRef.source + ')');
  console.log('   Token: ', tokenAddress);

  const wallet = await ethers.getContractAt('CompliantSmartWallet', walletAddress);
  const vault = await ethers.getContractAt('QuarantineVault', vaultAddress);
  const token = new ethers.Contract(tokenAddress, ERC20_ABI, ethers.provider);

  // ========== Step 1: 当前状态 ==========
  console.log('\n📋 Step 1: Current state...');
  const [walletBalance, vaultBalance, frozen, available, recordCount] = await Promise.all([
    token.balanceOf(walletAddress),
    token.balanceOf(vaultAddress),
    wallet.frozenBalances(tokenAddress),
    wallet.availableBalances(tokenAddress),
    vault.getRecordCount(),
  ]);
  const decimals = await token.decimals();
  const symbol = await token.symbol();

  console.log(`   Wallet ${symbol}: ${ethers.formatUnits(walletBalance, decimals)}`);
  console.log(`   Vault  ${symbol}: ${ethers.formatUnits(vaultBalance, decimals)}`);
  console.log(`   钱包账本: frozen=${frozen} available=${available}`);
  console.log('   Vault 记录数:', recordCount.toString());

  const records = await listRecords(vault);
  if (records.length === 0) {
    console.log('\n✅ 没有隔离记录，无需清理。');
    return;
  }

  // ========== Step 2: 列出记录 ==========
  console.log('\n📋 Step 2: Records...');
  for (const { id, record } of records) {
    console.log(
      `   [${id}] owner=${record.originalOwner} token=${record.token} ` +
      `amount=${ethers.formatUnits(record.amount, decimals)} released=${record.released}`
    );
  }

  // ========== Step 3: 释放未释放的记录 ==========
  console.log('\n🔓 Step 3: Releasing pending records...');
  let released = 0;
  let failed = 0;

  for (const { id: recordId, record } of records) {
    if (record.released || record.amount === 0n) continue;

    try {
      if (record.originalOwner.toLowerCase() === walletAddress.toLowerCase()) {
        const tx = await wallet.releaseQuarantinedAssets(record.token, record.amount, recordId);
        await tx.wait();
        console.log(`   ✅ ${recordId} 已通过钱包释放`);
      } else {
        const tx = await vault.releaseFunds(recordId);
        await tx.wait();
        console.log(`   ✅ ${recordId} 已通过 vault 释放给 ${record.originalOwner}`);
      }
      released++;
    } catch (e) {
      failed++;
      console.error(`   ❌ ${recordId} 释放失败: ${String(e.message).slice(0, 160)}`);
    }
  }

  console.log(`\n   已释放 ${released} 条，失败 ${failed} 条。`);

  // ========== Step 4: 清理后核对 ==========
  console.log('\n✅ Step 4: Verification...');
  const [finalWallet, finalVault, finalFrozen, finalAvailable] = await Promise.all([
    token.balanceOf(walletAddress),
    token.balanceOf(vaultAddress),
    wallet.frozenBalances(tokenAddress),
    wallet.availableBalances(tokenAddress),
  ]);
  console.log(`   Wallet ${symbol}: ${ethers.formatUnits(finalWallet, decimals)}`);
  console.log(`   Vault  ${symbol}: ${ethers.formatUnits(finalVault, decimals)}`);
  console.log(`   钱包账本: frozen=${finalFrozen} available=${finalAvailable}`);

  if (finalVault === 0n) {
    console.log('\n🎉 Vault 已清空。');
  } else {
    console.log('\n⚠️ Vault 仍有余额，可能存在未释放的记录。');
  }

  if (finalFrozen > 0n && finalVault === 0n) {
    console.log(
      '\n⚠️ 账本不一致：钱包仍记录 frozen>0，但 vault 已空。' +
      '这通常来自失败的隔离尝试；本脚本不转账、不改账本，' +
      '需要钱包 owner 自行核对后处理。'
    );
  }

  console.log('\n═══════════════════════════════════════');
  if (failed > 0) {
    console.error(`❌ 有 ${failed} 条记录未能释放`);
    process.exitCode = 1;
  } else {
    console.log('🏁 Cleanup complete!');
  }
}

main().catch((error) => {
  console.error('💥 执行失败:', error);
  process.exit(1);
});
