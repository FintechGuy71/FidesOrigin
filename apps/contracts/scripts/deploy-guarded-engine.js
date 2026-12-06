throw new Error('This deprecated contract script is disabled. Use scripts/deploy-full.js and the governance proposal flow.');

/**
 * ============================================================================
 * [DEPRECATED] 历史遗留脚本（v2.x/v3.0.x 时代），仅作历史记录保留。
 * 引用已弃用的旧合约地址/实现，切勿执行（会操作错误的合约）。
 * 现役部署/升级请参考 scripts/deploy-full.js（v3.1.0 权威脚本集）。
 * ============================================================================
 */

const hre = require('./lib/hardhat-runtime.cjs');

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  const [deployer] = await hre.ethers.getSigners();
  console.log("Deploying GuardedComplianceEngine with:", deployer.address);

  // Sepolia addresses
  const GUARD_ADDRESS = "0x57DfE2509E41AD44A20619bBB46594C455cdB8B6";
  const FALLBACK_ENGINE = "0x9303Df978467839B881b67Ad6C77756D00658A5A"; // DiamondComplianceEngine

  const GuardedEngine = await hre.ethers.getContractFactory("GuardedComplianceEngine");
  const engine = await GuardedEngine.deploy(GUARD_ADDRESS, FALLBACK_ENGINE);
  await engine.waitForDeployment();

  const address = await engine.getAddress();
  console.log("GuardedComplianceEngine deployed to:", address);

  // Verify on Etherscan (optional)
  console.log("To verify: npx hardhat verify --network sepolia", address, GUARD_ADDRESS, FALLBACK_ENGINE);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
