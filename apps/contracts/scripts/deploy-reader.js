const { ethers } = require('./lib/hardhat-runtime.cjs');
const fs = require('fs');
const path = require('path');

const PROXY = process.env.PROXY_ADDRESS;
if (!PROXY) {
  console.error('❌ PROXY_ADDRESS env var required');
  console.error('   Example: PROXY_ADDRESS=0x... TEST_ADDRESS=0x... npx hardhat run scripts/deploy-reader.js --network sepolia');
  process.exit(1);
}

// [AUDIT FIX 2026-12-07] 读回用的输入必须在广播部署之前校验：旧代码先部署再检查
// TEST_ADDRESS，缺失时 process.exit(1) 留下一个孤儿合约，且地址从未被记录在任何文件里。
const TEST_ADDRESS = process.env.TEST_ADDRESS;
if (!TEST_ADDRESS) {
  console.error('❌ TEST_ADDRESS env var required');
  console.error('   Example: PROXY_ADDRESS=0x... TEST_ADDRESS=0x... npx hardhat run scripts/deploy-reader.js --network sepolia');
  process.exit(1);
}
if (!ethers.isAddress(PROXY)) {
  console.error('❌ PROXY_ADDRESS is not a valid address');
  process.exit(1);
}
if (!ethers.isAddress(TEST_ADDRESS)) {
  console.error('❌ TEST_ADDRESS is not a valid address');
  process.exit(1);
}

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  const [deployer] = await ethers.getSigners();

  // [AUDIT FIX 2026-12-07] PROXY 必须真的有代码，否则会部署一个指向空地址的 Reader。
  const proxyCode = await ethers.provider.getCode(PROXY);
  if (!proxyCode || proxyCode === '0x') {
    throw new Error(`PROXY_ADDRESS has no code at ${PROXY}. Refusing to deploy a reader for a non-existent registry.`);
  }

  console.log('Deploying Reader with:', deployer.address);
  console.log('Balance:', ethers.formatEther(await ethers.provider.getBalance(deployer.address)), 'ETH');

  const Reader = await ethers.getContractFactory('RiskRegistryReader');
  const reader = await Reader.deploy(PROXY, { gasLimit: 1000000 });
  await reader.waitForDeployment();
  
  const addr = await reader.getAddress();
  console.log('RiskRegistryReader deployed to:', addr);

  // [AUDIT FIX 2026-12-07] 旧代码不写任何部署记录，地址只存在于终端输出里，等于丢失。
  const network = await ethers.provider.getNetwork();
  const deploymentsDir = path.join(__dirname, '..', 'deployments');
  if (!fs.existsSync(deploymentsDir)) fs.mkdirSync(deploymentsDir, { recursive: true });
  const recordPath = path.join(deploymentsDir, `risk-registry-reader-${Number(network.chainId)}.json`);
  fs.writeFileSync(recordPath, JSON.stringify({
    contract: 'RiskRegistryReader',
    address: addr,
    riskRegistry: PROXY,
    chainId: Number(network.chainId),
    deployer: deployer.address,
    timestamp: new Date().toISOString(),
  }, null, 2));
  console.log('📋 Deployment record saved:', recordPath);

  const isSanctioned = await reader.isSanctioned(TEST_ADDRESS);
  console.log(`isSanctioned(${TEST_ADDRESS}):`, isSanctioned);
}

main()
  .then(() => process.exit(0))
  .catch(e => { console.error(e); process.exit(1); });
