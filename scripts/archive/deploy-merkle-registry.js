// [P2-7 Fix] Archived deploy scripts are inert by default: they can deploy
// contracts and send live-chain transactions, so they refuse to run unless
// the operator opts in explicitly with ALLOW_ARCHIVED_DEPLOY=1.
require('./archived-deploy-guard.js').assertArchivedDeployAllowed();

const { ethers } = require('ethers');
const fs = require('fs');
const path = require('path');

// [P2-8 Fix] Resolve repository paths from the package root. These scripts
// live in scripts/archive/, so path.join(__dirname, '..') resolved to
// scripts/ and the deployment records were written to the wrong place.
const REPO_ROOT = path.resolve(__dirname, '..', '..');


async function deployMerkleRiskRegistry() {
  // 读取配置
  const rpcUrl = process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  const privateKey = process.env.PRIVATE_KEY;
  
  if (!privateKey) {
    console.error('Missing PRIVATE_KEY env var');
    process.exit(1);
  }
  
  // 读取 Merkle Root
  const merkleRoot = fs.readFileSync(path.join(REPO_ROOT, 'data-sync', 'cache', 'merkle-root-final.txt'), 'utf8').trim();
  console.log('Deploying with Merkle Root:', merkleRoot);
  
  // 连接网络
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(privateKey, provider);
  
  console.log('Deployer:', wallet.address);
  
  // 读取合约字节码和 ABI
  const artifact = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'artifacts', 'contracts', 'MerkleRiskRegistry.sol', 'MerkleRiskRegistry.json'), 'utf8'));
  
  // 创建合约工厂
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
  
  // 部署合约
  console.log('Deploying MerkleRiskRegistry...');
  const contract = await factory.deploy(merkleRoot);
  
  await contract.waitForDeployment();
  
  const address = await contract.getAddress();
  console.log('Deployed to:', address);
  console.log('Transaction:', contract.deploymentTransaction().hash);
  
  // 保存部署信息
  const deployment = {
    network: 'sepolia',
    chainId: 11155111,
    deployer: wallet.address,
    deployedAt: new Date().toISOString(),
    contracts: {
      MerkleRiskRegistry: {
        address: address,
        merkleRoot: merkleRoot,
        totalAddresses: 20470
      }
    }
  };
  
  fs.writeFileSync(path.join(REPO_ROOT, 'deployments', 'sepolia-merkle-latest.json'), JSON.stringify(deployment, null, 2));
  console.log('Deployment saved to: deployments/sepolia-merkle-latest.json');
}

deployMerkleRiskRegistry().catch((error) => {
  console.error(error);
  process.exit(1);
});
