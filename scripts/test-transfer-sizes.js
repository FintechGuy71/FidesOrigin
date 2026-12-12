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
    
    // Try different amounts
    const amounts = [
        ethers.parseUnits('0.1', 18),
        ethers.parseUnits('0.01', 18),
        ethers.parseUnits('0.001', 18),
        ethers.parseUnits('1', 6),  // Maybe decimals is 6?
        ethers.parseUnits('1', 18),
        1n,  // 1 wei
    ];
    
    const abi = ['function transfer(address, uint256) returns (bool)'];
    const iface = new ethers.Interface(abi);
    
    for (const amount of amounts) {
        try {
            const data = iface.encodeFunctionData('transfer', [walletAddress, amount]);
            await provider.call({
                from: deployer,
                to: tokenAddress,
                data: data,
            });
            console.log(`Amount ${amount.toString()}: SUCCESS`);
        } catch (e) {
            console.log(`Amount ${amount.toString()}: FAILED`);
            if (e.data) {
                try {
                    const reason = ethers.toUtf8String(e.data);
                    console.log(`  Decoded: ${reason}`);
                } catch {
                    console.log(`  Raw data: ${e.data}`);
                }
            }
            if (e.reason) {
                console.log(`  Reason: ${e.reason}`);
            }
        }
    }
    
    // Also check decimals
    console.log('\nChecking decimals...');
    const decimalsABI = ['function decimals() view returns (uint8)'];
    const decimalsContract = new ethers.Contract(tokenAddress, decimalsABI, provider);
    try {
        const decimals = await decimalsContract.decimals();
        console.log(`Decimals: ${decimals}`);
    } catch (e) {
        console.log('Decimals error:', e.message);
    }
    
    // Check total supply
    console.log('\nChecking totalSupply...');
    const supplyABI = ['function totalSupply() view returns (uint256)'];
    const supplyContract = new ethers.Contract(tokenAddress, supplyABI, provider);
    try {
        const supply = await supplyContract.totalSupply();
        console.log(`Total supply: ${ethers.formatUnits(supply, 18)}`);
    } catch (e) {
        console.log('Total supply error:', e.message);
    }
}

main().catch((error) => { console.error(error); process.exit(1); });
