// [P1-9 Fix] 仓库根没有 node_modules，ethers 只在 apps/contracts/node_modules 下，
// 直接 require('ethers') 会 MODULE_NOT_FOUND —— 统一走 scripts/lib/deps.js 的回退解析。
const { ethers } = require('./lib/deps').requireDep('ethers');
const { assertEvmAddress, assertExpectedChain, resolveRegistryAddress } = require('./lib/ops');

async function main() {
    const provider = new ethers.JsonRpcProvider(
        process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
    );
    await assertExpectedChain(provider);
    
    // [P1 Fix 2026-12-10] 原实现硬编码已弃用的 CompliantStableCoin_v3.0.4，
    // 且 wallet/deployer 默认零地址 —— 诊断输出因此没有意义。
    const tokenRef = resolveRegistryAddress('CompliantStableCoin', { env: 'TOKEN_ADDRESS' });
    const tokenAddress = tokenRef.address;
    const walletAddress = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
    const deployer = assertEvmAddress(process.env.DEPLOYER_ADDRESS, 'DEPLOYER_ADDRESS');
    console.log('Token:   ', tokenAddress, '(' + tokenRef.source + ')');
    console.log('Wallet:  ', walletAddress);
    console.log('Deployer:', deployer);
    
    // Extended ABI for diagnosis
    // [P1 Fix 2026-12-10] 原 ABI 里的 owner() 在**现行** CompliantStableCoin 上不存在
    // （2026-12-10 只读探针：以空 revert data 失败），已移除。
    const abi = [
        'function balanceOf(address) view returns (uint256)',
        'function paused() view returns (bool)',
        'function transfer(address, uint256) returns (bool)',
        'function mint(address, uint256)',
        'function name() view returns (string)',
        'function symbol() view returns (string)',
    ];
    
    const token = new ethers.Contract(tokenAddress, abi, provider);
    
    console.log('Diagnosing CompliantStableCoin at', tokenAddress);
    console.log('');
    
    // Basic info
    try {
        const name = await token.name();
        const symbol = await token.symbol();
        console.log(`Name: ${name}`);
        console.log(`Symbol: ${symbol}`);
    } catch (e) {
        console.log('name/symbol error:', e.message);
    }
    
    // Check paused
    try {
        const isPaused = await token.paused();
        console.log(`Paused: ${isPaused}`);
    } catch (e) {
        console.log('paused() error:', e.message);
    }
    
    // [P1 Fix 2026-12-10] owner() 检查已移除：现行 CompliantStableCoin 无该函数。
    
    // Try to get revert reason for transfer
    console.log('\nTrying to simulate transfer...');
    
    try {
        // Encode transfer call
        const iface = new ethers.Interface(abi);
        const data = iface.encodeFunctionData('transfer', [walletAddress, ethers.parseUnits('10', 18)]);
        
        const result = await provider.call({
            from: deployer,
            to: tokenAddress,
            data: data,
        });
        console.log('Simulation result:', result);
    } catch (e) {
        console.log('Transfer simulation failed:');
        console.log('  Error:', e.message);
        if (e.revert) {
            console.log('  Revert reason:', e.revert);
        }
        if (e.reason) {
            console.log('  Reason:', e.reason);
        }
    }
    
    // Also check wallet code
    console.log('\nChecking wallet code...');
    const walletCode = await provider.getCode(walletAddress);
    console.log(`Wallet code size: ${walletCode.length}`);
    
    // Check CompliantSmartWallet features
    const walletABI = [
        'function autoQuarantineEnabled() view returns (bool)',
        'function quarantineVault() view returns (address)',
        'function operator() view returns (address)',
    ];
    const wallet = new ethers.Contract(walletAddress, walletABI, provider);
    
    try {
        const autoQ = await wallet.autoQuarantineEnabled();
        console.log(`Auto-quarantine: ${autoQ}`);
    } catch (e) {
        console.log('autoQuarantineEnabled error:', e.message);
    }
    
    try {
        const qv = await wallet.quarantineVault();
        console.log(`Quarantine vault: ${qv}`);
    } catch (e) {
        console.log('quarantineVault error:', e.message);
    }
    
    try {
        const op = await wallet.operator();
        console.log(`Operator: ${op}`);
    } catch (e) {
        console.log('operator error:', e.message);
    }
}

main().catch((error) => { console.error(error); process.exit(1); });
