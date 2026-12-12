const hre = require('hardhat');
const { assertExpectedChain, assertContractCode, assertEvmAddress, resolveRegistryAddress } = require('./lib/ops');

async function main() {
    console.log('Granting QUARANTINE_ROLE to wallet contract...');
    const [deployer] = await hre.ethers.getSigners();

    // [P2 Fix] 拒绝在非预期链上执行任何写操作（默认 Sepolia，可用 EXPECTED_CHAIN_ID 覆盖）
    await assertExpectedChain(hre.ethers.provider);
    
    // [P2 Fix] 零地址默认值 + 无链/代码校验：授权动作可能落到空地址或错误链上。
    const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
    // [P1 Fix 2026-12-10] 地址改由权威注册表 packages/config/deployments.json 解析；
    // deprecated 段的地址一律拒绝（ALLOW_DEPRECATED_ADDRESS=1 可显式放行）。
    const vaultRef = resolveRegistryAddress('QuarantineVault', { env: 'VAULT_ADDRESS' });
    const vaultAddress = vaultRef.address;
    console.log('   Vault: ', vaultAddress, '(' + vaultRef.source + ')');
    await assertContractCode(hre.ethers.provider, walletAddress, 'CompliantSmartWallet');
    await assertContractCode(hre.ethers.provider, vaultAddress, 'QuarantineVault');
    
    const vault = await hre.ethers.getContractAt('QuarantineVault', vaultAddress);
    
    const quarantineRole = hre.ethers.keccak256(hre.ethers.toUtf8Bytes('QUARANTINE_ROLE'));
    
    const hasRole = await vault.hasRole(quarantineRole, walletAddress);
    console.log(`Wallet has QUARANTINE_ROLE: ${hasRole}`);
    
    if (!hasRole) {
        const tx = await vault.grantRole(quarantineRole, walletAddress);
        await tx.wait();
        console.log('✅ QUARANTINE_ROLE granted to wallet');
    }
    
    // Also check operator (for release)
    const releaseRole = hre.ethers.keccak256(hre.ethers.toUtf8Bytes('RELEASE_ROLE'));
    const operator = await hre.ethers.getContractAt('CompliantSmartWallet', walletAddress).operator();
    const hasRelease = await vault.hasRole(releaseRole, operator);
    console.log(`Operator has RELEASE_ROLE: ${hasRelease}`);
    
    if (!hasRelease) {
        const tx = await vault.grantRole(releaseRole, operator);
        await tx.wait();
        console.log('✅ RELEASE_ROLE granted to operator');
    }
    
    console.log('\n✅ Done!');
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
