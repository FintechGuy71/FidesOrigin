'use strict';

/**
 * scripts/fix-ledger.js
 *
 * 诊断（默认，只读）/ 修复（需显式开启）合规钱包的账本不一致。
 *
 * [P1-6 Fix] 原实现是危险的：
 *   1. 调用**不存在**的 wallet.getFundStatus(token) —— 第一步就抛错；
 *   2. 所谓"补齐差额"其实是 token.transfer(walletAddress, topUpAmount)，
 *      用部署者自己的代币给钱包伪造余额；
 *   3. Step 5 把钱包**全部可用余额** transferToken 到 deployer.address，
 *      没有金额上限、没有 owner 校验、没有 dry-run ——
 *      一旦 ABI 被"修好"，它就会把用户资金转走。
 *
 * 现在：
 *   - 默认只做只读诊断，**不广播任何交易**；
 *   - 修复需要显式 --execute（或 ALLOW_LIVE_EXECUTION=1），并且：
 *       * 必须给出 --max-amount（金额上限，默认 0 = 不执行）；
 *       * 收款地址必须等于钱包 owner —— 合约 transferToken 是 onlyOwner，
 *         把钱转给部署者本身就是越权；
 *   - 本脚本**永远不会从钱包转出资金**，只做「部署者补足缺口」这一种方向的操作。
 *
 * 环境变量:
 *   WALLET_ADDRESS  合规钱包地址（必填）
 *   TOKEN_ADDRESS   代币地址（必填）
 *   VAULT_ADDRESS   隔离仓地址（可选，仅用于打印）
 *
 * 用法:
 *   node scripts/fix-ledger.js                                  # 只读诊断
 *   node scripts/fix-ledger.js --execute --max-amount 100        # 最多补 100 个代币单位
 */

const { getHre } = require('./lib/hardhat.cjs');
const { assertEvmAddress, argValue, executionAllowed } = require('./lib/ops');

const ERC20_ABI = [
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function transfer(address to, uint256 amount) returns (bool)',
];

async function main() {
  console.log('╔════════════════════════════════════════╗');
  console.log('║   Wallet Ledger Diagnostic / Repair     ║');
  console.log('╚════════════════════════════════════════╝\n');

  const hre = await getHre();
  const { ethers } = hre;

  const [deployer] = await ethers.getSigners();
  console.log('🔑 Deployer:', deployer.address);

  const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
  const tokenAddress = assertEvmAddress(process.env.TOKEN_ADDRESS, 'TOKEN_ADDRESS');
  console.log('   Wallet:', walletAddress);
  console.log('   Token: ', tokenAddress);

  const wallet = await ethers.getContractAt('CompliantSmartWallet', walletAddress);
  const token = new ethers.Contract(tokenAddress, ERC20_ABI, ethers.provider);

  const [balance, frozen, available, owner] = await Promise.all([
    token.balanceOf(walletAddress),
    wallet.frozenBalances(tokenAddress),
    wallet.availableBalances(tokenAddress),
    wallet.owner(),
  ]);
  const decimals = await token.decimals();
  const symbol = await token.symbol();
  const fmt = (v) => ethers.formatUnits(v, decimals);

  console.log('\n📋 当前状态');
  console.log(`   钱包实际余额: ${fmt(balance)} ${symbol}`);
  console.log(`   账本 frozen:   ${fmt(frozen)} ${symbol}`);
  console.log(`   账本 available:${fmt(available)} ${symbol}`);
  console.log(`   钱包 owner:    ${owner}`);

  // 缺口 = 账本声称已隔离、但钱包实际并没有持有的金额
  const gap = frozen > balance ? frozen - balance : 0n;
  const surplus = balance > frozen ? balance - frozen : 0n;

  console.log('\n📋 一致性检查');
  if (gap > 0n) {
    console.log(`   ❌ 账本缺口: frozen 比实际余额多 ${fmt(gap)} ${symbol}`);
  } else if (surplus > 0n) {
    console.log(`   ⚠️  余额盈余: 实际余额比 frozen 多 ${fmt(surplus)} ${symbol}（可能是直接转入未入账）`);
  } else {
    console.log('   ✅ 账本与实际余额一致');
  }

  // ========== 修复（默认不执行）==========
  const maxAmountRaw = argValue('--max-amount');
  const recipientRaw = argValue('--recipient');
  const maxAmount = maxAmountRaw !== undefined ? ethers.parseUnits(maxAmountRaw, decimals) : 0n;
  const recipient = recipientRaw ? assertEvmAddress(recipientRaw, '--recipient') : owner;

  console.log('\n🔧 修复参数');
  console.log(`   模式:       ${executionAllowed({ flag: '--execute', description: '向钱包补足账本缺口' }) ? '执行' : '只读（dry-run）'}`);
  console.log(`   金额上限:   ${fmt(maxAmount)} ${symbol}`);
  console.log(`   收款地址:   ${recipient}`);

  if (gap === 0n) {
    console.log('\n✅ 没有需要修复的缺口，无需任何转账。');
    return;
  }

  if (recipient.toLowerCase() !== owner.toLowerCase()) {
    console.error(
      '\n❌ 拒绝执行：--recipient 必须等于钱包 owner（' + owner + '）。' +
      '原脚本把钱包余额转给部署者是越权操作，已移除该行为。'
    );
    process.exitCode = 1;
    return;
  }

  if (maxAmount <= 0n) {
    console.error(
      '\n❌ 拒绝执行：必须显式给出 --max-amount（金额上限）。' +
      '本脚本默认只读，不会自行决定动用多少资金。'
    );
    process.exitCode = 1;
    return;
  }

  const allowed = executionAllowed({
    flag: '--execute',
    description: '从部署者账户向钱包补足账本缺口',
  });
  if (!allowed) {
    console.error('\n[dry-run] 未执行任何交易。');
    process.exitCode = 1;
    return;
  }

  const topUp = gap > maxAmount ? maxAmount : gap;
  console.log(`\n💸 补足缺口: ${fmt(topUp)} ${symbol}（部署者 → 钱包）`);
  const tx = await token.transfer(walletAddress, topUp);
  await tx.wait();
  console.log('   ✅ 已补足:', tx.hash);

  const newBalance = await token.balanceOf(walletAddress);
  console.log(`   新的钱包余额: ${fmt(newBalance)} ${symbol}`);
  const remaining = frozen > newBalance ? frozen - newBalance : 0n;
  if (remaining > 0n) {
    console.warn(`   ⚠️ 仍有缺口 ${fmt(remaining)} ${symbol}（受金额上限限制，可提高 --max-amount 继续）`);
  } else {
    console.log('   ✅ 账本缺口已补平');
  }
}

main().catch((error) => {
  console.error('💥 执行失败:', error);
  process.exit(1);
});
