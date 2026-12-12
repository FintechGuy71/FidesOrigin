const hre = require('hardhat');
const { assertExpectedChain, assertContractCode, assertEvmAddress, resolveRegistryAddress } = require('./lib/ops');

async function main() {
    console.log('Updating wallet configuration...');
    const [deployer] = await hre.ethers.getSigners();

    // [P2 Fix] 拒绝在非预期链上执行任何写操作（默认 Sepolia，可用 EXPECTED_CHAIN_ID 覆盖）
    await assertExpectedChain(hre.ethers.provider);
    
    // [P2 Fix] 零地址默认值会让 getContractAt / 授权动作指向空地址；现在必须显式提供且拒绝零地址。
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
    
    // 1. 更新 wallet 的 quarantineVault 地址
    console.log('\n1. Setting new quarantineVault...');
    const currentVault = await wallet.quarantineVault();
    console.log(`   Current: ${currentVault}`);
    
    if (currentVault.toLowerCase() !== newVaultAddress.toLowerCase()) {
        const tx = await wallet.setQuarantineVault(newVaultAddress);
        await tx.wait();
        console.log('   ✅ Updated');
    }
    
    // 2. 给 wallet operator 授权 QUARANTINE_ROLE
    console.log('\n2. Granting QUARANTINE_ROLE to wallet operator...');
    const operator = await wallet.operator();
    console.log(`   Operator: ${operator}`);
    
    const hasRole = await vault.hasRole(
        hre.ethers.keccak256(hre.ethers.toUtf8Bytes('QUARANTINE_ROLE')),
        operator
    );
    console.log(`   Has QUARANTINE_ROLE: ${hasRole}`);
    
    if (!hasRole) {
        const tx = await vault.grantRole(
            hre.ethers.keccak256(hre.ethers.toUtf8Bytes('QUARANTINE_ROLE')),
            operator
        );
        await tx.wait();
        console.log('   ✅ Role granted');
    }
    
    // 3. 给 deployer 授权 RELEASE_ROLE（用于测试释放）
    console.log('\n3. Granting RELEASE_ROLE to deployer...');
    const releaseRole = hre.ethers.keccak256(hre.ethers.toUtf8Bytes('RELEASE_ROLE'));
    const hasRelease = await vault.hasRole(releaseRole, deployer.address);
    
    if (!hasRelease) {
        const tx = await vault.grantRole(releaseRole, deployer.address);
        await tx.wait();
        console.log('   ✅ RELEASE_ROLE granted');
    }
    
    // 4. 验证
    console.log('\n4. Verification...');
    const newVault = await wallet.quarantineVault();
    console.log(`   quarantineVault: ${newVault}`);
    
    const opHasRole = await vault.hasRole(
        hre.ethers.keccak256(hre.ethers.toUtf8Bytes('QUARANTINE_ROLE')),
        operator
    );
    console.log(`   operator has QUARANTINE_ROLE: ${opHasRole}`);
    
    console.log('\n✅ Configuration updated!');
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
