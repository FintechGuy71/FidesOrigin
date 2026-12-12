// [P1-9 Fix] 仓库根没有 node_modules，ethers 只在 apps/contracts/node_modules 下，
// 直接 require('ethers') 会 MODULE_NOT_FOUND —— 统一走 scripts/lib/deps.js 的回退解析。
const { ethers } = require('./lib/deps').requireDep('ethers');
const { assertEvmAddress, assertExpectedChain } = require('./lib/ops');

async function main() {
    const provider = new ethers.JsonRpcProvider(
        process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
    );
    await assertExpectedChain(provider);

    // [P2 Fix 2026-12-10] 原实现两个地址都默认零地址，查到的是零地址余额，输出没有意义。
    const deployer = assertEvmAddress(process.env.DEPLOYER_ADDRESS, 'DEPLOYER_ADDRESS');
    
    const balance = await provider.getBalance(deployer);
    console.log(`Deployer ETH balance: ${ethers.formatEther(balance)} ETH`);
    
    // Also check wallet ETH balance
    const wallet = assertEvmAddress(process.env.WALLET_ADDRESS, 'WALLET_ADDRESS');
    const walletBal = await provider.getBalance(wallet);
    console.log(`Wallet ETH balance: ${ethers.formatEther(walletBal)} ETH`);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
