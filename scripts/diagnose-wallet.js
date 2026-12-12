// [P1-9 Fix] 仓库根没有 node_modules，ethers 只在 apps/contracts/node_modules 下，
// 直接 require('ethers') 会 MODULE_NOT_FOUND —— 统一走 scripts/lib/deps.js 的回退解析。
const { ethers } = require('./lib/deps').requireDep('ethers');
const { assertEvmAddress, assertExpectedChain, resolveRegistryAddress } = require('./lib/ops');

async function main() {
    const provider = new ethers.JsonRpcProvider(
        process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
    );
    await assertExpectedChain(provider);
    
    // [P1 Fix 2026-12-10] wallet/deployer 默认零地址会让诊断输出没有意义。
    const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
    const deployer = assertEvmAddress(process.env.DEPLOYER_ADDRESS, 'DEPLOYER_ADDRESS');
    
    // Wallet ABI
    const walletABI = [
        'function fidesCompliance() view returns (address)',
        'function complianceEngine() view returns (address)',
        'function complianceEnabled() view returns (bool)',
        'function owner() view returns (address)',
        'function autoQuarantineEnabled() view returns (bool)',
        'function quarantineVault() view returns (address)',
        'function operator() view returns (address)',
    ];
    
    const wallet = new ethers.Contract(walletAddress, walletABI, provider);
    
    console.log('Diagnosing CompliantSmartWallet at', walletAddress);
    console.log('');
    
    const fidesAddr = await wallet.fidesCompliance();
    const engineAddr = await wallet.complianceEngine();
    const complianceEnabled = await wallet.complianceEnabled();
    const owner = await wallet.owner();
    
    console.log(`fidesCompliance: ${fidesAddr}`);
    console.log(`complianceEngine: ${engineAddr}`);
    console.log(`complianceEnabled: ${complianceEnabled}`);
    console.log(`owner: ${owner}`);
    console.log(`deployer: ${deployer}`);
    console.log(`owner==deployer: ${owner.toLowerCase() === deployer.toLowerCase()}`);
    
    // Check IFidesCompliance functions
    const fidesABI = [
        'function isBlacklisted(address) view returns (bool)',
        'function getRiskProfile(address) view returns (uint8, uint256, string[], uint256, address, bytes32, bool)',
    ];
    
    const fides = new ethers.Contract(fidesAddr, fidesABI, provider);
    
    console.log('\nChecking fidesCompliance...');
    
    try {
        const blacklisted = await fides.isBlacklisted(deployer);
        console.log(`isBlacklisted(deployer): ${blacklisted}`);
    } catch (e) {
        console.log('isBlacklisted error:', e.message);
    }
    
    try {
        const profile = await fides.getRiskProfile(deployer);
        console.log('getRiskProfile(deployer):', profile);
    } catch (e) {
        console.log('getRiskProfile error:', e.message);
    }
    
    // Simulate ETH transfer
    console.log('\nSimulating ETH transfer to wallet...');
    try {
        await provider.call({
            from: deployer,
            to: walletAddress,
            value: ethers.parseEther('0.001'),
        });
        console.log('ETH transfer: would succeed');
    } catch (e) {
        console.log('ETH transfer failed:');
        console.log('  Message:', e.message);
        if (e.data) {
            try {
                const decoded = ethers.toUtf8String(e.data);
                console.log(`  Decoded: ${decoded}`);
            } catch {
                console.log(`  Raw: ${e.data}`);
            }
        }
    }
    
    // Simulate ERC20 transfer
    console.log('\nSimulating ERC20 transfer...');
    // [P1 Fix 2026-12-10] 原实现硬编码已弃用的 CompliantStableCoin_v3.0.4。
    const tokenRef = resolveRegistryAddress('CompliantStableCoin', { env: 'TOKEN_ADDRESS' });
    const tokenAddress = tokenRef.address;
    console.log('Token:   ', tokenAddress, '(' + tokenRef.source + ')');
    const tokenABI = ['function transfer(address, uint256) returns (bool)'];
    const iface = new ethers.Interface(tokenABI);
    const data = iface.encodeFunctionData('transfer', [walletAddress, 1000000]);
    
    try {
        await provider.call({
            from: deployer,
            to: tokenAddress,
            data: data,
        });
        console.log('ERC20 transfer: would succeed');
    } catch (e) {
        console.log('ERC20 transfer failed:');
        console.log('  Message:', e.message);
        if (e.data) {
            try {
                const decoded = ethers.toUtf8String(e.data);
                console.log(`  Decoded: ${decoded}`);
            } catch {
                console.log(`  Raw: ${e.data}`);
            }
        }
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
