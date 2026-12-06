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
  console.log("Upgrading FidesCompliance with Guard support:", deployer.address);

  // Sepolia existing addresses
  const FIDES_COMPLIANCE_PROXY = "0x1176db6ECa38AA9C4d153Ae4d21C3972c6335707";
  const GUARD_ADDRESS = "0x57DfE2509E41AD44A20619bBB46594C455cdB8B6";

  // Deploy new implementation
  const FidesCompliance = await hre.ethers.getContractFactory("FidesCompliance");
  const newImpl = await FidesCompliance.deploy();
  await newImpl.waitForDeployment();
  console.log("New implementation:", await newImpl.getAddress());

  // Upgrade proxy
  const proxy = await hre.ethers.getContractAt("FidesCompliance", FIDES_COMPLIANCE_PROXY);
  
  // Check if deployer has ADMIN_ROLE
  const hasRole = await proxy.hasRole(await proxy.ADMIN_ROLE(), deployer.address);
  console.log("Has ADMIN_ROLE:", hasRole);

  if (hasRole) {
    // Propose upgrade
    await proxy.proposeUpgrade(await newImpl.getAddress());
    console.log("Upgrade proposed. Waiting 48 hours...");
    
    // Note: In production, wait 48 hours then call executeUpgrade()
    // For testing, we can skip if using a test timelock
  } else {
    console.log("Deployer does not have ADMIN_ROLE. Cannot upgrade.");
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
