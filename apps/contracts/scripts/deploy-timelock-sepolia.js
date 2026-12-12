// 部署 FidesOriginTimelock 到 Sepolia + H-1 路径前置（操作员 + 提议启用紧急模式）
// 用法: pnpm exec hardhat run scripts/deploy-timelock-sepolia.js --network sepolia
const hre = require('./lib/hardhat-runtime.cjs');
const fs = require('fs');
const path = require('path');

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  const [deployer] = await hre.ethers.getSigners();
  console.log('deployer:', deployer.address);

  // [AUDIT FIX 2026-12-07] 旧代码不校验链，且把记录名写死为 sepolia-timelock.json，
  // 在别的链上跑会静默覆盖 verify-timelock-h1.js 消费的 Sepolia 记录。
  const network = await hre.ethers.provider.getNetwork();
  if (network.chainId !== 11155111n) {
    throw new Error(`Refusing to deploy the timelock on chainId=${network.chainId}; expected 11155111 (Sepolia).`);
  }
  const networkName = network.name === 'unknown' ? 'sepolia' : network.name;
  console.log('balance:', hre.ethers.formatEther(await hre.ethers.provider.getBalance(deployer.address)), 'ETH');

  const FidesOriginTimelock = await hre.ethers.getContractFactory('FidesOriginTimelock');
  // proposers/executors/admin 均为部署者（测试网单签；主网规划为多签）
  const tl = await FidesOriginTimelock.deploy([deployer.address], [deployer.address], deployer.address);
  await tl.waitForDeployment();
  const addr = await tl.getAddress();
  const deployTx = tl.deploymentTransaction();
  console.log('FidesOriginTimelock deployed:', addr);
  console.log('deploy tx:', deployTx.hash);

  // H-1 路径前置：注册紧急操作员 + 提议启用紧急模式（4h 后可执行切换）
  // [AUDIT FIX 2026-12-07] 两个调用都不可重复：addEmergencyOperator 在已注册时 revert
  // EmergencyOperatorAlreadySet，proposeEnableEmergencyMode 在已有 pending 提案时 revert
  // PendingModeChangeActive。先读状态再决定是否发交易，避免「合约已部署、配置半途失败」。
  const alreadyOperator = await tl.isEmergencyOperator(deployer.address);
  if (alreadyOperator) {
    console.log('addEmergencyOperator: already registered, skipped');
  } else {
    const t1 = await tl.addEmergencyOperator(deployer.address); await t1.wait();
    console.log('addEmergencyOperator:', t1.hash);
  }

  const pendingTs = await tl.emergencyModeChangeTimestamp();
  if (pendingTs !== 0n) {
    console.log('proposeEnableEmergencyMode: a mode change is already pending, skipped');
  } else {
    const t2 = await tl.proposeEnableEmergencyMode(); await t2.wait();
    console.log('proposeEnableEmergencyMode:', t2.hash);
  }
  const ts = await tl.emergencyModeChangeTimestamp();
  console.log('emergency mode executable at:', new Date(Number(ts) * 1000).toISOString());

  // 记录到本地部署文件（gitignore）
  const deploymentsDir = path.join(__dirname, '..', 'deployments');
  if (!fs.existsSync(deploymentsDir)) fs.mkdirSync(deploymentsDir, { recursive: true });
  const p = path.join(deploymentsDir, `${networkName}-timelock.json`);
  fs.writeFileSync(p, JSON.stringify({
    version: 'v3.1.0', contract: 'FidesOriginTimelock', address: addr,
    deployTx: deployTx.hash, deployer: deployer.address,
    proposers: [deployer.address], executors: [deployer.address], admin: deployer.address,
    emergencyModeExecutableAt: Number(ts), timestamp: new Date().toISOString(),
  }, null, 2));
  console.log('record saved:', p);
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
