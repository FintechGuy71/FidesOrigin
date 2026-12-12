// [P0-2] RiskRegistry UUPS 升级——批量路径补发 RiskProfileUpdated
// 步骤 1/2：部署新 implementation + proposeUpgrade（48h 时间锁开始计时）
//   npx hardhat run scripts/upgrade-riskregistry-p0-2.js --network sepolia
// 步骤 2/2（48h 后，时间锁到期）执行升级：
//   UPGRADE_EXECUTE_IMPL=0x8C8717A933e31cF216E3a726ee9940c46742ea5D npx hardhat run scripts/upgrade-riskregistry-p0-2.js --network sepolia
const hre = require('./lib/hardhat-runtime.cjs');
const { readImplementationAddress } = require('./lib/proxy.cjs');

const PROXY = '0x953f985f38f94d6159c0600d1f15D543895cE896';
const SEPOLIA_CHAIN_ID = 11155111n;

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  const [deployer] = await hre.ethers.getSigners();
  console.log('Deployer:', deployer.address);

  // [AUDIT FIX 2026-12-07] 旧代码既不校验链也不校验目标地址是否有代码：发给空地址的
  // 交易同样返回 status=1，于是「48h 时间锁已开始计时」其实是假的。
  const network = await hre.ethers.provider.getNetwork();
  if (network.chainId !== SEPOLIA_CHAIN_ID) {
    throw new Error(`Refusing to run on chainId=${network.chainId}; expected ${SEPOLIA_CHAIN_ID} (Sepolia).`);
  }
  const proxyCode = await hre.ethers.provider.getCode(PROXY);
  if (!proxyCode || proxyCode === '0x') {
    throw new Error(`RiskRegistry proxy has no code at ${PROXY} on chainId=${network.chainId}.`);
  }

  const execImpl = process.env.UPGRADE_EXECUTE_IMPL;
  if (execImpl) {
    // 步骤 2/2：时间锁到期后执行升级（_authorizeUpgrade 校验提案存在且到期）
    const proxy = await hre.ethers.getContractAt('RiskRegistry', PROXY);
    console.log('Executing upgrade to', execImpl, '...');
    const tx = await proxy.upgradeToAndCall(execImpl, '0x');
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) {
      throw new Error(`upgradeToAndCall failed (status=${receipt ? receipt.status : 'unknown'})`);
    }
    console.log('✅ Upgraded. TX:', receipt.hash, 'block', receipt.blockNumber);
    // [AUDIT FIX 2026-12-07] 旧代码只打印 EIP-1967 槽、从不比对，升级没生效也会报成功。
    // 改用 lib/proxy.cjs 的校验型读取器（校验代理有代码、槽位格式、槽内非零、实现有代码）。
    const currentImpl = await readImplementationAddress(hre.ethers.provider, PROXY);
    const expectedImpl = hre.ethers.getAddress(execImpl);
    if (currentImpl.toLowerCase() !== expectedImpl.toLowerCase()) {
      throw new Error(
        `ERC-1967 implementation slot is ${currentImpl}, expected ${expectedImpl} — upgrade did not take effect`
      );
    }
    console.log('✅ ERC-1967 slot verified:', currentImpl);
    return;
  }

  // 步骤 1/2：部署新实现 + 提案
  console.log('Deploying new RiskRegistry implementation...');
  const Factory = await hre.ethers.getContractFactory('RiskRegistry');
  const impl = await Factory.deploy();
  await impl.waitForDeployment();
  const implAddr = await impl.getAddress();
  console.log('✅ New implementation:', implAddr);

  const proxy = await hre.ethers.getContractAt('RiskRegistry', PROXY);
  console.log('Proposing upgrade (48h timelock)...');
  const tx = await proxy.proposeUpgrade(implAddr);
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) {
    throw new Error(`proposeUpgrade failed (status=${receipt ? receipt.status : 'unknown'})`);
  }
  // [AUDIT FIX 2026-12-07] 必须读回提案本身：只看交易成功无法区分「提案已登记」与
  // 「调用打到了空地址」。implementationToProposal 由 proposeUpgrade 写入（RiskRegistry.sol）。
  const proposalId = await proxy.implementationToProposal(implAddr);
  if (!proposalId || proposalId === hre.ethers.ZeroHash) {
    throw new Error(
      `proposeUpgrade reported success but implementationToProposal(${implAddr}) is zero — no proposal exists.`
    );
  }
  console.log('✅ proposeUpgrade TX:', receipt.hash, 'block', receipt.blockNumber);
  console.log('✅ proposal recorded:', proposalId);
  console.log('⏰ 48h 后执行: UPGRADE_EXECUTE_IMPL=' + implAddr + ' npx hardhat run scripts/upgrade-riskregistry-p0-2.js --network sepolia');
}

main().then(() => process.exit(0)).catch((e) => { console.error('💥', e.message); process.exit(1); });
