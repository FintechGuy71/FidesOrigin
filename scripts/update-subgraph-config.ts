/**
 * FidesOrigin Subgraph 配置更新 —— 兼容入口（真实逻辑已外移）。
 *
 * [AUDIT 2026-12-07] 本文件此前是与 apps/subgraph 下两个 shell 脚本互相分叉的
 * 第三实现，并带有数据丢失缺陷：
 *   - 读 <root>/deployments/<network>.json，而 deploy-full.js 写的是
 *     apps/contracts/deployments/<network>-latest.json → 永远读不到；
 *   - updateNetworksJson 整体替换 networks[network]，丢掉 QuarantineVault
 *     等未映射条目；
 *   - updateSubgraphYaml 把所有 startBlock 全局覆盖成同一个硬编码值
 *     （QuarantineVault 的 11,730,000 会被改写）；
 *   - CONTRACT_MAPPINGS 缺 QuarantineVault。
 *
 * 现在只保留参数解析与转发，真实逻辑在
 * apps/subgraph/scripts/update-config.cjs（唯一权威实现：逐行替换保留注释、
 * 写回后逐项校验、networks.json 只做合并、绝不回退到 implementation 地址）。
 *
 * 用法（保持兼容）：
 *   npx tsx scripts/update-subgraph-config.ts --network=sepolia
 *   npx tsx scripts/update-subgraph-config.ts --network sepolia --from-deployments --dry-run
 */
import { execFileSync } from 'child_process';
import path from 'path';

const SCRIPT = path.join(__dirname, '..', 'apps', 'subgraph', 'scripts', 'update-config.cjs');

const argv = process.argv.slice(2);
const forwarded: string[] = [];
let network = 'sepolia';

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--network') {
    network = argv[++i];
    continue;
  }
  if (a.startsWith('--network=')) {
    network = a.slice('--network='.length);
    continue;
  }
  // 兼容旧参数：现在默认就从部署记录读取，不再需要 --from-deployments
  if (a === '--from-deployments') continue;
  if (a === '--dry-run') {
    forwarded.push('--dry-run');
    continue;
  }
  if (a === '--deployment' || a === '--start-block') {
    forwarded.push(a, argv[++i]);
    continue;
  }
  if (a.startsWith('--deployment=') || a.startsWith('--start-block=')) {
    forwarded.push(a);
    continue;
  }
  // 其他历史参数一律忽略，不再静默改变行为
}

const args = ['--network', network, ...forwarded];

try {
  execFileSync(process.execPath, [SCRIPT, ...args], { stdio: 'inherit' });
} catch (err) {
  const status = (err as { status?: number }).status;
  process.exit(typeof status === 'number' ? status : 1);
}
