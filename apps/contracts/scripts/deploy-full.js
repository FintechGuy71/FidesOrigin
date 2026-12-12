/**
 * FidesOrigin v3.1.0 — 全新部署脚本（权威合约集）
 *
 * 用法:
 *   npx hardhat run scripts/deploy-full.js --network sepolia
 *   npx hardhat run scripts/deploy-full.js --network hardhat   # 本地验证
 *
 * 部署内容（与 DEPLOYED.md 权威合约集一致）:
 *   UUPS 代理: RiskRegistry → PolicyEngine → ComplianceEngine → FidesCompliance
 *   直  部 署: QuarantineVault, MerkleRiskRegistry, TestUSD, CompliantStableCoin(演示),
 *               PreTransactionGuard（依赖 RiskRegistry，必须在其之后部署）
 *   角色接线: 沿用 v3.0.4 部署的角色矩阵
 *   Guard 接线: FidesCompliance.enableGuard(PreTransactionGuard) ——
 *               使 `guardEnabled && address(guard) != address(0)` 成立，
 *               否则 FidesCompliance 的三处预检会静默 fail-open（BLOCK 被降级为 WARN）
 *
 * 接口适配 v3.1.0 破坏性变更:
 *   - FidesCompliance.initialize: 4 参 → 3 参（移除 quarantineVault 死引用）
 *   - CompliantStableCoin 构造: 4 参 → 3 参（移除 decimals）
 *   - MerkleRiskRegistry: leaf 为 uint8 tier 规范格式，初始 root 用占位值，
 *     生产 root 由 data-sync 经 updateMerkleRootFromOracle 推送（ORACLE_ROLE）
 */

const fs = require('fs');
const path = require('path');
const hre = require('./lib/hardhat-runtime.cjs');
const { ethers, upgrades } = hre;

const VERSION = 'v3.1.0';

// 占位 Merkle root（非零即可通过构造校验；真实 root 由 data-sync 管道推送）
const PLACEHOLDER_MERKLE_ROOT = ethers.keccak256(
  ethers.toUtf8Bytes('FidesOrigin-v3.1.0-initial-empty-tree')
);

const deploymentResults = {
  version: VERSION,
  timestamp: new Date().toISOString(),
  contracts: {},
  roles: {},
};

function record(name, address, extra = {}) {
  deploymentResults.contracts[name] = { address, ...extra };
  console.log(`    ↳ ${name}: ${address}`);
}

async function deployProxyWithInit(name, args) {
  console.log(`  ▶ ${name} (UUPS proxy + initialize)`);
  const Factory = await ethers.getContractFactory(name);
  const proxy = await upgrades.deployProxy(Factory, args, {
    initializer: 'initialize',
    unsafeAllow: ['constructor'],
  });
  await proxy.waitForDeployment();
  const address = await proxy.getAddress();
  const { readImplementationAddress } = require('./lib/proxy.cjs');
  const impl = await readImplementationAddress(ethers.provider, address);
  record(name, address, { type: 'UUPS proxy', implementation: impl, initArgs: args.length });
  return address;
}

async function deployDirect(name, args = []) {
  console.log(`  ▶ ${name} (direct)`);
  const Factory = await ethers.getContractFactory(name);
  const contract = await Factory.deploy(...args);
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  record(name, address, { type: 'direct' });
  return address;
}

/**
 * 部署 Diamond 架构的合规引擎（DiamondComplianceEngine + facets）。
 *
 * 背景：审计修复后标准 ComplianceEngine 实现达 26.8KB，超过 EIP-170 的
 * 24576 字节上限（旧版链上实现仅剩 235 字节余量）。Diamond 分片架构正是
 * 为此存在（见 DEPLOYED.md 权威合约集），本部署采用 Diamond 版引擎。
 *
 * 选择器全局去重：多个 facet 继承 OZ AccessControl/Pausable 产生相同
 * 选择器，LibDiamond.addFunctions 对重复选择器 revert，必须保证每个
 * 选择器只注册到一个 facet（先到先得）。
 */
async function deployDiamondEngine(riskRegistry, policyEngine, signer) {
  console.log('  ▶ DiamondComplianceEngine (Diamond + 6 facets)');

  const facetNames = [
    'DiamondCutFacet',
    'DiamondLoupeFacet',
    'ComplianceCoreFacet',
    'AssetComplianceFacet',
    'WalletComplianceFacet',
    'AdminFacet',
  ];

  const facetAddresses = {};
  for (const name of facetNames) {
    const Factory = await ethers.getContractFactory(name);
    const facet = await Factory.deploy();
    await facet.waitForDeployment();
    facetAddresses[name] = await facet.getAddress();
    console.log(`    facet ${name}: ${facetAddresses[name]}`);
  }

  // 选择器计算 + 全局去重
  const getSelectors = (abi) => {
    const iface = new ethers.Interface(abi);
    const out = [];
    for (const frag of iface.fragments) {
      if (frag.type !== 'function' || frag.name === 'initialize') continue;
      out.push(frag.selector);
    }
    return out;
  };
  const seen = new Set();
  const dedupe = (sels) => sels.filter((s) => !seen.has(s) && seen.add(s));

  const cuts = [];
  for (const name of facetNames) {
    if (name === 'DiamondCutFacet') continue; // 在构造初始 cut 中处理
    const artifact = await hre.artifacts.readArtifact(name);
    const unique = dedupe(getSelectors(artifact.abi));
    if (unique.length === 0) continue;
    cuts.push({ facetAddress: facetAddresses[name], action: 0, functionSelectors: unique });
  }
  const diamondCutArtifact = await hre.artifacts.readArtifact('DiamondCutFacet');
  const diamondCutSelectors = dedupe(getSelectors(diamondCutArtifact.abi));

  const initialCuts = [
    { facetAddress: facetAddresses.DiamondCutFacet, action: 0, functionSelectors: diamondCutSelectors },
    ...cuts,
  ];
  console.log(`    注册选择器总数: ${seen.size}`);

  // AdminFacet.initialize(riskRegistry, policyEngine, admin)
  const adminArtifact = await hre.artifacts.readArtifact('AdminFacet');
  const adminIface = new ethers.Interface(adminArtifact.abi);
  const initCalldata = adminIface.encodeFunctionData('initialize', [
    riskRegistry,
    policyEngine,
    signer.address,
  ]);

  const Diamond = await ethers.getContractFactory('DiamondComplianceEngine');
  const diamond = await Diamond.deploy(
    signer.address,
    initialCuts,
    facetAddresses.AdminFacet,
    initCalldata,
    { gasLimit: 8000000 }
  );
  await diamond.waitForDeployment();
  const diamondAddr = await diamond.getAddress();
  record('DiamondComplianceEngine', diamondAddr, { type: 'diamond', facets: facetAddresses });
  return diamondAddr;
}

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  const [signer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const networkName = network.name === 'unknown' && Number(network.chainId) === 31337
    ? 'hardhat'
    : network.name;

  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`  FidesOrigin ${VERSION} — Fresh Deployment`);
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`  Network : ${networkName} (chainId=${network.chainId})`);
  console.log(`  Deployer: ${signer.address}`);

  const balance = await ethers.provider.getBalance(signer.address);
  console.log(`  Balance : ${ethers.formatEther(balance)} ETH`);

  if (networkName !== 'hardhat' && balance < ethers.parseEther('0.05')) {
    throw new Error('Insufficient balance: need at least 0.05 ETH for deployment');
  }

  // [SAFETY] 链白名单：只允许本地 hardhat 与 Sepolia。hardhat.config.ts 目前只有这两个
  // profile，但新增一行 mainnet profile 就会让本脚本变成真实主网部署。
  const ALLOWED_CHAIN_IDS = new Set([31337n, 11155111n]);
  if (!ALLOWED_CHAIN_IDS.has(network.chainId)) {
    throw new Error(
      `Refusing to deploy on chainId=${network.chainId}. ` +
      'Allowed: 31337 (local hardhat), 11155111 (Sepolia).'
    );
  }
  // [SAFETY] 非本地链必须显式确认，避免误跑。
  if (network.chainId !== 31337n && process.env.CONFIRM_DEPLOY !== String(network.chainId)) {
    throw new Error(
      `Refusing to deploy on chainId=${network.chainId} without explicit confirmation. ` +
      `Set CONFIRM_DEPLOY=${network.chainId} to proceed.`
    );
  }

  // ═══ Phase 1: UUPS 代理合约（按依赖顺序）═══
  console.log('\n━━━ Phase 1: UUPS Proxies ━━━');

  const riskRegistry = await deployProxyWithInit('RiskRegistry', [signer.address]);
  const policyEngine = await deployProxyWithInit('PolicyEngine', [signer.address, riskRegistry]);

  // ═══ Phase 2: Diamond 合规引擎 ═══
  console.log('\n━━━ Phase 2: Diamond Compliance Engine ━━━');

  const complianceEngine = await deployDiamondEngine(riskRegistry, policyEngine, signer);

  // v3.1.0: initialize 3 参（quarantineVault 死引用已移除）
  const fidesCompliance = await deployProxyWithInit('FidesCompliance', [
    complianceEngine,
    riskRegistry,
    policyEngine,
  ]);

  // ═══ Phase 3: 直接部署合约 ═══
  console.log('\n━━━ Phase 3: Direct Contracts ━━━');

  const quarantineVault = await deployDirect('QuarantineVault');
  const merkleRiskRegistry = await deployDirect('MerkleRiskRegistry', [PLACEHOLDER_MERKLE_ROOT]);
  const testUsd = await deployDirect('TestUSD');

  // [P0-E FIX] PreTransactionGuard —— 交易执行前的最后一道拦截闸门。
  //   依赖：RiskRegistry（Phase 1 已部署，传入其代理地址）。
  //   缺失后果：FidesCompliance 的三处 Guard 调用点均以
  //   `guardEnabled && address(guard) != address(0)` 为前提，未配置时静默 fail-open，
  //   BLOCK 判定被降级为 WARN，制裁地址可照常转账。
  const preTransactionGuard = await deployDirect('PreTransactionGuard', [riskRegistry]);

  // v3.1.0: 构造 3 参（decimals 已移除）
  const fUsd = await deployDirect('CompliantStableCoin', [
    'FidesOrigin USD',
    'fUSD',
    complianceEngine,
  ]);

  // ═══ Phase 4: 角色接线（沿用 v3.0.4 部署矩阵）═══
  console.log('\n━━━ Phase 4: Role Wiring ━━━');

  const ORACLE_ROLE = ethers.keccak256(ethers.toUtf8Bytes('ORACLE_ROLE'));
  const COMPLIANCE_ENGINE_ROLE = ethers.keccak256(ethers.toUtf8Bytes('COMPLIANCE_ENGINE_ROLE'));
  const OPERATOR_ROLE = ethers.keccak256(ethers.toUtf8Bytes('OPERATOR_ROLE'));

  const registry = await ethers.getContractAt('RiskRegistry', riskRegistry);
  const policy = await ethers.getContractAt('PolicyEngine', policyEngine);
  // Diamond 引擎：grantRole 等角色函数由 BaseFacet 存储提供（经任一 facet
  // 的 ABI 调用均可路由），此处用 AdminFacet 的 ABI 绑定 Diamond 地址
  const adminArtifact = await hre.artifacts.readArtifact('AdminFacet');
  const engine = new ethers.Contract(complianceEngine, adminArtifact.abi, signer);

  const grantAndRecord = async (label, contract, role, account, resultsKey) => {
    const tx = await contract.grantRole(role, account);
    await tx.wait();
    (deploymentResults.roles[resultsKey] ||= []).push(account);
    console.log(`  ✅ ${label}`);
  };

  // Diamond 引擎：审计修复 L-9 后角色管理走 grantRoleWithReason（带事件留痕）
  const grantWithReason = async (label, role, account, resultsKey) => {
    const tx = await engine.grantRoleWithReason(role, account, 'v3.1.0 deployment wiring');
    await tx.wait();
    (deploymentResults.roles[resultsKey] ||= []).push(account);
    console.log(`  ✅ ${label}`);
  };

  await grantAndRecord('RiskRegistry.ORACLE_ROLE → ComplianceEngine(Diamond)', registry, ORACLE_ROLE, complianceEngine, 'RiskRegistry.ORACLE_ROLE');
  await grantAndRecord('RiskRegistry.ORACLE_ROLE → deployer', registry, ORACLE_ROLE, signer.address, 'RiskRegistry.ORACLE_ROLE');
  await grantAndRecord('PolicyEngine.COMPLIANCE_ENGINE_ROLE → ComplianceEngine(Diamond)', policy, COMPLIANCE_ENGINE_ROLE, complianceEngine, 'PolicyEngine.COMPLIANCE_ENGINE_ROLE');

  // [P0-H FIX] PolicyEngine.complianceEngine 必须接线。
  //   evaluatePolicy（4 参 public view 与 3 参 COMPLIANCE_ENGINE_ROLE 版）首行即
  //   `if (address(complianceEngine) == address(0)) revert EngineNotSet();`，
  //   而本脚本此前只授予 COMPLIANCE_ENGINE_ROLE、从不调用 setComplianceEngine，
  //   导致 evaluatePolicy 在任何真实部署中恒定 revert（线上 Sepolia 已实测：
  //   complianceEngine() == 0x0，evaluatePolicy(...) → execution reverted）。
  //   测试夹具（test/PolicyEngine.rules.test.js:83、test/R2AuditFixes.test.js:299）显式接线，
  //   因此全绿测试掩盖了该部署缺口。
  const setPolicyEngineTx = await policy.setComplianceEngine(complianceEngine);
  await setPolicyEngineTx.wait();
  console.log('  ✅ PolicyEngine.setComplianceEngine → ' + complianceEngine);
  await grantWithReason('ComplianceEngine(Diamond).OPERATOR_ROLE → deployer', OPERATOR_ROLE, signer.address, 'ComplianceEngine.OPERATOR_ROLE');
  // [P0 FIX] 引擎以调用者身份授权（ComplianceCoreFacet.checkTransferWithDeadline:
  // msg.sender == from || hasRole(OPERATOR_ROLE, msg.sender)）。FidesCompliance 作为合约
  // 调用引擎时 msg.sender 是合约本身，既不是 from 也不持有 OPERATOR_ROLE，
  // 导致所有非白名单路径恒定 revert UnauthorizedCaller。必须在部署时显式授予。
  await grantWithReason('ComplianceEngine(Diamond).OPERATOR_ROLE → FidesCompliance', OPERATOR_ROLE, fidesCompliance, 'ComplianceEngine.OPERATOR_ROLE');
  // [AUDIT 2026-12-07] fUSD 必须持有引擎 OPERATOR_ROLE。AssetComplianceFacet.validateTransfer
  //   首行即 `if (msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender)) revert UnauthorizedCaller`；
  //   fUSD 作为合约调用时 msg.sender 是代币本身，既不是 from 也不持角色 →
  //   CompliantStableCoin.simulateTransfer 的引擎调用恒 revert，catch 分支恒返回
  //   (true, ALLOW, "engine check skipped")，预检对任何地址都报「可执行」。
  await grantWithReason('ComplianceEngine(Diamond).OPERATOR_ROLE → fUSD', OPERATOR_ROLE, fUsd, 'ComplianceEngine.OPERATOR_ROLE');

  // MerkleRiskRegistry 的 ORACLE_ROLE 已在构造中授予 deployer（data-sync 签名者
  // 生产环境应替换为独立 KMS 密钥，见 DEPLOYED.md 检查清单）

  // [P0-E FIX] Guard 接线 —— 必须让 guardEnabled && address(guard) != address(0) 成立。
  //   enableGuard() 同时设置地址并置位 guardEnabled（见 FidesCompliance.enableGuard）。
  //   FidesCompliance 的 deployer 在 initialize 中已获得 ADMIN_ROLE，故可调用。
  const fcGuard = await ethers.getContractAt('FidesCompliance', fidesCompliance);
  const enableGuardTx = await fcGuard.enableGuard(preTransactionGuard);
  await enableGuardTx.wait();
  console.log('  ✅ FidesCompliance.enableGuard → ' + preTransactionGuard);

  // [P0-E FIX] Guard 自身的 ADMIN_ROLE：PreTransactionGuard 构造只授予
  //   DEFAULT_ADMIN_ROLE 与 OPERATOR_ROLE，而 setBlockThreshold/setWarnThreshold
  //   要求 ADMIN_ROLE → 无持有者时阈值永远无法调整（只能沿用 80/50 默认值）。
  //   这里显式授予 deployer，使阈值治理可用。
  const guardContract = await ethers.getContractAt('PreTransactionGuard', preTransactionGuard);
  const GUARD_ADMIN_ROLE = ethers.keccak256(ethers.toUtf8Bytes('ADMIN_ROLE'));
  await guardContract.grantRole(GUARD_ADMIN_ROLE, signer.address);
  (deploymentResults.roles['PreTransactionGuard.ADMIN_ROLE'] ||= []).push(signer.address);
  console.log('  ✅ PreTransactionGuard.ADMIN_ROLE → deployer');

  // ═══ Phase 5: 冒烟验证 ═══
  console.log('\n━━━ Phase 5: Smoke Tests ━━━');

  const fc = await ethers.getContractAt('FidesCompliance', fidesCompliance);
  const regView = await ethers.getContractAt('RiskRegistry', riskRegistry);
  const merkle = await ethers.getContractAt('MerkleRiskRegistry', merkleRiskRegistry);

  for (const [name, details] of Object.entries(deploymentResults.contracts)) {
    if (await ethers.provider.getCode(details.address) === '0x') {
      throw new Error(`${name} has no deployed code at ${details.address}`);
    }
  }
  const profile = await regView.getProfile(signer.address);
  if (profile.exists !== false || profile.sanctioned !== false) {
    throw new Error('A new deployer must not have a pre-populated risk profile');
  }
  console.log('  RiskRegistry deployer profile: absent and not sanctioned');
  const root = await merkle.merkleRoot();
  if (root !== PLACEHOLDER_MERKLE_ROOT) throw new Error('Unexpected initial Merkle root');
  console.log('  MerkleRiskRegistry: reviewed placeholder root (not production risk data)');
  const isAdmin = await fc.hasRole(await fc.DEFAULT_ADMIN_ROLE(), signer.address);
  if (!isAdmin) throw new Error('FidesCompliance deployer lacks DEFAULT_ADMIN_ROLE');
  if (await fc.complianceEngine() !== complianceEngine || await fc.riskRegistry() !== riskRegistry ||
      await fc.policyEngine() !== policyEngine) {
    throw new Error('FidesCompliance dependency wiring does not match the deployment');
  }
  if (!await registry.hasRole(ORACLE_ROLE, complianceEngine) ||
      !await policy.hasRole(COMPLIANCE_ENGINE_ROLE, complianceEngine) ||
      !await engine.hasRole(OPERATOR_ROLE, signer.address)) {
    throw new Error('Deployment role wiring verification failed');
  }

  // [P0-H FIX] 静态断言：PolicyEngine.complianceEngine 必须已接线，
  //   否则 evaluatePolicy 恒定 revert EngineNotSet。
  const wiredPolicyEngine = await policy.complianceEngine();
  if (wiredPolicyEngine.toLowerCase() !== complianceEngine.toLowerCase()) {
    throw new Error(
      `PolicyEngine.complianceEngine is ${wiredPolicyEngine}, expected ${complianceEngine} — ` +
      'evaluatePolicy would always revert EngineNotSet'
    );
  }
  // [P0 FIX] 静态断言：engine 上的 OPERATOR_ROLE 必须已授予 FidesCompliance。
  // 缺失时 FidesCompliance → engine 的每一次调用都会 revert UnauthorizedCaller。
  if (!await engine.hasRole(OPERATOR_ROLE, fidesCompliance)) {
    throw new Error(
      'ComplianceEngine(Diamond).OPERATOR_ROLE is NOT granted to FidesCompliance ' +
      `(${fidesCompliance}) — every FidesCompliance → engine call would revert UnauthorizedCaller`
    );
  }
  // [AUDIT 2026-12-07] 同理断言 fUSD：缺失时 simulateTransfer 恒返回 ALLOW。
  if (!await engine.hasRole(OPERATOR_ROLE, fUsd)) {
    throw new Error(
      'ComplianceEngine(Diamond).OPERATOR_ROLE is NOT granted to fUSD ' +
      `(${fUsd}) — CompliantStableCoin.simulateTransfer would always report ALLOW`
    );
  }
  // [P0-E FIX] 静态断言：Guard 必须已接线并启用，否则 FidesCompliance 的三处
  //   Guard 调用点（previewTransaction / evaluateTransaction / _checkAndExecuteTransaction）
  //   会因 guardEnabled == false 而静默 fail-open。
  const guardAddr = await fc.guard();
  if (guardAddr.toLowerCase() !== preTransactionGuard.toLowerCase()) {
    throw new Error(`FidesCompliance.guard is ${guardAddr}, expected ${preTransactionGuard}`);
  }
  if (await fc.guardEnabled() !== true) {
    throw new Error('FidesCompliance.guardEnabled is false — guard calls would silently fail open');
  }
  const guardRiskRegistry = await guardContract.riskRegistry();
  if (guardRiskRegistry.toLowerCase() !== riskRegistry.toLowerCase()) {
    throw new Error(`PreTransactionGuard.riskRegistry is ${guardRiskRegistry}, expected ${riskRegistry}`);
  }
  console.log('  PreTransactionGuard wired and enabled (guardEnabled == true, riskRegistry matches)');
  console.log('  FidesCompliance dependencies and deployment roles verified');
  console.log('  ComplianceEngine(Diamond).OPERATOR_ROLE → FidesCompliance: granted');
  const loupeArtifact = await hre.artifacts.readArtifact('DiamondLoupeFacet');
  const loupe = new ethers.Contract(complianceEngine, loupeArtifact.abi, signer);
  const facetList = await loupe.facetAddresses();
  if (facetList.length !== 6 || new Set(facetList.map((address) => address.toLowerCase())).size !== 6) {
    throw new Error(`Expected 6 unique Diamond facets, got ${facetList.length}`);
  }
  console.log('  Diamond: 6 unique facets verified');

  // ═══ Phase 6: 保存部署记录 ═══
  console.log('\n━━━ Phase 6: Save Deployment Record ━━━');

  deploymentResults.network = networkName;
  deploymentResults.chainId = Number(network.chainId);
  deploymentResults.deployer = signer.address;
  deploymentResults.merkleRoot = {
    initial: PLACEHOLDER_MERKLE_ROOT,
    note: '占位 root；生产 root 由 data-sync 经 updateMerkleRootFromOracle 推送',
  };

  // [AUDIT 2026-12-07 05-P2] 原路径硬编码为仓库内 deployments/，导致 DeploymentScriptSafety
  // 的单测每跑一次就往工作树写两个文件（已实证堆积 51 个 hardhat-v3.1.0-*.json +
  // hardhat-latest.json）。允许用 DEPLOYMENTS_DIR 覆写；未设置时行为与原来完全一致。
  const deploymentsDir = process.env.DEPLOYMENTS_DIR
    ? path.resolve(process.env.DEPLOYMENTS_DIR)
    : path.join(__dirname, '..', 'deployments');
  fs.mkdirSync(deploymentsDir, { recursive: true });
  const outFile = path.join(deploymentsDir, `${networkName}-${VERSION}-${Date.now()}.json`);
  fs.writeFileSync(outFile, JSON.stringify(deploymentResults, null, 2));
  const latestFile = path.join(deploymentsDir, `${networkName}-latest.json`);
  fs.writeFileSync(latestFile, JSON.stringify(deploymentResults, null, 2));
  console.log(`  ✅ Record: ${outFile}`);
  console.log(`  ✅ Latest: ${latestFile}`);

  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log(`  ${VERSION} Deployment Complete`);
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('\n后续步骤:');
  console.log('  1. 更新 subgraph 配置指向新地址并重新部署');
  console.log('  2. Etherscan 验证合约');
  console.log('  3. 更新 demo 页面 / data-sync 的地址引用');
  console.log('  4. data-sync 推送真实 Merkle root');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('\n❌ Deployment failed:', error);
    process.exit(1);
  });
