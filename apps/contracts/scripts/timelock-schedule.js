/**
 * FidesOrigin — 通过 FidesOriginTimelock 排期 UUPS 升级
 *
 * [P1 FIX] 旧实现的三个致命缺陷：
 *   (a) 排期目标是部署者 EOA（0x5F6Ae278…）而不是 FidesOriginTimelock 合约 ——
 *       对无代码地址发交易会成功（status=1）却什么都没排，脚本照样打印 ✅；
 *   (b) 编码的是 function upgradeTo(address)，但 RiskRegistry/PolicyEngine 是 OZ UUPS，
 *       只暴露 upgradeToAndCall(address,bytes) —— 排期载荷到期执行必然 revert；
 *   (c) 目标代理是已弃用的 v2.1 代地址（packages/config/deployments.json 的 deprecated 段），
 *       且 NEW_IMPLS 在注册表中根本不存在。
 * 现在：地址全部来自 packages/config/deployments.json，逐项校验链上代码、
 * 校验存在匹配的 proposeUpgrade 提案、编码 upgradeToAndCall、任一步失败即以非零码退出。
 *
 * 用法：
 *   # 预检（默认，不发交易）
 *   npx hardhat run scripts/timelock-schedule.js --network sepolia
 *   # 显式确认后排期
 *   npx hardhat run scripts/timelock-schedule.js --network sepolia --confirm
 *
 * 可选环境变量：
 *   NETWORK                        - 注册表网络名，默认 sepolia
 *   TIMELOCK_ADDRESS               - 覆盖注册表中的 FidesOriginTimelock 地址
 *   NEW_IMPL_RISKREGISTRY          - 覆盖 RiskRegistry 的目标实现地址
 *   NEW_IMPL_POLICYENGINE          - 覆盖 PolicyEngine 的目标实现地址
 *   CONFIRM_TIMELOCK_SCHEDULE=1    - 等价于 --confirm
 */

const fs = require('fs');
const path = require('path');
const { ethers } = require('./lib/hardhat-runtime.cjs');

const REGISTRY_PATH = path.join(__dirname, '..', '..', '..', 'packages', 'config', 'deployments.json');
const NETWORK = process.env.NETWORK || 'sepolia';
const TARGETS = ['RiskRegistry', 'PolicyEngine'];

const TIMELOCK_ABI = [
  'function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)',
  'function getMinDelay() view returns (uint256)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function PROPOSER_ROLE() view returns (bytes32)',
];

// UUPS：只暴露 upgradeToAndCall(address,bytes)，没有 upgradeTo(address)。
const UUPS_ABI = [
  'function upgradeToAndCall(address newImplementation, bytes data) payable',
  'function implementationToProposal(address implementation) view returns (bytes32)',
  'function upgradeProposals(bytes32 proposalId) view returns (uint256)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
];

const ADMIN_ROLE = ethers.keccak256(ethers.toUtf8Bytes('ADMIN_ROLE'));
const UUPS_IFACE = new ethers.Interface(['function upgradeToAndCall(address newImplementation, bytes data) payable']);

function fail(message) {
  console.error(`❌ ${message}`);
  process.exit(1);
}

function loadRegistry() {
  if (!fs.existsSync(REGISTRY_PATH)) {
    fail(`Address registry not found: ${REGISTRY_PATH}`);
  }
  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf-8'));
  } catch (error) {
    fail(`Address registry is not valid JSON: ${error.message}`);
  }
  if (!registry || !registry.networks || !registry.networks[NETWORK]) {
    fail(`Network "${NETWORK}" is not in the address registry (have: ${Object.keys((registry && registry.networks) || {}).join(', ')})`);
  }
  const entry = registry.networks[NETWORK];
  if (!entry.current || !entry.current.FidesOriginTimelock) {
    fail(`Registry entry for "${NETWORK}" has no current.FidesOriginTimelock`);
  }
  return entry;
}

/**
 * 读取代理上针对 impl 的待执行升级提案。
 * RiskRegistry 用 implementationToProposal 映射；PolicyEngine 按源码规则
 * proposalId = keccak256(abi.encode(impl, chainId)) 计算。
 */
async function findPendingProposal(proxy, impl, chainId) {
  try {
    const pid = await proxy.implementationToProposal(impl);
    if (!pid || pid === ethers.ZeroHash) return { pid: ethers.ZeroHash, executeAfter: 0n };
    return { pid, executeAfter: await proxy.upgradeProposals(pid) };
  } catch (error) {
    const pid = ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(['address', 'uint256'], [impl, chainId])
    );
    return { pid, executeAfter: await proxy.upgradeProposals(pid) };
  }
}

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  const [signer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();

  const entry = loadRegistry();
  const expectedChainId = BigInt(entry.chainId);

  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  FidesOrigin — Timelock Schedule (UUPS upgrade)');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`Network : ${NETWORK} (chainId=${network.chainId})`);
  console.log(`Signer  : ${signer.address}`);


  // ── 1. 链校验 ──────────────────────────────────────────────────
  if (network.chainId !== expectedChainId) {
    fail(`Wrong network: chainId=${network.chainId}, expected ${expectedChainId} (${NETWORK}). Aborting.`);
  }

  // ── 2. Timelock 地址与链上代码 ────────────────────────────────
  const timelockAddress = process.env.TIMELOCK_ADDRESS || entry.current.FidesOriginTimelock;
  if (!ethers.isAddress(timelockAddress)) {
    fail(`Invalid FidesOriginTimelock address: ${timelockAddress}`);
  }
  const timelockCode = await ethers.provider.getCode(timelockAddress);
  if (!timelockCode || timelockCode === '0x') {
    fail(`FidesOriginTimelock has no code at ${timelockAddress} on chainId=${network.chainId}. Aborting.`);
  }
  console.log(`Timelock: ${timelockAddress}`);

  const timelock = new ethers.Contract(timelockAddress, TIMELOCK_ABI, signer);
  const minDelay = await timelock.getMinDelay();
  const delay = 48 * 3600;
  if (BigInt(delay) < minDelay) {
    fail(`Delay ${delay}s is below the timelock minimum delay ${minDelay}s.`);
  }

  const proposerRole = await timelock.PROPOSER_ROLE();
  if (!await timelock.hasRole(proposerRole, signer.address)) {
    fail(`Signer ${signer.address} does not hold PROPOSER_ROLE on the timelock; cannot schedule.`);
  }

  const confirmed =
    process.argv.includes('--confirm') || process.env.CONFIRM_TIMELOCK_SCHEDULE === '1';
  if (!confirmed) {
    console.log('⚠️  DRY RUN — no transaction was sent (pass --confirm to schedule).');
  }

  // ── 3. 逐个目标排期 ──────────────────────────────────────────
  const results = [];
  for (const name of TARGETS) {
    console.log(`\n━━━ ${name} ━━━`);
    const proxyAddress = entry.current[name];
    const impl =
      process.env[`NEW_IMPL_${name.toUpperCase()}`] ||
      (entry.proxies && entry.proxies[name] ? entry.proxies[name].implementation : undefined);

    if (!proxyAddress || !ethers.isAddress(proxyAddress)) {
      console.error(`  ❌ ${name}: no proxy address in registry current`);
      results.push({ name, ok: false, error: 'missing proxy address' });
      continue;
    }
    if (!impl || !ethers.isAddress(impl)) {
      console.error(`  ❌ ${name}: no target implementation address (set NEW_IMPL_${name.toUpperCase()})`);
      results.push({ name, ok: false, error: 'missing implementation address' });
      continue;
    }

    const proxyCode = await ethers.provider.getCode(proxyAddress);
    if (!proxyCode || proxyCode === '0x') {
      console.error(`  ❌ proxy has no code at ${proxyAddress}`);
      results.push({ name, ok: false, error: 'proxy has no code' });
      continue;
    }
    const implCode = await ethers.provider.getCode(impl);
    if (!implCode || implCode === '0x') {
      console.error(`  ❌ implementation has no code at ${impl}`);
      results.push({ name, ok: false, error: 'implementation has no code' });
      continue;
    }

    const proxy = new ethers.Contract(proxyAddress, UUPS_ABI, signer);

    // 时间锁执行时 msg.sender = timelock，UUPS _authorizeUpgrade 要求 ADMIN_ROLE。
    const timelockIsAdmin = await proxy.hasRole(ADMIN_ROLE, timelockAddress);
    if (!timelockIsAdmin) {
      console.error(`  ❌ timelock ${timelockAddress} does not hold ADMIN_ROLE on ${proxyAddress}; the scheduled upgrade would revert at execution`);
      results.push({ name, ok: false, error: 'timelock lacks ADMIN_ROLE' });
      continue;
    }

    // 必须存在匹配的 proposeUpgrade 提案，否则 upgradeToAndCall 会 revert
    // 'No proposal for implementation'。
    const proposal = await findPendingProposal(proxy, impl, network.chainId);
    if (!proposal.pid || proposal.pid === ethers.ZeroHash || proposal.executeAfter === 0n) {
      console.error(`  ❌ no pending proposeUpgrade(${impl}) proposal on ${proxyAddress}`);
      console.error('     run the proposeUpgrade step first (48h timelock of the UUPS proxy itself)');
      results.push({ name, ok: false, error: 'no pending proposeUpgrade proposal' });
      continue;
    }
    console.log(`  Proxy        : ${proxyAddress}`);
    console.log(`  Implementation: ${impl}`);
    console.log(`  UUPS proposal: ${proposal.pid} (executeAfter ${new Date(Number(proposal.executeAfter) * 1000).toISOString()})`);

    // UUPS 只暴露 upgradeToAndCall(address,bytes)
    const data = UUPS_IFACE.encodeFunctionData('upgradeToAndCall', [impl, '0x']);
    const salt = ethers.id(`${name}_${impl}`);
    console.log(`  Payload      : ${data}`);

    if (!confirmed) {
      console.log('  📝 DRY RUN: would schedule timelock.schedule(...)');
      results.push({ name, ok: true, dryRun: true });
      continue;
    }

    try {
      const tx = await timelock.schedule(proxyAddress, 0, data, ethers.ZeroHash, salt, delay);
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) {
        throw new Error(`schedule transaction failed (status=${receipt ? receipt.status : 'unknown'})`);
      }
      console.log(`  ✅ scheduled — tx: ${receipt.hash}`);
      console.log(`     execute after: ${new Date(Date.now() + delay * 1000).toISOString()}`);
      results.push({ name, ok: true, tx: receipt.hash });
    } catch (error) {
      console.error(`  ❌ schedule failed: ${error.message}`);
      results.push({ name, ok: false, error: error.message });
    }
  }

  // ── 4. 汇总：任一步失败都必须以非零码退出 ─────────────────────
  const failed = results.filter((r) => !r.ok);
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log(`  Total: ${results.length}  Success: ${results.length - failed.length}  Failed: ${failed.length}`);
  if (failed.length > 0) {
    failed.forEach((r) => console.log(`    ❌ ${r.name}: ${r.error}`));
    console.log('  Timelock Schedule FAILED');
    console.log('═══════════════════════════════════════════════════════════════');
    process.exit(1);
  }
  console.log('  Timelock Schedule Complete!');
  if (!confirmed) console.log('  (DRY RUN — nothing was broadcast)');
  console.log('  Set a reminder for 48 hours to execute.');
  console.log('═══════════════════════════════════════════════════════════════');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
