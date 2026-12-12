'use strict';

/**
 * scripts/test-quarantine.js
 *
 * 隔离全流程手工测试：转入 → 隔离 → 核对记录 → 释放。
 *
 * [P1-10 Fix] 原实现调用了**不存在**的接口：
 *   - wallet.quarantineFunds(token, amount, reason)
 *     → 真实接口是 quarantineAssets(token, amount, reason)（onlyOperator）
 *       （quarantineFunds 是 QuarantineVault 上的 4 参版本，且只属于 vault）；
 *   - wallet.getFundStatus(token)
 *     → 钱包没有这个视图，用 frozenBalances(token) / availableBalances(token)；
 *   - vault.getRecordsByWallet(addr)
 *     → 真实接口是 getUserRecords(addr)（QuarantineVault.sol:746）；
 *   - wallet.releaseQuarantinedFunds(recordId)
 *     → 真实接口是 releaseQuarantinedAssets(token, amount, recordId)（onlyOperator）。
 *   加上 main().catch(console.error)（退出码 0），这些失败都不会反映在退出码上。
 *
 * 现在：全部换成真实接口，且任一步失败都以非零退出码结束。
 *
 * 环境变量:
 *   WALLET_ADDRESS  合规钱包地址（必填）
 *   TOKEN_ADDRESS   代币地址（必填）
 *   VAULT_ADDRESS   隔离仓地址（必填）
 */

const { getHre } = require('./lib/hardhat.cjs');
const { assertEvmAddress } = require('./lib/ops');

const ERC20_ABI = [
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function transfer(address to, uint256 amount) returns (bool)',
];

async function main() {
  console.log('╔════════════════════════════════════════╗');
  console.log('║   Quarantine Test - Full Flow          ║');
  console.log('╚════════════════════════════════════════╝\n');

  const hre = await getHre();
  const { ethers } = hre;

  const [deployer] = await ethers.getSigners();
  console.log('🔑 Tester:', deployer.address);

  const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
  const tokenAddress = assertEvmAddress(process.env.TOKEN_ADDRESS, 'TOKEN_ADDRESS');
  const vaultAddress = assertEvmAddress(process.env.VAULT_ADDRESS, 'VAULT_ADDRESS');
  console.log('   Wallet:', walletAddress);
  console.log('   Token: ', tokenAddress);
  console.log('   Vault: ', vaultAddress);

  const wallet = await ethers.getContractAt('CompliantSmartWallet', walletAddress);
  const vault = await ethers.getContractAt('QuarantineVault', vaultAddress);
  const token = new ethers.Contract(tokenAddress, ERC20_ABI, deployer);

  const decimals = await token.decimals();
  const symbol = await token.symbol();
  const fmt = (v) => ethers.formatUnits(v, decimals);

  // ========== Step 1: 基础检查 ==========
  console.log('\n📋 Step 1: Basic checks...');
  console.log(`   Deployer ${symbol}: ${fmt(await token.balanceOf(deployer.address))}`);
  console.log('   Wallet complianceEnabled:', await wallet.complianceEnabled());
  console.log('   Wallet autoQuarantineEnabled:', await wallet.autoQuarantineEnabled());

  const operator = await wallet.operator();
  console.log('   Wallet operator:', operator);
  if (operator.toLowerCase() !== deployer.address.toLowerCase()) {
    throw new Error(
      `当前签名者不是钱包的 operator（operator=${operator}），` +
      'quarantineAssets / releaseQuarantinedAssets 都是 onlyOperator，无法执行本测试。'
    );
  }

  // ========== Step 2: 转账到钱包 ==========
  console.log('\n💸 Step 2: Transferring tokens to wallet...');
  const transferAmount = ethers.parseUnits('10', decimals);
  const tx = await token.transfer(walletAddress, transferAmount);
  await tx.wait();
  console.log('   ✅ ERC20 transfer succeeded');

  const walletBalance = await token.balanceOf(walletAddress);
  console.log(`   Wallet ${symbol} balance: ${fmt(walletBalance)}`);

  // ========== Step 3: 触发隔离 ==========
  console.log('\n🔒 Step 3: Triggering quarantine...');
  // [P1-10 Fix] quarantineFunds → quarantineAssets
  if (walletBalance <= 0n) {
    throw new Error('钱包余额为 0，无法进行隔离测试');
  }
  const quarantineTx = await wallet.quarantineAssets(
    tokenAddress,
    walletBalance,
    'Test: quarantine after detection of sanctioned sender'
  );
  const receipt = await quarantineTx.wait();
  console.log('   ✅ Funds quarantined!');

  // 从事件里取 recordId（quarantineAssets 返回 bytes32）
  let recordId = null;
  for (const log of receipt.logs) {
    try {
      const parsed = wallet.interface.parseLog(log);
      if (parsed && parsed.name === 'AutoQuarantineTriggered') {
        recordId = parsed.args.recordId;
        break;
      }
    } catch (_e) { /* 不是本合约的事件，忽略 */ }
  }
  if (!recordId) {
    throw new Error('未能从事件中解析出隔离记录 ID');
  }
  console.log('   Record ID:', recordId);

  // ========== Step 4: 核对记录与账本 ==========
  console.log('\n✅ Step 4: Verifying quarantine...');
  const finalWalletBalance = await token.balanceOf(walletAddress);
  const vaultBalance = await token.balanceOf(vaultAddress);
  const frozen = await wallet.frozenBalances(tokenAddress);
  const available = await wallet.availableBalances(tokenAddress);
  console.log(`   Wallet ${symbol}: ${fmt(finalWalletBalance)}`);
  console.log(`   Vault  ${symbol}: ${fmt(vaultBalance)}`);
  console.log(`   账本: frozen=${fmt(frozen)} available=${fmt(available)}`);

  if (vaultBalance <= 0n) {
    throw new Error('隔离仓没有收到资金，隔离未生效');
  }
  console.log('\n🎉 QUARANTINE TEST PASSED!');

  // ========== Step 5: 检查隔离记录 ==========
  console.log('\n📋 Step 5: Checking quarantine records...');
  // [P1-10 Fix] getRecordsByWallet → getUserRecords
  const recordIds = await vault.getUserRecords(walletAddress);
  console.log('   Records count:', recordIds.length);
  for (const id of recordIds) {
    const r = await vault.getRecord(id);
    console.log(
      `   - ${id}: token=${r.token} amount=${fmt(r.amount)} released=${r.released}`
    );
  }

  // ========== Step 6: 释放隔离资金 ==========
  console.log('\n🔓 Step 6: Testing release...');
  if (recordIds.length > 0) {
    const id = recordIds[recordIds.length - 1];
    const record = await vault.getRecord(id);
    // [P1-10 Fix] releaseQuarantinedFunds(recordId) →
    //   releaseQuarantinedAssets(token, amount, recordId)
    const releaseTx = await wallet.releaseQuarantinedAssets(
      record.token,
      record.amount,
      id
    );
    await releaseTx.wait();
    console.log('   ✅ Funds released!');

    const afterWallet = await token.balanceOf(walletAddress);
    const afterVault = await token.balanceOf(vaultAddress);
    console.log(`   After release - Wallet: ${fmt(afterWallet)}, Vault: ${fmt(afterVault)}`);
  } else {
    console.log('   ⚠️ 没有可释放的记录');
  }

  console.log('\n═══════════════════════════════════════');
  console.log('🏁 Test complete!');
}

main().catch((error) => {
  console.error('💥 测试失败:', error.message || error);
  process.exit(1);
});
