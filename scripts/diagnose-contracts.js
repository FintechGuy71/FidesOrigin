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
    
    // [P1 Fix 2026-12-10] 原 ABI 里的 addressRiskLevel / isBlacklisted / tagAddress 在**现行**
    // CompliantStableCoin 上不存在（2026-12-10 只读探针：三者均以空 revert data 失败），
    // 原注释「addressRiskLevel 是 public mapping 的自动 getter」对现行合约不成立。
    const minimalABI = [
        'function name() view returns (string)',
        'function symbol() view returns (string)',
        'function paused() view returns (bool)',
        'function balanceOf(address) view returns (uint256)',
        'function transfer(address, uint256) returns (bool)',
        'function mint(address, uint256)',
    ];
    
    const token = new ethers.Contract(tokenAddress, minimalABI, provider);
    
    console.log('Testing CompliantStableCoin at', tokenAddress);
    
    try {
        const bal = await token.balanceOf(deployer);
        console.log('Deployer balance:', ethers.formatUnits(bal, 18));
    } catch (e) {
        console.log('balanceOf error:', e.message);
    }
    
    try {
        console.log('Name:', await token.name());
        console.log('Symbol:', await token.symbol());
        console.log('Paused:', await token.paused());
    } catch (e) {
        console.log('name/symbol/paused error:', e.message);
    }
    
    try {
        const bal = await token.balanceOf(walletAddress);
        console.log('Wallet balance:', ethers.formatUnits(bal, 18));
    } catch (e) {
        console.log('wallet balanceOf error:', e.message);
    }
    
    // 测试 RiskRegistry
    // [P1 Fix 2026-12-10] 原实现硬编码已弃用的 RiskRegistry_v1_direct。
    const registryRef = resolveRegistryAddress('RiskRegistry', { env: 'RISK_REGISTRY_ADDRESS' });
    const registryAddress = registryRef.address;
    // [P1 Fix 2026-12-10] 现行 RiskRegistry 的 getRiskProfile 返回 5 字段（含 bytes32[] tags）；
    // 2026-12-10 只读探针实测返回 192 字节，原 4 字段 ABI 解码必然失败。
    const registryABI = [
        'function isSanctioned(address) view returns (bool)',
        'function getRiskProfile(address) view returns (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned)',
    ];
    
    const registry = new ethers.Contract(registryAddress, registryABI, provider);
    
    console.log('\nTesting RiskRegistry at', registryAddress);
    
    try {
        const sanctioned = await registry.isSanctioned(deployer);
        console.log('Deployer sanctioned:', sanctioned);
    } catch (e) {
        console.log('isSanctioned error:', e.message);
    }
    
    try {
        const profile = await registry.getRiskProfile(deployer);
        console.log('Risk profile:', profile);
    } catch (e) {
        console.log('getRiskProfile error:', e.message);
    }
    
    try {
        const profile = await registry.getRiskProfile(walletAddress);
        console.log('Wallet risk profile:', profile);
    } catch (e) {
        console.log('wallet profile error:', e.message);
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
