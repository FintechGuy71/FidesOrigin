import { FidesGuard } from '../src/index.ts';

/**
 * [P3-4 FIX] 原示例用 `GUARD_ADDRESSES.hardhat` 连接本地链，但该常量指向的是
 * RiskRegistry 的 UUPS 代理地址，上面没有 assessAddress → 示例的「Test 1」必然 revert；
 * 而 `main().catch(console.error)` 会把失败吞掉并让进程以 0 退出。
 *
 * 现在地址必须由 GUARD_ADDRESS 环境变量显式提供（PreTransactionGuard 在本仓库没有
 * 任何部署记录，故 GUARD_ADDRESSES 两个网络均为 null），任何失败都以非零码退出。
 */
const RPC_URL = process.env.GUARD_RPC_URL || 'http://127.0.0.1:8545';
const GUARD_ADDRESS = process.env.GUARD_ADDRESS;

async function main() {
  if (!GUARD_ADDRESS) {
    throw new Error(
      'GUARD_ADDRESS is required — 本仓库没有 PreTransactionGuard 的部署记录，' +
        '请显式提供已部署的 Guard 地址（例如 GUARD_ADDRESS=0x... node examples/demo.js）。'
    );
  }

  const guard = new FidesGuard(RPC_URL, GUARD_ADDRESS);

  console.log('=== FidesOrigin Guard SDK Demo ===\n');

  // Test 1: Check unknown address
  const addr1 = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const r1 = await guard.assessAddress(addr1);
  console.log(
    'Unknown address:',
    r1.action,
    `| Score: ${r1.riskScore} | Sanctioned: ${r1.sanctioned} | ${r1.reason}`
  );

  // Test 2: Intercept transaction
  try {
    await guard.intercept({
      from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      to: '0x0000000000000000000000000000000000000001',
    });
  } catch (e) {
    console.log('Intercept result:', e.message);
  }

  console.log('\n✅ SDK demo complete');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
