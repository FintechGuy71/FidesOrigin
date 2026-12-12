#!/usr/bin/env node
/**
 * FidesOrigin — 补救脚本：为已部署系统补授 ComplianceEngine(Diamond).OPERATOR_ROLE → FidesCompliance
 *
 * 背景（审计 P0）：
 *   ComplianceCoreFacet.checkTransferWithDeadline / checkTransfer 以调用者身份授权
 *   （msg.sender == from || hasRole(OPERATOR_ROLE, msg.sender)）。FidesCompliance 合约
 *   调用引擎时 msg.sender 是合约本身，既不是 from 也不持有 OPERATOR_ROLE，
 *   导致所有非白名单路径恒定 revert UnauthorizedCaller。
 *   deploy-full.js 现已在部署时授予；本脚本用于修复**已经部署**的系统。
 *
 * 用法：
 *   # 1) 预检（默认，不发交易）
 *   npx hardhat run scripts/grant-fidescompliance-operator-role.js --network sepolia
 *   # 2) 显式确认后执行
 *   npx hardhat run scripts/grant-fidescompliance-operator-role.js --network sepolia --confirm
 *
 * 可选环境变量：
 *   NETWORK              - 注册表中的网络名，默认 sepolia
 *   COMPLIANCE_ENGINE    - 覆盖注册表中的 Diamond 地址
 *   FIDES_COMPLIANCE     - 覆盖注册表中的 FidesCompliance 地址
 *   CONFIRM_OPERATOR_ROLE=1 - 等价于 --confirm
 *
 * 幂等：角色已授予时直接退出 0，不发任何交易。
 */

const fs = require('fs');
const path = require('path');
const hre = require('./lib/hardhat-runtime.cjs');
const { ethers } = hre;

const REGISTRY_PATH = path.join(__dirname, '..', '..', '..', 'packages', 'config', 'deployments.json');

// Diamond（AdminFacet）ABI：Diamond 只暴露 grantRoleWithReason / revokeRoleWithReason，
// 没有 OZ AccessControl 的 grantRole / revokeRole（BaseFacet 内部 _grantRole/_revokeRole）。
const ADMIN_FACET_ABI = [
  'function grantRoleWithReason(bytes32 role, address account, string reason)',
  'function revokeRoleWithReason(bytes32 role, address account, string reason)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function getRoleAdmin(bytes32 role) view returns (bytes32)',
  'function ADMIN_ROLE() view returns (bytes32)',
  'function OPERATOR_ROLE() view returns (bytes32)',
  'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
];

const LOUPE_ABI = ['function facets() view returns (tuple(address facetAddress, bytes4[] functionSelectors)[])'];

function fail(message) {
  console.error(`❌ ${message}`);
  process.exit(1);
}

function readRegistry() {
  if (!fs.existsSync(REGISTRY_PATH)) {
    fail(`Address registry not found: ${REGISTRY_PATH}`);
  }
  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf-8'));
  } catch (error) {
    fail(`Address registry is not valid JSON: ${error.message}`);
  }
  if (!registry || !registry.networks || typeof registry.networks !== 'object') {
    fail('Address registry has no "networks" object');
  }
  return registry;
}

async function main() {
  await hre.initializeHardhat();
  const [signer] = await ethers.getSigners();

  const registry = readRegistry();
  const networkName = process.env.NETWORK || 'sepolia';
  const entry = registry.networks[networkName];
  if (!entry) {
    fail(`Network "${networkName}" is not in the address registry (have: ${Object.keys(registry.networks).join(', ')})`);
  }
  if (!entry.current || typeof entry.current !== 'object') {
    fail(`Registry entry for "${networkName}" has no "current" section`);
  }

  const diamondAddress = process.env.COMPLIANCE_ENGINE || entry.current.ComplianceEngine;
  const fidesCompliance = process.env.FIDES_COMPLIANCE || entry.current.FidesCompliance;
  if (!diamondAddress || !ethers.isAddress(diamondAddress)) {
    fail(`Invalid ComplianceEngine (Diamond) address: ${diamondAddress}`);
  }
  if (!fidesCompliance || !ethers.isAddress(fidesCompliance)) {
    fail(`Invalid FidesCompliance address: ${fidesCompliance}`);
  }

  const network = await ethers.provider.getNetwork();
  const expectedChainId = BigInt(entry.chainId);
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  FidesOrigin — Grant OPERATOR_ROLE to FidesCompliance');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`Network        : ${networkName} (chainId=${network.chainId})`);
  console.log(`Signer         : ${signer.address}`);
  console.log(`Diamond        : ${diamondAddress}`);
  console.log(`FidesCompliance: ${fidesCompliance}`);
  console.log('');

  // ── 1. 链校验 ──────────────────────────────────────────────────────
  if (network.chainId !== expectedChainId) {
    fail(
      `Wrong network: chainId=${network.chainId}, expected ${expectedChainId} (${networkName}). Aborting.`
    );
  }

  // ── 2. 目标必须是有代码的合约 ──────────────────────────────────────
  for (const [label, address] of [['ComplianceEngine(Diamond)', diamondAddress], ['FidesCompliance', fidesCompliance]]) {
    const code = await ethers.provider.getCode(address);
    if (!code || code === '0x') {
      fail(`${label} has no code at ${address} on chainId=${network.chainId}. Aborting.`);
    }
  }

  // ── 3. 确认目标是 Diamond（facets() 可读）─────────────────────────
  const loupe = new ethers.Contract(diamondAddress, LOUPE_ABI, ethers.provider);
  try {
    const facets = await loupe.facets();
    if (!Array.isArray(facets) || facets.length === 0) {
      fail(`${diamondAddress} does not look like a Diamond (no facets registered). Aborting.`);
    }
    console.log(`  Diamond facets: ${facets.length}`);
  } catch (error) {
    fail(`${diamondAddress} is not a Diamond (facets() failed: ${error.message}). Aborting.`);
  }

  const engine = new ethers.Contract(diamondAddress, ADMIN_FACET_ABI, signer);
  const OPERATOR_ROLE = await engine.OPERATOR_ROLE();
  const ADMIN_ROLE = await engine.ADMIN_ROLE();

  // ── 4. 当前状态 ────────────────────────────────────────────────────
  const alreadyGranted = await engine.hasRole(OPERATOR_ROLE, fidesCompliance);
  if (alreadyGranted) {
    console.log(`✅ ${fidesCompliance} already holds OPERATOR_ROLE on ${diamondAddress}. Nothing to do.`);
    return;
  }

  const isAdmin = await engine.hasRole(ADMIN_ROLE, signer.address);
  if (!isAdmin) {
    fail(`Signer ${signer.address} does not hold ADMIN_ROLE on ${diamondAddress}; cannot grant OPERATOR_ROLE.`);
  }

  const confirmed =
    process.argv.includes('--confirm') || process.env.CONFIRM_OPERATOR_ROLE === '1';
  if (!confirmed) {
    console.log('⚠️  DRY RUN — no transaction was sent.');
    console.log(`   Would call grantRoleWithReason(OPERATOR_ROLE, ${fidesCompliance}) on ${diamondAddress}`);
    console.log('   Re-run with --confirm (or CONFIRM_OPERATOR_ROLE=1) to apply.');
    console.log('   Until then, every FidesCompliance → engine call still reverts UnauthorizedCaller.');
    process.exit(1);
  }

  // ── 5. 授予并校验 ──────────────────────────────────────────────────
  const reason = 'P0 fix: FidesCompliance needs OPERATOR_ROLE to call the compliance engine';
  const tx = await engine.grantRoleWithReason(OPERATOR_ROLE, fidesCompliance, reason);
  console.log(`  tx: ${tx.hash}`);
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) {
    fail(`Grant transaction failed (status=${receipt ? receipt.status : 'unknown'}).`);
  }

  const granted = await engine.hasRole(OPERATOR_ROLE, fidesCompliance);
  if (!granted) {
    fail(`Transaction confirmed but ${fidesCompliance} still does not hold OPERATOR_ROLE on ${diamondAddress}.`);
  }
  console.log(`✅ OPERATOR_ROLE granted to ${fidesCompliance} (tx: ${receipt.hash})`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('❌ Failed:', error.message || error);
    process.exit(1);
  });
