'use strict';

/**
 * scripts/configure-quarantine.js
 *
 * 配置已部署合约的隔离相关权限与开关。
 *
 * [P1-10 Fix] 原实现的问题：
 *   1. wallet.toggleAutoQuarantine(true, { nonce }) —— 钱包上的真实接口是
 *      setAutoQuarantineEnabled(bool)（CompliantSmartWalletBase.sol:744），
 *      而且没有 toggle 语义、也不接受 nonce 参数；
 *   2. vault.OPERATOR_ROLE() —— QuarantineVault 只有
 *      QUARANTINE_ROLE / AUDITOR_ROLE / RELEASE_ROLE / EMERGENCY_ROLE
 *      （QuarantineVault.sol:18-22），**没有** OPERATOR_ROLE，
 *      调用必然 revert；
 *   3. 上述失败被 try/catch 吞掉，只打印 warning，脚本仍以退出码 0 结束，
 *      操作者看到"✅ Configuration complete!"，实际什么都没配。
 *
 * 现在：
 *   - 使用真实的 setAutoQuarantineEnabled(bool)；
 *   - 授予 QuarantineVault 上真实存在的角色
 *     （钱包需要 QUARANTINE_ROLE 才能创建隔离记录；
 *      运维/操作方需要 RELEASE_ROLE 才能释放记录）；
 *   - 任何一步失败都以非零退出码结束。
 *
 * 环境变量:
 *   WALLET_ADDRESS   合规钱包地址（必填）
 *   VAULT_ADDRESS    隔离仓地址（必填）
 */

const { getHre } = require('./lib/hardhat.cjs');
const { assertEvmAddress } = require('./lib/ops');

async function main() {
  console.log('⚙️ Configuring deployed contracts...\n');

  const hre = await getHre();
  const { ethers } = hre;

  const [deployer] = await ethers.getSigners();
  console.log('   Deployer:', deployer.address);

  const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
  const vaultAddress = assertEvmAddress(process.env.VAULT_ADDRESS, 'VAULT_ADDRESS');
  console.log('   Wallet:  ', walletAddress);
  console.log('   Vault:   ', vaultAddress);

  const wallet = await ethers.getContractAt('CompliantSmartWallet', walletAddress);
  const vault = await ethers.getContractAt('QuarantineVault', vaultAddress);

  const failures = [];

  // ========== 1. 开启自动隔离 ==========
  // [P1-10 Fix] toggleAutoQuarantine → setAutoQuarantineEnabled
  console.log('\n1. Enabling auto-quarantine...');
  try {
    if (!(await wallet.autoQuarantineEnabled())) {
      const tx1 = await wallet.setAutoQuarantineEnabled(true);
      await tx1.wait();
      console.log('   ✅ Auto-quarantine enabled');
    } else {
      console.log('   ℹ️  Auto-quarantine 已处于启用状态');
    }
  } catch (e) {
    failures.push(`setAutoQuarantineEnabled: ${String(e.message).slice(0, 160)}`);
    console.error('   ❌ 开启自动隔离失败:', String(e.message).slice(0, 160));
  }

  // ========== 2. 授予隔离仓角色 ==========
  // [P1-10 Fix] QuarantineVault 没有 OPERATOR_ROLE；用真实存在的角色。
  console.log('\n2. Granting roles on QuarantineVault...');
  const grants = [
    { role: 'QUARANTINE_ROLE', account: walletAddress, why: '钱包创建隔离记录' },
    { role: 'RELEASE_ROLE', account: deployer.address, why: '运维释放隔离记录' },
  ];

  for (const grant of grants) {
    try {
      const roleValue = await vault[grant.role]();
      const already = await vault.hasRole(roleValue, grant.account);
      if (already) {
        console.log(`   ℹ️  ${grant.role} 已授予 ${grant.account}`);
        continue;
      }
      const tx = await vault.grantRole(roleValue, grant.account);
      await tx.wait();
      console.log(`   ✅ ${grant.role} → ${grant.account} (${grant.why})`);
    } catch (e) {
      failures.push(`${grant.role}: ${String(e.message).slice(0, 160)}`);
      console.error(`   ❌ 授予 ${grant.role} 失败:`, String(e.message).slice(0, 160));
    }
  }

  console.log('\n📝 Update .env:');
  console.log(`   WALLET_LIST=${walletAddress}`);

  if (failures.length > 0) {
    console.error(`\n❌ 有 ${failures.length} 项配置失败:`);
    for (const f of failures) console.error('   - ' + f);
    process.exit(1);
  }
  console.log('\n✅ Configuration complete!');
}

main().catch((error) => {
  console.error('💥 执行失败:', error.message || error);
  process.exit(1);
});
