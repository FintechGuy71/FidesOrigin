'use strict';

const { ethers } = require('ethers');
const { SAFE_ADDRESSES } = require('./safe-constants.cjs');
const { reviewDependencies } = require('./governance-dependencies.cjs');
const { readProxies, readDiamond, readControls } = require('./governance-upgrades.cjs');
const {
  address,
  addresses,
  finalizedReader,
  readHistory,
  deploymentHistory,
} = require('./governance-state.cjs');

// Include direct write helpers as well as AccessControl grants. The Diamond owner and
// Timelock emergency operators have separate authority outside the standard role graph.
const roles = {
  RiskRegistry: ['ADMIN_ROLE', 'ORACLE_ROLE', 'COMPLIANCE_ENGINE_ROLE'],
  MerkleRiskRegistry: ['ADMIN_ROLE', 'ORACLE_ROLE', 'RELAYER_ROLE'],
  PolicyEngine: ['ADMIN_ROLE', 'RULE_MANAGER_ROLE', 'COMPLIANCE_ENGINE_ROLE'],
  ComplianceEngine: ['ADMIN_ROLE', 'OPERATOR_ROLE'],
  FidesCompliance: ['ADMIN_ROLE', 'OPERATOR_ROLE'],
  PreTransactionGuard: ['ADMIN_ROLE', 'OPERATOR_ROLE'],
  QuarantineVault: ['QUARANTINE_ROLE', 'AUDITOR_ROLE', 'RELEASE_ROLE', 'EMERGENCY_ROLE'],
  FidesOriginTimelock: ['PROPOSER_ROLE', 'EXECUTOR_ROLE', 'CANCELLER_ROLE', 'EMERGENCY_OPERATOR'],
  TestUSD: ['ADMIN_ROLE', 'OPERATOR_ROLE', 'VIEWER_ROLE'],
  CompliantStableCoin: ['MINTER_ROLE', 'BURNER_ROLE', 'COMPLIANCE_ADMIN_ROLE'],
};

function roleId(role) {
  if (role === 'EMERGENCY_OPERATOR') return null;
  return role === 'DEFAULT_ADMIN_ROLE' ? ethers.ZeroHash : ethers.id(role);
}

async function readRole(reader, inventory, role, report, events, allowlist, current) {
  const target = inventory.address;
  const id = roleId(role);
  const has = (account) =>
    id === null
      ? reader.call(target, 'emergencyOperators(address) view returns (bool)', account)
      : reader.call(target, 'hasRole(bytes32,address) view returns (bool)', id, account);
  const admin =
    id === null
      ? ethers.ZeroHash
      : await reader.call(target, 'getRoleAdmin(bytes32) view returns (bytes32)', id);
  const expected = allowlist === undefined ? null : addresses(allowlist);
  const candidates = new Set([
    ...(expected ?? []),
    ...events.keys(),
    ...report.legacyAdminsChecked,
  ]);
  if (report.expectedSafe) candidates.add(report.expectedSafe);
  if (role === 'EXECUTOR_ROLE') candidates.add(ethers.ZeroAddress);
  const mandatory = [];
  if (inventory.name === 'ComplianceEngine' && role === 'OPERATOR_ROLE') {
    mandatory.push(address(current.FidesCompliance), address(current.CompliantStableCoin));
  }
  if (inventory.name === 'PolicyEngine' && role === 'COMPLIANCE_ENGINE_ROLE') {
    mandatory.push(address(current.ComplianceEngine));
  }
  for (const member of mandatory) candidates.add(member);
  const members = [];
  let disagreement = false;
  for (const account of candidates) {
    const active = await has(account);
    if (active) members.push(account);
    if ((events.get(account) ?? false) !== active) disagreement = true;
  }
  const legacyResults = report.legacyAdminsChecked.map((account) => ({
    address: account,
    hasRole: members.includes(account),
  }));
  const safeHasRole = report.expectedSafe ? members.includes(report.expectedSafe) : null;
  const additionalAdmin = ['ComplianceEngine', 'PolicyEngine', 'FidesCompliance'].includes(
    inventory.name
  )
    ? roleId('ADMIN_ROLE')
    : null;
  // These two contracts assign explicit role administrators at initialization.
  const requiredAdmin =
    (inventory.name === 'FidesCompliance' && role !== 'DEFAULT_ADMIN_ROLE') ||
    (inventory.name === 'TestUSD' && ['OPERATOR_ROLE', 'VIEWER_ROLE'].includes(role))
      ? roleId('ADMIN_ROLE')
      : ethers.ZeroHash;
  const grantAuthorities =
    inventory.name === 'ComplianceEngine'
      ? [additionalAdmin]
      : [...new Set([admin, additionalAdmin].filter(Boolean))];
  let status = inventory.history.status === 'pass' && expected ? 'pass' : 'unknown';
  if (
    admin !== requiredAdmin ||
    (disagreement && inventory.history.status === 'pass') ||
    legacyResults.some((item) => item.hasRole) ||
    members.includes(ethers.ZeroAddress) ||
    mandatory.some((account) => !members.includes(account)) ||
    (expected && (expected.length !== members.length || members.some((a) => !expected.includes(a))))
  ) {
    status = 'blocked';
  }
  return {
    role,
    id,
    admin,
    requiredAdmin,
    missingDependencies: mandatory
      .filter((account) => !members.includes(account))
      .map((account) => Object.keys(current).find((name) => current[name] === account)),
    additionalAdmin,
    grantAuthorities,
    safeHasRole,
    legacyResults,
    members,
    expected,
    status,
    eventAgreement: inventory.history.status === 'pass' ? !disagreement : null,
  };
}

async function inspectSafe(reader, report, check) {
  const target = report.expectedSafe;
  if (!target) return check('safe:identity', 'unknown');
  try {
    const code = await reader.getCode(target);
    if (code === '0x') return check('safe:identity', 'blocked');
    const owners = addresses(await reader.call(target, 'getOwners() view returns (address[])'));
    const threshold = Number(await reader.call(target, 'getThreshold() view returns (uint256)'));
    const { owners: expected, threshold: minimum } = report.ownerPolicy;
    report.safe = { address: target, owners, threshold, codeHash: ethers.keccak256(code) };
    const exact =
      owners.length >= 3 &&
      expected.length === owners.length &&
      expected.every((owner) => owners.includes(owner)) &&
      !owners.some((owner) => report.legacyAdminsChecked.includes(owner));
    check('safe:owners', exact ? 'pass' : 'blocked');
    check(
      'safe:threshold',
      threshold === minimum && minimum >= 2 && minimum <= owners.length ? 'pass' : 'blocked'
    );
    const singleton = address(await reader.call(target, 'masterCopy() view returns (address)'));
    report.safe.singleton = singleton;
    const approved = SAFE_ADDRESSES[report.chainId]?.singleton;
    check(
      'safe:identity',
      !approved
        ? 'unknown'
        : address(approved) === singleton && (await reader.getCode(singleton)) !== '0x'
          ? 'pass'
          : 'blocked'
    );
  } catch {
    check('safe:identity', 'unknown');
  }
}

function checkSeparation(report, current, check) {
  const grants = report.contracts.flatMap((contract) =>
    contract.roles.map((record) => ({
      ...record,
      contract: contract.name,
    }))
  );
  const complete =
    report.contracts.every((c) => c.history.status === 'pass' && c.roles.length > 0) &&
    grants.every((row) => row.eventAgreement === true) &&
    !!report.diamond.owner;
  const members = (predicate) =>
    new Set(grants.filter(predicate).flatMap((row) => row.members ?? []));
  const admins = members((row) => ['DEFAULT_ADMIN_ROLE', 'ADMIN_ROLE'].includes(row.role));
  const trusted = [report.expectedSafe, address(current.FidesOriginTimelock)];
  const checkOverlap = (name, list) =>
    check(name, list.length ? 'blocked' : complete ? 'pass' : 'unknown');
  checkOverlap(
    'privileged-admin-policy',
    [...admins].filter((owner) => !trusted.includes(owner))
  );
  const upgrades = members((row) =>
    ['ADMIN_ROLE', 'DEFAULT_ADMIN_ROLE', 'PROPOSER_ROLE', 'EMERGENCY_OPERATOR'].includes(row.role)
  );
  if (report.diamond.owner) upgrades.add(report.diamond.owner);
  for (const owner of report.safe?.owners ?? []) upgrades.add(owner);
  const publishers = members(
    (row) =>
      row.role === 'ORACLE_ROLE' ||
      (row.contract === 'PreTransactionGuard' && row.role === 'OPERATOR_ROLE')
  );
  const vaultRoles = ['QUARANTINE_ROLE', 'RELEASE_ROLE', 'EMERGENCY_ROLE'];
  const funds = grants
    .filter((r) => r.contract === 'QuarantineVault' && vaultRoles.includes(r.role))
    .flatMap((r) => r.members ?? []);
  const vault = [...new Set(funds.filter((a, i) => funds.indexOf(a) !== i))];
  const publishUpgrade = [...publishers].filter((account) => upgrades.has(account));
  report.conflicts = { publishUpgrade, vault };
  checkOverlap('separation:publish-upgrade', publishUpgrade);
  checkOverlap('separation:vault', vault);
  const revoked = report.legacyAdminsChecked.length && complete;
  check(
    'legacy-admin-revocation',
    grants.some((r) => r.legacyResults?.some((row) => row.hasRole)) ||
      report.legacyAdminsChecked.includes(report.diamond.owner)
      ? 'blocked'
      : revoked
        ? 'pass'
        : 'unknown'
  );
}

function checkPins(report, policy, check) {
  const hashes = Object.fromEntries(report.contracts.map((c) => [c.name, c.codeHash]));
  for (const row of report.proxies) hashes[row.name + '.implementation'] = row.codeHash;
  for (const [name, row] of Object.entries(report.diamond.facets)) hashes[name] = row.codeHash;
  if (report.safe) hashes.Safe = report.safe.codeHash;
  for (const [name, actual] of Object.entries(hashes)) {
    const expected = policy.codeHashes?.[name];
    check(
      name + ':runtime',
      !actual || !expected ? 'unknown' : expected === actual ? 'pass' : 'blocked'
    );
  }
  check(
    'diamond:route-digest',
    !policy.routeDigest || !report.diamond.routeDigest
      ? 'unknown'
      : policy.routeDigest === report.diamond.routeDigest
        ? 'pass'
        : 'blocked'
  );
}

async function auditGovernance({ send, deployment, policy = {} }) {
  const ownerPolicy = policy.diamondOwnerPolicy ?? 'safe-or-timelock';
  if (!['timelock-only', 'safe-or-timelock'].includes(ownerPolicy))
    throw new Error('Invalid Diamond owner policy');
  if (policy.threshold !== undefined && !Number.isSafeInteger(policy.threshold))
    throw new Error('Invalid threshold');
  const reader = await finalizedReader(send, deployment.chainId);
  const report = {
    schema: 'fidesorigin-governance-preflight-v2',
    generatedAt: new Date().toISOString(),
    network: deployment.chainId === 31337 ? 'hardhat' : 'sepolia',
    chainId: deployment.chainId,
    block: reader.block,
    diamondOwnerPolicy: ownerPolicy,
    readOnly: true,
    transactionSubmitted: false,
    writeAuthorized: false,
    inventoryLimitation:
      'Observed logs and same-block readbacks cannot prove absence of silent historical writes, omitted RPC logs or common control of different accounts.',
    expectedSafe: policy.safe ? address(policy.safe) : null,
    ownerPolicy: { owners: addresses(policy.owners || []), threshold: policy.threshold || 0 },
    legacyAdminsChecked: addresses(policy.legacyAdmins || []),
    contracts: [],
    safe: null,
    checks: [],
  };
  const check = (name, status) => report.checks.push({ name, status });
  const current = deployment.current;
  check(
    'deployment-coverage',
    Object.keys(current).every((name) => name.startsWith('$') || Object.hasOwn(roles, name))
      ? 'pass'
      : 'unknown'
  );
  const targets = addresses(Object.keys(roles).map((name) => current[name]));
  const history = await readHistory(reader, targets, policy.historyStartBlock);
  for (const [name, names] of Object.entries(roles)) {
    const target = address(current[name]);
    const allRoles = ['DEFAULT_ADMIN_ROLE', ...names];
    const observed = await deploymentHistory(
      reader,
      target,
      history.get(target),
      allRoles.map(roleId)
    );
    const inventory = {
      name,
      address: target,
      enumerable: false,
      history: observed.summary,
      unrecognizedRoles: observed.unrecognizedRoles,
      roles: [],
    };
    report.contracts.push(inventory);
    let code;
    try {
      code = await reader.getCode(target);
    } catch {
      check(name + ':code', 'unknown');
      continue;
    }
    if (code === '0x') {
      check(name + ':code', 'blocked');
      continue;
    }
    inventory.codeHash = ethers.keccak256(code);
    check(name + ':history', inventory.history.status);
    for (const role of allRoles) {
      let record;
      try {
        record = await readRole(
          reader,
          inventory,
          role,
          report,
          observed.rights.get(roleId(role)) ?? new Map(),
          policy.roles?.[name]?.[role],
          current
        );
      } catch {
        record = { role, id: roleId(role), status: 'unknown', reason: 'readback-unavailable' };
      }
      inventory.roles.push(record);
      check(name + ':' + role, record.status);
    }
  }
  await readProxies(reader, deployment, report, check);
  await inspectSafe(reader, report, check);
  await readDiamond(reader, deployment, report, check);
  await readControls(reader, deployment, report, check);
  checkSeparation(report, current, check);
  checkPins(report, policy, check);
  report.dependencyReview = reviewDependencies(report, check);
  await reader.confirm();
  report.status = report.checks.every((item) => item.status === 'pass') ? 'pass' : 'blocked';
  return report;
}

module.exports = { auditGovernance };
