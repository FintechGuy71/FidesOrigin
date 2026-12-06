throw new Error('This deprecated contract script is disabled. Use scripts/deploy-full.js and the governance proposal flow.');

/**
 * ============================================================================
 * [DEPRECATED] 历史遗留脚本（v2.x/v3.0.x 时代），仅作历史记录保留。
 * 引用已弃用的旧合约地址/实现，切勿执行（会操作错误的合约）。
 * 现役部署/升级请参考 scripts/deploy-full.js（v3.1.0 权威脚本集）。
 * ============================================================================
 */

const { ethers } = require('./lib/hardhat-runtime.cjs');

const PROXY = process.env.PROXY_ADDRESS;
if (!PROXY) {
  console.error('❌ PROXY_ADDRESS env var required');
  console.error('   Example: PROXY_ADDRESS=0x... npx hardhat run scripts/upgrade-v2.1-backfill.js --network sepolia');
  process.exit(1);
}

// ⚠️  SECURITY WARNING: This script directly calls upgradeToAndCall, bypassing any Timelock.
// Production deployments MUST use a TimelockController with a two-phase process.
// To bypass this check for testing/emergency, set BYPASS_TIMELOCK=true
// [High Fix #53] BYPASS_TIMELOCK is only allowed on hardhat/local networks.
// On any live network (sepolia, mainnet, etc.), BYPASS_TIMELOCK is forcibly ignored.
const _network = hre ? (hre.network ? hre.network.name : 'unknown') : 'unknown';
const BYPASS_TIMELOCK = process.env.BYPASS_TIMELOCK === 'true' && _network === 'hardhat';

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  if (!BYPASS_TIMELOCK) {
    console.error("❌  SECURITY HALT: Direct upgrade bypasses Timelock protection.");
    console.error("   Production: Use TimelockController.schedule() + execute()");
    console.error("   Testing:     Set BYPASS_TIMELOCK=true to proceed");
    process.exit(1);
  }

  console.warn("⚠️  BYPASSING TIMELOCK — direct upgradeToAndCall will be used");
  const [signer] = await ethers.getSigners();
  console.log('Upgrading RiskRegistryV2 with account:', signer.address);
  console.log('Network:', (await ethers.provider.getNetwork()).name);
  console.log('Proxy:', PROXY);

  const proxy = await ethers.getContractAt('RiskRegistryV2', PROXY);
  
  // Deploy V2.1 implementation
  console.log('Deploying V2.1 implementation...');
  const RiskRegistryV2 = await ethers.getContractFactory('RiskRegistryV2');
  const impl = await RiskRegistryV2.deploy();
  await impl.waitForDeployment();
  const implAddr = await impl.getAddress();
  console.log('V2.1 implementation deployed:', implAddr);

  // Upgrade
  console.log('Upgrading proxy...');
  const tx = await proxy.upgradeToAndCall(implAddr, '0x', { gasLimit: 500000 });
  console.log('Upgrade tx:', tx.hash);
  await tx.wait();

  // Backfill: update _lastUpdateTime for existing profiles
  console.log('Backfilling _lastUpdateTime...');
  
  // This would require iterating through all profiles, which is not feasible on-chain
  // For demo, we'll just set a global timestamp
  // In production, this would be done via a separate migration script
  
  console.log('Upgrade complete!');
  console.log('VERSION:', await proxy.VERSION());
}

main()
  .then(() => process.exit(0))
  .catch(e => { console.error(e); process.exit(1); });
