'use strict';

/**
 * scripts/fix-wallet-config.js
 *
 * 修正已部署合规钱包的配置。
 *
 * [P1-10 Fix] 原实现调用了钱包上**不存在**的函数：
 *   - wallet.toggleCompliance(false)  → 真实接口是 setComplianceEnabled(bool)
 *     （CompliantSmartWalletBase.sol:740）
 *   - wallet.setFidesCompliance(addr) → 钱包**没有**这个函数：
 *     fidesCompliance 是构造参数决定的 public 状态变量，部署后不可更改；
 *     钱包只支持 proposeEngineChange + executeEngineChange（带时间锁）来更换
 *     complianceEngine，那是另一个字段。
 *   再叠加 main().catch(console.error)（退出码 0），脚本在第一个调用就失败，
 *   操作者却看到"进程正常结束"。
 *
 * 现在：
 *   - 使用真实的 setComplianceEnabled(bool)；
 *   - 对 fidesCompliance 只做读取与核对，发现与预期不一致时**明确报错**并给出
 *     正确处置建议（重新部署钱包），而不是调用一个不存在的函数；
 *   - 任何失败都以非零退出码结束。
 *
 * 环境变量:
 *   WALLET_ADDRESS    合规钱包地址（必填）
 *   FIDES_COMPLIANCE  期望的 FidesCompliance 地址（可选，用于核对）
 *   DISABLE_COMPLIANCE  设为 1 时把 complianceEnabled 置为 false（默认不动）
 */

const { getHre } = require('./lib/hardhat.cjs');
const { assertEvmAddress } = require('./lib/ops');

async function main() {
  console.log('🔧 Fixing CompliantSmartWallet configuration...');

  const hre = await getHre();
  const { ethers } = hre;

  const [deployer] = await ethers.getSigners();
  console.log('   Deployer:', deployer.address);

  const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
  const expectedFides = process.env.FIDES_COMPLIANCE
    ? assertEvmAddress(process.env.FIDES_COMPLIANCE, 'FIDES_COMPLIANCE')
    : undefined;

  const wallet = await ethers.getContractAt('CompliantSmartWallet', walletAddress);
  console.log('   Wallet:  ', walletAddress);

  // ========== 1. 合规开关 ==========
  // [P1-10 Fix] toggleCompliance → setComplianceEnabled
  console.log('\n1. Compliance switch...');
  const currentEnabled = await wallet.complianceEnabled();
  console.log(`   当前 complianceEnabled=${currentEnabled}`);

  const shouldDisable = process.env.DISABLE_COMPLIANCE === '1';
  if (shouldDisable && currentEnabled) {
    const tx = await wallet.setComplianceEnabled(false);
    await tx.wait();
    console.log('   ✅ complianceEnabled 已置为 false');
  } else if (!shouldDisable) {
    console.log('   ℹ️  未设置 DISABLE_COMPLIANCE=1，保持当前值不变');
  }

  // ========== 2. 核对 fidesCompliance ==========
  // [P1-10 Fix] 钱包没有 setFidesCompliance —— fidesCompliance 由构造参数决定，
  // 部署后无法修改。这里只做核对并在不一致时给出可执行的处置建议。
  console.log('\n2. Checking fidesCompliance...');
  const currentFides = await wallet.fidesCompliance();
  console.log('   当前 fidesCompliance:', currentFides);
  if (expectedFides) {
    console.log('   期望 fidesCompliance:', expectedFides);
  }

  let mismatch = false;
  if (expectedFides && currentFides.toLowerCase() !== expectedFides.toLowerCase()) {
    mismatch = true;
    console.error('   ❌ fidesCompliance 与预期不一致。');
    console.error(
      '      钱包的 fidesCompliance 是构造参数（CompliantSmartWalletBase.sol:38），' +
      '部署后无法修改：合约没有 setFidesCompliance 接口。'
    );
    console.error('      处置方式：用正确的 _fidesCompliance 参数重新部署钱包，');
    console.error('                或改用 wallet.proposeEngineChange + executeEngineChange 更换 complianceEngine。');
  } else {
    console.log('   ✅ fidesCompliance 核对通过');
  }

  // ========== 3. 验证 ==========
  console.log('\n3. Verification...');
  const newEnabled = await wallet.complianceEnabled();
  console.log('   complianceEnabled:', newEnabled);
  console.log('   fidesCompliance:  ', await wallet.fidesCompliance());

  if (mismatch) {
    process.exitCode = 1;
    console.error('\n❌ 未完成：fidesCompliance 无法按脚本修改，需重新部署钱包。');
    return;
  }
  console.log('\n✅ Fix complete!');
}

main().catch((error) => {
  console.error('💥 执行失败:', error.message || error);
  process.exit(1);
});
