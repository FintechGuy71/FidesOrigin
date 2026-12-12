const { ethers } = require('./lib/hardhat-runtime.cjs');

// [AUDIT FIX 2026-12-07] 默认地址取自唯一注册表，避免手抄错地址。
const DEPLOYMENTS_REGISTRY = require('../../../packages/config/deployments.json');
const SEPOLIA_CHAIN_ID = 11155111n;

/**
 * Grant ORACLE_ROLE to a data publisher address on RiskRegistry
 * 
 * Usage:
 *   npx hardhat run scripts/grant-role.js --network sepolia
 * 
 * Required env vars:
 *   ADMIN_PRIVATE_KEY - The deployer/admin private key (has DEFAULT_ADMIN_ROLE)
 *   PUBLISHER_ADDRESS - The address to grant ORACLE_ROLE to
 *   RISK_REGISTRY     - RiskRegistry proxy address (required, no default)
 */

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  const riskRegistryAddress = process.env.RISK_REGISTRY || DEPLOYMENTS_REGISTRY.networks.sepolia.current.RiskRegistry;

  if (!riskRegistryAddress) {
    console.error('❌ RISK_REGISTRY env var required');
    console.error('   Example: RISK_REGISTRY=0x... PUBLISHER_ADDRESS=0x... npx hardhat run scripts/grant-role.js --network sepolia');
    process.exit(1);
  }
  const publisherAddress = process.env.PUBLISHER_ADDRESS;

  if (!publisherAddress) {
    console.error('❌ PUBLISHER_ADDRESS env var required');
    console.error('   Example: PUBLISHER_ADDRESS=0x... npx hardhat run scripts/grant-role.js --network sepolia');
    process.exit(1);
  }

  // [AUDIT FIX 2026-12-07] 旧代码既不校验链也不校验目标是否有代码：ORACLE_ROLE 是
  // 风控数据写入角色，授到错误的链或错误的合约上会直接污染风险数据。
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== SEPOLIA_CHAIN_ID) {
    throw new Error(`Refusing to run on chainId=${network.chainId}; expected ${SEPOLIA_CHAIN_ID} (Sepolia).`);
  }
  if (!ethers.isAddress(riskRegistryAddress)) {
    throw new Error(`RISK_REGISTRY is not a valid address: ${riskRegistryAddress}`);
  }
  const registryCode = await ethers.provider.getCode(riskRegistryAddress);
  if (!registryCode || registryCode === '0x') {
    throw new Error(`RiskRegistry has no code at ${riskRegistryAddress} on chainId=${network.chainId}.`);
  }

  // Load contract
  const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
  const registry = RiskRegistry.attach(riskRegistryAddress);

  // Get role hash
  const ORACLE_ROLE = await registry.ORACLE_ROLE();
  console.log('ORACLE_ROLE bytes32:', ORACLE_ROLE);

  // Check if already granted
  const hasRole = await registry.hasRole(ORACLE_ROLE, publisherAddress);
  if (hasRole) {
    console.log(`✅ ${publisherAddress} already has ORACLE_ROLE`);
    return;
  }

  // Check caller is admin
  const DEFAULT_ADMIN_ROLE = await registry.DEFAULT_ADMIN_ROLE();
  const signer = (await ethers.getSigners())[0];
  const isAdmin = await registry.hasRole(DEFAULT_ADMIN_ROLE, signer.address);
  
  console.log('Signer:', signer.address);
  console.log('Is Admin:', isAdmin);
  
  if (!isAdmin) {
    console.error('❌ Signer is not admin. Cannot grant roles.');
    process.exit(1);
  }

  // Grant role
  console.log(`Granting ORACLE_ROLE to ${publisherAddress}...`);
  const tx = await registry.grantRole(ORACLE_ROLE, publisherAddress);
  console.log('Transaction:', tx.hash);

  const receipt = await tx.wait();
  console.log('✅ ORACLE_ROLE granted successfully!');
  console.log('   Block:', receipt.blockNumber);
  console.log('   Gas used:', receipt.gasUsed.toString());

  // Verify
  const verified = await registry.hasRole(ORACLE_ROLE, publisherAddress);
  console.log('Verified:', verified);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
