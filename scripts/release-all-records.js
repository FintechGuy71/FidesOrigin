'use strict';

/**
 * scripts/release-all-records.js
 *
 * 释放 QuarantineVault 中所有未释放的隔离记录。
 *
 * [P1-1 Fix] 原实现有三个致命问题：
 *   1. 调用了**不存在**的 vault.getAllRecords(0, 100) —— 读取阶段就抛错，什么也没做；
 *   2. 调用 vault.release(recordId, originalOwner) —— 合约要求 to == address(0)
 *      （QuarantineVault.sol:192 "Use releaseFunds for owner return"），
 *      传非零地址**必然 revert**；
 *   3. WALLET_ADDRESS 默认值是零地址，兜底路径可能把资金打到零地址；
 *      并且 main().catch(console.error) 让失败以退出码 0 结束 —— 报喜不报忧。
 *
 * 现在的正确释放路径：
 *   - 由钱包创建的记录（record.originalOwner == 钱包地址）：
 *     wallet.releaseQuarantinedAssets(token, amount, recordId)
 *     —— 钱包内部调用 vault.releaseFunds 并同步 frozenBalances/availableBalances，
 *        直接调 vault.releaseFunds 会让钱包账本与 vault 余额长期不一致；
 *   - 直接建在 vault 上的记录：vault.releaseFunds(recordId)（RELEASE_ROLE，退给 originalOwner）。
 *
 * 环境变量:
 *   WALLET_ADDRESS  合规钱包地址（必填）
 *   VAULT_ADDRESS   隔离仓地址（**必填**：本脚本会释放资金，不回退到注册表默认值；
 *                   落在 deprecated 段的地址会被拒绝，除非显式设置 ALLOW_DEPRECATED_ADDRESS=1）
 *   TOKEN_ADDRESS   可选，仅用于打印余额核对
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

/**
 * 枚举 vault 中的全部记录（含已释放的）。
 * @param {object} vault
 * @returns {Promise<Array<{id: string, record: object}>>}
 */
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
  console.log('║   Releasing All Vault Records          ║');
  console.log('╚════════════════════════════════════════╝\n');

  const hre = await getHre();
  const { ethers } = hre;

  // [P2 Fix] 拒绝在非预期链上执行任何写操作（默认 Sepolia，可用 EXPECTED_CHAIN_ID 覆盖）
  await assertExpectedChain(ethers.provider);

  const [deployer] = await ethers.getSigners();
  console.log('🔑 Releaser:', deployer.address);

  // 预检：地址必须是合法且非零的 EVM 地址
  const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
  // [P1 Fix 2026-12-10] 地址改由权威注册表解析；deprecated 段的地址一律拒绝。
  const vaultRef = resolveRegistryAddress('QuarantineVault', { env: 'VAULT_ADDRESS', required: true });
  const vaultAddress = vaultRef.address;
  await assertContractCode(ethers.provider, walletAddress, 'CompliantSmartWallet');
  await assertContractSelectors(ethers.provider, vaultAddress, REQUIRED_VAULT_FUNCTIONS, 'QuarantineVault');
  console.log('   Wallet:', walletAddress);
  console.log('   Vault: ', vaultAddress, '(' + vaultRef.source + ')');

  const wallet = await ethers.getContractAt('CompliantSmartWallet', walletAddress);
  const vault = await ethers.getContractAt('QuarantineVault', vaultAddress);

  const releaseRole = await vault.RELEASE_ROLE();
  if (!(await vault.hasRole(releaseRole, deployer.address))) {
    console.warn(
      '⚠️  当前签名者没有 vault 的 RELEASE_ROLE：只能释放走钱包 operator 权限的记录，' +
      '其余记录会失败（需要用有 RELEASE_ROLE 的密钥重跑）。'
    );
  }

  const records = await listRecords(vault);
  console.log('\n📋 总记录数:', records.length);

  let released = 0;
  let alreadyReleased = 0;
  let failed = 0;

  for (const { id: recordId, record } of records) {
    if (record.released) {
      alreadyReleased++;
      continue;
    }
    if (record.amount === 0n) {
      alreadyReleased++;
      continue;
    }

    const owner = record.originalOwner;
    console.log(
      `\n[记录] ${recordId}\n   原始归属: ${owner}\n   代币: ${record.token}\n   金额: ${record.amount}`
    );

    try {
      if (owner.toLowerCase() === walletAddress.toLowerCase()) {
        // 钱包创建的记录：必须经由钱包释放，否则钱包的 frozen/available 账本会失真
        const tx = await wallet.releaseQuarantinedAssets(record.token, record.amount, recordId);
        await tx.wait();
        console.log('   ✅ 已通过钱包释放（账本同步）');
      } else {
        // 直接建在 vault 上的记录：releaseFunds 退给 originalOwner
        const tx = await vault.releaseFunds(recordId);
        await tx.wait();
        console.log(`   ✅ 已通过 vault 释放给 ${owner}`);
      }
      released++;
    } catch (e) {
      failed++;
      console.error('   ❌ 释放失败:', String(e.message).slice(0, 160));
    }
  }

  console.log('\n═══════════════════════════════════════');
  console.log(`已释放: ${released} | 已释放/空记录跳过: ${alreadyReleased} | 失败: ${failed}`);

  // 余额核对（可选）
  const tokenAddress = process.env.TOKEN_ADDRESS;
  if (tokenAddress) {
    const token = new ethers.Contract(tokenAddress, ERC20_ABI, ethers.provider);
    const [vaultBalance, walletBalance, frozen, available] = await Promise.all([
      token.balanceOf(vaultAddress),
      token.balanceOf(walletAddress),
      wallet.frozenBalances(tokenAddress),
      wallet.availableBalances(tokenAddress),
    ]);
    const decimals = await token.decimals();
    console.log(`   Vault 余额: ${ethers.formatUnits(vaultBalance, decimals)}`);
    console.log(`   Wallet 余额: ${ethers.formatUnits(walletBalance, decimals)}`);
    console.log(`   钱包账本: frozen=${frozen} available=${available}`);
  }

  console.log('═══════════════════════════════════════');
  if (failed > 0) {
    console.error(`❌ 有 ${failed} 条记录未能释放`);
    process.exitCode = 1;
  } else {
    console.log('🏁 Done!');
  }
}

main().catch((error) => {
  console.error('💥 执行失败:', error);
  process.exit(1);
});
