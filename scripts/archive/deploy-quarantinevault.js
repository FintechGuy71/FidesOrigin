// [P2-7 Fix] Archived deploy scripts are inert by default: they can deploy
// contracts and send live-chain transactions, so they refuse to run unless
// the operator opts in explicitly with ALLOW_ARCHIVED_DEPLOY=1.
require('./archived-deploy-guard.js').assertArchivedDeployAllowed();

const hre = require('hardhat');

async function main() {
    console.log('Deploying QuarantineVault...');
    const [deployer] = await hre.ethers.getSigners();
    console.log(`Deployer: ${deployer.address}`);

    const QuarantineVault = await hre.ethers.getContractFactory('QuarantineVault');
    const vault = await QuarantineVault.deploy();
    await vault.waitForDeployment();

    const address = await vault.getAddress();
    console.log(`✅ QuarantineVault deployed at: ${address}`);

    // Save deployment info
    const fs = require('fs');
const path = require('path');

// [P2-8 Fix] Resolve repository paths from the package root. These scripts
// live in scripts/archive/, so path.join(__dirname, '..') resolved to
// scripts/ and the deployment records were written to the wrong place.
const REPO_ROOT = path.resolve(__dirname, '..', '..');

    const info = {
        network: 'sepolia',
        vault: address,
        deployer: deployer.address,
        timestamp: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(REPO_ROOT, 'deployments', 'quarantinevault-sepolia.json'), JSON.stringify(info, null, 2));
    console.log('\nDeployment info saved to deployments/quarantinevault-sepolia.json');
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
