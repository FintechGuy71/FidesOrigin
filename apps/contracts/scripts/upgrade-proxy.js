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
  console.error('   Example: PROXY_ADDRESS=0x... npx hardhat run scripts/upgrade-proxy.js --network sepolia');
  process.exit(1);
}
const V2_IMPL = process.env.V2_IMPL;
if (!V2_IMPL) {
  console.error('❌ V2_IMPL env var required');
  console.error('   Example: V2_IMPL=0x... npx hardhat run scripts/upgrade-proxy.js --network sepolia');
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
  const [deployer] = await ethers.getSigners();
  console.log('Upgrading with:', deployer.address);
  console.log('Balance:', ethers.formatEther(await ethers.provider.getBalance(deployer.address)), 'ETH');

  // Step 1: Upgrade proxy to V2
  console.log('\n=== Step 1: Upgrade Proxy ===');
  const proxyAbi = ['function upgradeToAndCall(address impl, bytes data) external', 'function getImplementation() view returns (address)'];
  const proxy = new ethers.Contract(PROXY, proxyAbi, deployer);

  // Try to get current implementation
  try {
    const adminAbi = ['function getImplementation() view returns (address)'];
    const admin = new ethers.Contract(PROXY, adminAbi, ethers.provider);
    const current = await admin.getImplementation();
    console.log('Current implementation:', current);
  } catch (e) {
    console.log('Cannot read current implementation (proxy may not have this selector)');
  }

  console.log('Upgrading to V2 implementation:', V2_IMPL);
  const tx = await proxy.upgradeToAndCall(V2_IMPL, '0x', { gasLimit: 500000 });
  console.log('Upgrade tx hash:', tx.hash);
  const receipt = await tx.wait();
  console.log('Upgrade confirmed! Block:', receipt.blockNumber, 'Gas:', receipt.gasUsed.toString());

  // Step 2: Initialize V2
  console.log('\n=== Step 2: Initialize V2 ===');
  const v2Abi = [
    'function initializeV2() external',
    'function VERSION() view returns (string)',
    'function totalProfiles() view returns (uint256)',
    'function totalSanctioned() view returns (uint256)',
    'function lastGlobalUpdate() view returns (uint256)',
    'function chainId() view returns (uint256)',
    'function isSanctioned(address) view returns (bool)',
  ];
  const v2 = new ethers.Contract(PROXY, v2Abi, deployer);

  const initTx = await v2.initializeV2({ gasLimit: 300000 });
  console.log('Initialize tx hash:', initTx.hash);
  await initTx.wait();
  console.log('V2 initialized!');

  // Step 3: Verify
  console.log('\n=== Step 3: Verify ===');
  console.log('VERSION:', await v2.VERSION());
  console.log('chainId:', (await v2.chainId()).toString());
  console.log('totalProfiles:', (await v2.totalProfiles()).toString());
  console.log('totalSanctioned:', (await v2.totalSanctioned()).toString());

  // Test isSanctioned on a known OFAC address
  const ofacAddr = process.env.TEST_ADDRESS;
  try {
    const sanctioned = await v2.isSanctioned(ofacAddr);
    console.log(`isSanctioned(${ofacAddr}):`, sanctioned);
  } catch (e) {
    console.log('isSanctioned check failed:', e.message);
  }

  console.log('\n✅ V2 Upgrade Complete!');
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
