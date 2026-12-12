const hre = require('hardhat');
const { assertExpectedChain, assertContractCode, assertEvmAddress, resolveRegistryAddress } = require('./lib/ops');

async function main() {
    console.log('Fixing vault permissions...');
    const [deployer] = await hre.ethers.getSigners();

    // [P2 Fix] 拒绝在非预期链上执行任何写操作（默认 Sepolia，可用 EXPECTED_CHAIN_ID 覆盖）
    await assertExpectedChain(hre.ethers.provider);
    
    // [P2 Fix] 零地址默认值 + 无链/代码校验：授权动作可能落到空地址或错误链上。
    const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
    // [P1 Fix 2026-12-10] 地址改由权威注册表 packages/config/deployments.json 解析；
    // deprecated 段的地址一律拒绝（ALLOW_DEPRECATED_ADDRESS=1 可显式放行）。
    const vaultRef = resolveRegistryAddress('QuarantineVault', { env: 'VAULT_ADDRESS' });
    const newVaultAddress = vaultRef.address;
    console.log('   Vault: ', newVaultAddress, '(' + vaultRef.source + ')');
    await assertContractCode(hre.ethers.provider, walletAddress, 'CompliantSmartWallet');
    await assertContractCode(hre.ethers.provider, newVaultAddress, 'QuarantineVault');
    
    const wallet = await hre.ethers.getContractAt('CompliantSmartWallet', walletAddress);
    const vault = await hre.ethers.getContractAt('QuarantineVault', newVaultAddress);
    
    const operator = await wallet.operator();
    console.log(`Operator: ${operator}`);
    
    // Grant QUARANTINE_ROLE to operator
    const quarantineRole = hre.ethers.keccak256(hre.ethers.toUtf8Bytes('QUARANTINE_ROLE'));
    const hasQ = await vault.hasRole(quarantineRole, operator);
    console.log(`Has QUARANTINE_ROLE: ${hasQ}`);
    
    if (!hasQ) {
        const tx = await vault.grantRole(quarantineRole, operator);
        await tx.wait();
        console.log('✅ QUARANTINE_ROLE granted to operator');
    }
    
    // Also grant to deployer for testing
    const hasQDeployer = await vault.hasRole(quarantineRole, deployer.address);
    if (!hasQDeployer) {
        const tx = await vault.grantRole(quarantineRole, deployer.address);
        await tx.wait();
        console.log('✅ QUARANTINE_ROLE granted to deployer');
    }
    
    // Grant RELEASE_ROLE to deployer
    const releaseRole = hre.ethers.keccak256(hre.ethers.toUtf8Bytes('RELEASE_ROLE'));
    const hasR = await vault.hasRole(releaseRole, deployer.address);
    console.log(`Has RELEASE_ROLE: ${hasR}`);
    
    if (!hasR) {
        const tx = await vault.grantRole(releaseRole, deployer.address);
        await tx.wait();
        console.log('✅ RELEASE_ROLE granted to deployer');
    }
    
    console.log('\n✅ Done!');
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
