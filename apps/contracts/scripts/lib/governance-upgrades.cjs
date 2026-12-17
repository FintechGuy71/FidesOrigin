'use strict';

const { ethers } = require('ethers');
const fs = require('node:fs');
const path = require('node:path');
const { address } = require('./governance-state.cjs');
const { readImplementationAddress, IMPLEMENTATION_SLOT } = require('./proxy.cjs');

const MIN_DELAY = 48 * 3600;
// LibDiamond.DiamondStorage has a mapping and a dynamic selector array before contractOwner.
const OWNER_SLOT = ethers.toBeHex(BigInt(ethers.id('diamond.standard.diamond.storage')) + 2n, 32);
const FACETS = [
  'DiamondCutFacet',
  'DiamondLoupeFacet',
  'ComplianceCoreFacet',
  'AssetComplianceFacet',
  'WalletComplianceFacet',
  'AdminFacet',
];

async function runtimeHash(reader, target) {
  const code = await reader.getCode(target);
  if (code === '0x') throw new Error('Missing code');
  return ethers.keccak256(code);
}

async function readProxies(reader, deployment, report, check) {
  report.proxies = [];
  for (const name of ['RiskRegistry', 'PolicyEngine', 'FidesCompliance']) {
    const row = {
      name,
      proxy: deployment.current[name],
      upgradeRole: 'ADMIN_ROLE',
      status: 'unknown',
    };
    report.proxies.push(row);
    try {
      row.implementation = await readImplementationAddress(reader, row.proxy);
      row.codeHash = await runtimeHash(reader, row.implementation);
      const uuid = await reader.call(row.implementation, 'proxiableUUID() view returns (bytes32)');
      const delay = name === 'FidesCompliance' ? 'SETTER_DELAY' : 'upgradeTimelockDelay';
      row.delaySeconds = Number(await reader.call(row.proxy, delay + '() view returns (uint256)'));
      const expected = deployment.proxies[name];
      row.status =
        uuid === IMPLEMENTATION_SLOT &&
        address(expected.proxy) === address(row.proxy) &&
        address(expected.implementation) === row.implementation &&
        Number.isSafeInteger(row.delaySeconds) &&
        row.delaySeconds >= MIN_DELAY
          ? 'pass'
          : 'blocked';
    } catch {
      row.reason = 'proxy-readback-unavailable';
    }
    check(name + ':upgrade', row.status);
  }
}

// Compare all selectors with the compiled interfaces. Shared inherited selectors may
// route to any implementing facet. Bind the exact observed map separately by hash.
function compiledSelectors() {
  const owners = new Map();
  for (const name of FACETS) {
    const file = path.join(
      __dirname,
      '../../artifacts/contracts/facets',
      name + '.sol',
      name + '.json'
    );
    const iface = new ethers.Interface(JSON.parse(fs.readFileSync(file, 'utf8')).abi);
    for (const fragment of iface.fragments) {
      if (fragment.type !== 'function' || fragment.name === 'initialize') continue;
      if (!owners.has(fragment.selector))
        owners.set(fragment.selector, {
          selector: fragment.selector,
          signature: fragment.format(),
          mutability: fragment.stateMutability,
          facets: [],
        });
      owners.get(fragment.selector).facets.push(name);
    }
  }
  return owners;
}

async function routes(reader, deployment, diamond) {
  const target = address(deployment.current.ComplianceEngine);
  const facets = await reader.call(
    target,
    'facets() view returns ((address facetAddress,bytes4[] functionSelectors)[])'
  );
  const expected = new Map(FACETS.map((name) => [address(deployment.diamond.facets[name]), name]));
  const compiled = compiledSelectors();
  const delta = {
    compiledCount: compiled.size,
    observedCount: 0,
    missing: [],
    unexpected: [],
    duplicate: [],
    misrouted: [],
    readbackMismatch: [],
    readbackUnavailable: [],
  };
  diamond.routeDifferences = delta;
  if (
    address(deployment.diamond.diamond) !== target ||
    facets.length !== FACETS.length ||
    expected.size !== FACETS.length
  )
    return 'blocked';
  for (const { facetAddress, functionSelectors } of facets) {
    const name = expected.get(facetAddress);
    if (!name || !functionSelectors.length) return 'blocked';
    expected.delete(facetAddress);
    diamond.facets[name] = {
      address: facetAddress,
      codeHash: await runtimeHash(reader, facetAddress),
    };
    for (const selector of functionSelectors) {
      const known = compiled.get(selector);
      if (diamond.selectors[selector]) delta.duplicate.push(selector);
      if (!known) delta.unexpected.push(selector);
      else if (!known.facets.includes(name)) delta.misrouted.push({ ...known, observed: name });
      diamond.selectors[selector] = name;
    }
  }
  const entries = Object.keys(diamond.selectors).sort();
  delta.observedCount = entries.length;
  delta.missing = [...compiled.values()].filter((item) => !diamond.selectors[item.selector]);
  // Keep checking existing routes when a view or a write selector is absent from the loupe.
  for (const selector of new Set([...entries, ...compiled.keys()])) {
    const expectedAddress =
      diamond.facets[diamond.selectors[selector]]?.address ?? ethers.ZeroAddress;
    try {
      const mapped = await reader.call(
        target,
        'facetAddress(bytes4) view returns (address)',
        selector
      );
      if (mapped !== expectedAddress) delta.readbackMismatch.push(selector);
    } catch {
      delta.readbackUnavailable.push(selector);
    }
  }
  diamond.routeDigest = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ['bytes4[]', 'address[]'],
      [entries, entries.map((key) => diamond.facets[diamond.selectors[key]].address)]
    )
  );
  if (
    expected.size ||
    delta.missing.length ||
    delta.unexpected.length ||
    delta.duplicate.length ||
    delta.misrouted.length ||
    delta.readbackMismatch.length
  )
    return 'blocked';
  return delta.readbackUnavailable.length ? 'unknown' : 'pass';
}

async function readDiamond(reader, deployment, report, check) {
  const target = deployment.current.ComplianceEngine;
  const diamond = {
    owner: null,
    delaySeconds: null,
    facets: {},
    selectors: {},
    routesStatus: 'unknown',
  };
  report.diamond = diamond;
  try {
    const word = await reader.getStorage(target, OWNER_SLOT);
    if (/^0x0{24}[0-9a-f]{40}$/i.test(word)) diamond.owner = address(ethers.dataSlice(word, 12));
  } catch {
    // Old Diamond builds may have neither a getter nor a compatible storage slot.
  }
  let ownerStatus = 'unknown';
  diamond.ownerIsTimelock =
    diamond.owner === null
      ? null
      : diamond.owner === address(deployment.current.FidesOriginTimelock);
  if (diamond.owner) {
    if (report.legacyAdminsChecked.includes(diamond.owner)) ownerStatus = 'blocked';
    else if (diamond.ownerIsTimelock) ownerStatus = 'pass';
    else if (report.diamondOwnerPolicy === 'timelock-only') ownerStatus = 'blocked';
    else if (report.expectedSafe) {
      const checks = report.checks.filter((item) => item.name.startsWith('safe:'));
      if (
        diamond.owner !== report.expectedSafe ||
        checks.some((item) => item.status === 'blocked')
      ) {
        ownerStatus = 'blocked';
      } else if (checks.length === 3 && checks.every((item) => item.status === 'pass')) {
        ownerStatus = 'pass';
      }
    }
  }
  check('diamond:owner', ownerStatus);
  try {
    const delay = await reader.call(target, 'DIAMONDCUT_DELAY() view returns (uint256)');
    diamond.delaySeconds = Number(delay);
    check(
      'diamond:delay',
      Number.isSafeInteger(diamond.delaySeconds) && diamond.delaySeconds >= MIN_DELAY
        ? 'pass'
        : 'blocked'
    );
  } catch {
    check('diamond:delay', 'unknown');
  }
  try {
    diamond.routesStatus = await routes(reader, deployment, diamond);
  } catch {
    diamond.reason = 'selector-or-artifact-unavailable';
  }
  check('diamond:selectors', diamond.routesStatus);
}

async function readControls(reader, deployment, report, check) {
  const { current } = deployment;
  report.controls = {};
  async function value(name, method, type, accept) {
    const key = name + '.' + method;
    try {
      const raw = await reader.call(current[name], method + '() view returns (' + type + ')');
      const observed = type === 'uint256' ? Number(raw) : raw;
      if (type === 'uint256' && !Number.isSafeInteger(observed)) throw new Error('Out of range');
      report.controls[key] = observed;
      check(key, accept(observed) ? 'pass' : 'blocked');
    } catch {
      report.controls[key] = null;
      check(key, 'unknown');
    }
  }
  for (const [contract, method, linked] of [
    ['FidesCompliance', 'guard', 'PreTransactionGuard'],
    ['FidesCompliance', 'complianceEngine', 'ComplianceEngine'],
    ['FidesCompliance', 'policyEngine', 'PolicyEngine'],
    ['FidesCompliance', 'riskRegistry', 'RiskRegistry'],
    ['PreTransactionGuard', 'riskRegistry', 'RiskRegistry'],
    ['ComplianceEngine', 'riskRegistry', 'RiskRegistry'],
    ['ComplianceEngine', 'policyEngine', 'PolicyEngine'],
    ['PolicyEngine', 'riskRegistry', 'RiskRegistry'],
    ['PolicyEngine', 'complianceEngine', 'ComplianceEngine'],
    ['TestUSD', 'complianceEngine', 'ComplianceEngine'],
    ['CompliantStableCoin', 'complianceEngine', 'ComplianceEngine'],
  ])
    await value(contract, method, 'address', (v) => v === address(current[linked]));
  await value('FidesCompliance', 'guardEnabled', 'bool', (v) => v);
  await value('CompliantStableCoin', 'complianceEnabled', 'bool', (v) => v);
  await value('PreTransactionGuard', 'blockThreshold', 'uint256', (v) => v > 0 && v <= 80);
  await value(
    'PreTransactionGuard',
    'warnThreshold',
    'uint256',
    (v) => v > 0 && v <= 50 && v < report.controls['PreTransactionGuard.blockThreshold']
  );
  await value('FidesOriginTimelock', 'getMinDelay', 'uint256', (v) => v >= MIN_DELAY);
  await value('FidesOriginTimelock', 'getEmergencyDelay', 'uint256', (v) => v >= 4 * 3600);
  await value('FidesOriginTimelock', 'emergencyMode', 'bool', (v) => !v);
  await value('FidesOriginTimelock', 'emergencyModeChangeTimestamp', 'uint256', (v) => v === 0);
  await value('QuarantineVault', 'pendingWithdrawalExecuteAfter', 'uint256', (v) => v === 0);
  await value('ComplianceEngine', 'pendingWithdrawalExecuteAfter', 'uint256', (v) => v === 0);
}

module.exports = { readProxies, readDiamond, readControls };
