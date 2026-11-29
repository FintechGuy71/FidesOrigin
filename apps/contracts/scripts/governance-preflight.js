// Read-only Sepolia governance inventory. No keys and no transactions.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const deployments = require('../../../packages/config/deployments.json');

const current = deployments.networks.sepolia.current;
const roleNames = {
  RiskRegistry: ['DEFAULT_ADMIN_ROLE', 'ADMIN_ROLE', 'ORACLE_ROLE', 'COMPLIANCE_ENGINE_ROLE'],
  MerkleRiskRegistry: ['DEFAULT_ADMIN_ROLE', 'ADMIN_ROLE', 'ORACLE_ROLE', 'RELAYER_ROLE'],
  PolicyEngine: ['DEFAULT_ADMIN_ROLE', 'ADMIN_ROLE', 'RULE_MANAGER_ROLE', 'COMPLIANCE_ENGINE_ROLE'],
  ComplianceEngine: ['DEFAULT_ADMIN_ROLE', 'ADMIN_ROLE', 'OPERATOR_ROLE'],
  FidesOriginTimelock: ['DEFAULT_ADMIN_ROLE', 'PROPOSER_ROLE', 'EXECUTOR_ROLE', 'CANCELLER_ROLE'],
};
const targets = Object.keys(roleNames);
const addressList = value => (value || '').split(',').map(item => item.trim()).filter(Boolean);
const requiredSafeOwners = addressList(process.env.GOVERNANCE_SAFE_OWNERS);
const legacyAdmins = addressList(process.env.GOVERNANCE_LEGACY_ADMINS);
const expectedSafe = process.env.GOVERNANCE_SAFE_ADDRESS;
for (const [label, values] of [['GOVERNANCE_SAFE_OWNERS', requiredSafeOwners], ['GOVERNANCE_LEGACY_ADMINS', legacyAdmins]]) {
  if (new Set(values.map(value => value.toLowerCase())).size !== values.length || values.some(value => !ethers.isAddress(value))) throw new Error(`${label} must contain unique valid addresses`);
}
if (expectedSafe && !ethers.isAddress(expectedSafe)) throw new Error('GOVERNANCE_SAFE_ADDRESS is invalid');

(async () => {
  const request = new ethers.FetchRequest(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com');
  request.setHeader('User-Agent', 'FidesOrigin-Governance-Preflight/1.0');
  const provider = new ethers.JsonRpcProvider(request);
  if ((await provider.getNetwork()).chainId !== 11155111n) throw new Error('Wrong network: expected Sepolia');
  const abi = ['function hasRole(bytes32,address) view returns(bool)'];
  const report = {
    schema: 'fidesorigin-governance-preflight-v1', generatedAt: new Date().toISOString(),
    network: 'sepolia', chainId: 11155111, readOnly: true, transactionSubmitted: false,
    inventoryLimitation: 'These contracts do not implement AccessControlEnumerable; only explicitly supplied addresses are checked. This is not a complete owner census.',
    expectedSafe: expectedSafe || null,
    ownerPolicy: { owners: requiredSafeOwners, threshold: Number(process.env.GOVERNANCE_SAFE_THRESHOLD || 0) },
    legacyAdminsChecked: legacyAdmins,
    contracts: [], safe: null, checks: [],
  };
  for (const name of targets) {
    const address = current[name];
    if (!ethers.isAddress(address) || await provider.getCode(address) === '0x') throw new Error(`Missing configured contract code for ${name}`);
    const contract = new ethers.Contract(address, abi, provider);
    const inventory = { name, address, enumerable: false, roles: [] };
    for (const role of roleNames[name]) {
      const id = role === 'DEFAULT_ADMIN_ROLE' ? ethers.ZeroHash : ethers.id(role);
      const safeHasRole = expectedSafe ? await contract.hasRole(id, expectedSafe) : null;
      const legacyResults = [];
      for (const legacy of legacyAdmins) legacyResults.push({ address: legacy, hasRole: await contract.hasRole(id, legacy) });
      inventory.roles.push({ role, id, safeHasRole, legacyResults });
      if (expectedSafe) report.checks.push({ name: `${name}:${role}:safe-member`, status: safeHasRole ? 'pass' : 'blocked' });
      for (const item of legacyResults) report.checks.push({ name: `${name}:${role}:legacy-revoked:${item.address}`, status: item.hasRole ? 'blocked' : 'pass' });
    }
    report.contracts.push(inventory);
  }
  if (expectedSafe) {
    const safe = new ethers.Contract(expectedSafe, ['function getOwners() view returns(address[])', 'function getThreshold() view returns(uint256)'], provider);
    if (await provider.getCode(expectedSafe) === '0x') throw new Error('Expected governance Safe has no code');
    const owners = (await safe.getOwners()).map(value => ethers.getAddress(value));
    const threshold = Number(await safe.getThreshold());
    report.safe = { address: expectedSafe, owners, threshold };
    const normalized = new Set(owners.map(value => value.toLowerCase()));
    const exactOwners = requiredSafeOwners.length >= 3 && requiredSafeOwners.length === owners.length && requiredSafeOwners.every(value => normalized.has(value.toLowerCase()));
    report.checks.push({ name: 'exact-owner-allowlist', status: exactOwners ? 'pass' : 'blocked' });
    report.checks.push({ name: 'threshold-policy', status: threshold === report.ownerPolicy.threshold && threshold >= 2 && threshold <= owners.length ? 'pass' : 'blocked' });
  } else {
    report.checks.push({ name: 'production-governance-migration', status: 'blocked', reason: 'No verified Safe and explicit owner allowlist supplied; no role change is authorized.' });
  }
  if (!legacyAdmins.length) report.checks.push({ name: 'legacy-admin-revocation', status: 'blocked', reason: 'GOVERNANCE_LEGACY_ADMINS was not supplied; revocation cannot be certified.' });
  report.status = report.checks.some(check => check.status === 'blocked') ? 'blocked' : 'pass';
  const target = path.resolve(process.env.GOVERNANCE_REPORT || path.join(__dirname, '../deployments/sepolia-governance-preflight-latest.json'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, report: target, contracts: report.contracts.length, checks: report.checks.length, transactionSubmitted: false }, null, 2));
})().catch(error => { console.error(`Governance preflight failed: ${error.shortMessage || error.message}`); process.exit(1); });
