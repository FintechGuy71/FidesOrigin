'use strict';

/**
 * scripts/deploy-full.js
 *
 * 从仓库根启动完整协议栈部署的**入口脚本**。
 *
 * [P1-7 Fix] 原实现根本无法运行，而且部署出来的是一堆不可用的合约：
 *   1. `const { ethers } = require("hardhat")` 把 hre 解构掉了，
 *      后面 `hre.network.name` 必然 ReferenceError —— 任何部署都没开始就崩；
 *   2. `RiskRegistry.deploy()` / `PolicyEngine.deploy(riskRegistryAddress)`
 *      直接部署实现合约，但两者的构造函数都调用了 _disableInitializers()，
 *      于是部署出来的代理永远处于 "contract is not initialized" 状态，
 *      后续 ORACLE_ROLE() / grantRole / updateRiskProfile 全部 revert；
 *   3. `CompliantSmartWallet.deploy(owner, engine)` 只传了 2 个参数，
 *      真实构造函数需要 5 个：(_owner, _complianceEngine, _fidesCompliance, _operator, _quarantineVault)；
 *   4. 整个文件是权威部署脚本 apps/contracts/scripts/deploy-full.js 的**过期副本**：
 *      权威版本已经是 v3.1.0（UUPS 代理 + Diamond 合规引擎 + 5 参钱包 + 完整角色接线），
 *      而这个副本还在部署已被 EIP-170 取代的 ComplianceEngine。
 *
 * 现在本脚本不再维护第二份部署实现，而是**委托**给权威脚本执行：
 *   - 单一事实来源，权威脚本修一次，本入口自动受益；
 *   - 部署产物写入 apps/contracts/deployments/<network>-latest.json，
 *     与 scripts/lib/ops.js 的 loadDeploymentRecord() 以及
 *     scripts/e2e-sepolia.js / scripts/verify-etherscan.js 读取的位置一致；
 *   - 退出码原样透传：部署失败即本脚本失败（不再是"打印错误却退出 0"）。
 *
 * 用法:
 *   node scripts/deploy-full.js                    # 默认网络（hardhat 本地）
 *   node scripts/deploy-full.js --network sepolia # 部署到 Sepolia
 *
 * 注意: 权威脚本对非本地链要求 CONFIRM_DEPLOY=<chainId> 显式确认，
 *       并只允许 chainId 31337（本地）/ 11155111（Sepolia）。
 */

const path = require('path');
const { spawnSync } = require('child_process');

const { REPO_ROOT } = require('./lib/deps');
const { argValue } = require('./lib/ops');

const CONTRACTS_DIR = path.join(REPO_ROOT, 'apps', 'contracts');
const AUTHORITATIVE_SCRIPT = path.join(CONTRACTS_DIR, 'scripts', 'deploy-full.js');

function main() {
  if (!require('fs').existsSync(AUTHORITATIVE_SCRIPT)) {
    throw new Error(
      '权威部署脚本不存在: ' + AUTHORITATIVE_SCRIPT +
      '\n本脚本只是入口，请直接运行 apps/contracts/scripts/deploy-full.js'
    );
  }

  const network = argValue('--network');
  const env = {
    ...process.env,
    // 让 hardhat 从任意工作目录都能找到 apps/contracts/hardhat.config.ts
    HARDHAT_CONFIG: process.env.HARDHAT_CONFIG || path.join(CONTRACTS_DIR, 'hardhat.config.ts'),
  };
  if (network) env.HARDHAT_NETWORK = network;

  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  FidesOrigin 完整协议栈部署（入口 → 权威脚本）');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  权威脚本:', AUTHORITATIVE_SCRIPT);
  console.log('  工作目录:', CONTRACTS_DIR);
  console.log('  目标网络:', network || env.HARDHAT_NETWORK || 'hardhat');
  console.log('  产物目录:', path.join(CONTRACTS_DIR, 'deployments'));
  console.log('═══════════════════════════════════════════════════════════════\n');

  const result = spawnSync(process.execPath, [AUTHORITATIVE_SCRIPT], {
    cwd: CONTRACTS_DIR,
    env,
    stdio: 'inherit',
  });

  if (result.error) {
    console.error('\n❌ 无法启动权威部署脚本:', result.error.message);
    process.exit(1);
  }
  if (result.signal) {
    console.error('\n❌ 权威部署脚本被信号终止:', result.signal);
    process.exit(1);
  }
  process.exit(result.status === null ? 1 : result.status);
}

try {
  main();
} catch (error) {
  console.error('💥 部署入口失败:', error.message);
  process.exit(1);
}
