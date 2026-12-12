// [P1-9 Fix] 仓库根没有 node_modules，ethers 只在 apps/contracts/node_modules 下，
// 直接 require('ethers') 会 MODULE_NOT_FOUND —— 统一走 scripts/lib/deps.js 的回退解析。
const { ethers } = require('./lib/deps').requireDep('ethers');
const { assertEvmAddress, assertExpectedChain, resolveRegistryAddress } = require('./lib/ops');

async function main() {
    const provider = new ethers.JsonRpcProvider(
        process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
    );
    await assertExpectedChain(provider);
    
    // [P1 Fix 2026-12-10] 原实现把地址硬编码成已弃用的 v2.1 金库与早期 TestUSD，
    // 且 WALLET_ADDRESS / DEPLOYER_ADDRESS 默认零地址 —— 诊断结果因此没有意义。
    const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
    const tokenRef = resolveRegistryAddress('TestUSD', { env: 'TOKEN_ADDRESS' });
    const vaultRef = resolveRegistryAddress('QuarantineVault', { env: 'VAULT_ADDRESS' });
    const tokenAddress = tokenRef.address;
    const vaultAddress = vaultRef.address;
    const deployer = assertEvmAddress(process.env.DEPLOYER_ADDRESS, 'DEPLOYER_ADDRESS');
    console.log('Wallet:  ', walletAddress);
    console.log('Token:   ', tokenAddress, '(' + tokenRef.source + ')');
    console.log('Vault:   ', vaultAddress, '(' + vaultRef.source + ')');
    console.log('Deployer:', deployer);
    
    // Check allowance
    const tokenABI = ['function allowance(address, address) view returns (uint256)'];
    const token = new ethers.Contract(tokenAddress, tokenABI, provider);
    
    const allowance = await token.allowance(walletAddress, vaultAddress);
    console.log(`Wallet -> Vault allowance: ${allowance.toString()}`);
    
    // Check vault balance
    const balanceABI = ['function balanceOf(address) view returns (uint256)'];
    const balanceContract = new ethers.Contract(tokenAddress, balanceABI, provider);
    const vaultBal = await balanceContract.balanceOf(vaultAddress);
    const walletBal = await balanceContract.balanceOf(walletAddress);
    console.log(`Vault balance: ${ethers.formatUnits(vaultBal, 18)}`);
    console.log(`Wallet balance: ${ethers.formatUnits(walletBal, 18)}`);
    
    // Simulate quarantineFunds
    console.log('\nSimulating quarantineFunds...');
    const walletABI = [
        'function quarantineFunds(address token, uint256 amount, string calldata reason)'
    ];
    const iface = new ethers.Interface(walletABI);
    const data = iface.encodeFunctionData('quarantineFunds', [
        tokenAddress,
        ethers.parseUnits('10', 18),
        'Test'
    ]);
    
    try {
        await provider.call({
            from: deployer,
            to: walletAddress,
            data: data,
        });
        console.log('Simulation: SUCCESS');
    } catch (e) {
        console.log('Simulation FAILED:');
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

main().catch((error) => { console.error(error); process.exit(1); });
