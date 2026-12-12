// [P2-7 Fix] Archived deploy scripts are inert by default: they can deploy
// contracts and send live-chain transactions, so they refuse to run unless
// the operator opts in explicitly with ALLOW_ARCHIVED_DEPLOY=1.
require('./archived-deploy-guard.js').assertArchivedDeployAllowed();

const hre = require('hardhat');

async function main() {
    console.log('Deploying TestUSD...');
    const [deployer] = await hre.ethers.getSigners();
    console.log(`Deployer: ${deployer.address}`);

    const TestUSD = await hre.ethers.getContractFactory('TestUSD');
    const token = await TestUSD.deploy();
    await token.waitForDeployment();

    const address = await token.getAddress();
    console.log(`✅ TestUSD deployed at: ${address}`);

    // Mint some tokens to deployer
    const mintTx = await token.mint(deployer.address, hre.ethers.parseUnits('10000', 18));
    await mintTx.wait();
    console.log('✅ Minted 10,000 TUSD to deployer');

    // Tag a test address as BLACK for quarantine testing
    const blackAddr = '0x1234567890123456789012345678901234567890';
    const tagTx = await token.tagAddress(blackAddr, 4, 'Test blacklist'); // 4 = BLACK
    await tagTx.wait();
    console.log(`✅ Tagged ${blackAddr} as BLACK`);

    // Save deployment info
    const fs = require('fs');
const path = require('path');

// [P2-8 Fix] Resolve repository paths from the package root. These scripts
// live in scripts/archive/, so path.join(__dirname, '..') resolved to
// scripts/ and the deployment records were written to the wrong place.
const REPO_ROOT = path.resolve(__dirname, '..', '..');

    const info = {
        network: 'sepolia',
        token: address,
        deployer: deployer.address,
        timestamp: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(REPO_ROOT, 'deployments', 'testusd-sepolia.json'), JSON.stringify(info, null, 2));
    console.log('\nDeployment info saved to deployments/testusd-sepolia.json');
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
