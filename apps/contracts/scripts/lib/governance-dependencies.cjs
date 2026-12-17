'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');

// Complete runtime Keccak-256 fingerprints, including the compiler trailer.
// Matching the historical build explains a difference. It never approves that build.
const LEGACY_REVISION = '7ff0dd4e940599538269c6f7890a3f8da80dea66';
const LEGACY = {
  TestUSD: {
    bytes: 10664,
    hash: 'e94b1c1ba8639e9f6a072038206d4f98b5219a045fa257fd8b9f1e85f20c7da9',
  },
  CompliantStableCoin: {
    bytes: 13378,
    hash: '877793638f0506ecbe973db82e689bba2c02798f3daece7494ac69296c5bcb15',
  },
};

function artifact(name) {
  const directory =
    name === 'TestUSD' ? '' : name === 'CompliantStableCoin' ? 'examples' : 'facets';
  const file = path.join(
    __dirname,
    '../../artifacts/contracts',
    directory,
    name + '.sol',
    name + '.json'
  );
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    data.contractName !== name ||
    Object.keys(data.immutableReferences).length ||
    Object.keys(data.deployedLinkReferences).length ||
    !ethers.isHexString(data.deployedBytecode, true) ||
    data.deployedBytecode === '0x'
  )
    throw new Error('Expected a directly comparable runtime');
  return data;
}

function localHash(name) {
  try {
    return ethers.keccak256(artifact(name).deployedBytecode);
  } catch {
    return null;
  }
}

// Finding 89 uses Keccak over JSON(sorted "selector:checksum-address" rows).
// policy.routeDigest uses ABI encoding and remains a separate mandatory check.
const CUT89_HASH = '29f34fe879ce5bca1136ddf2a6746e2e091a27ad4f33efde9758857e7cdcf489';
const { diamond: cut89Diamond } = require('./sepolia-overlap.cjs');

function reviewRoutes(report, engine) {
  const { facets, selectors, routeDifferences: d, routesStatus } = report.diamond;
  const result = { classification: 'unknown', mapHash: null, facetBuildMatches: null };
  if (!d || routesStatus === 'unknown' || d.readbackUnavailable.length) return result;
  const compared = ['ComplianceCoreFacet', 'AdminFacet'].map((name) => {
    const hash = localHash(name);
    return hash && facets[name]?.codeHash ? hash === facets[name].codeHash : null;
  });
  if (!compared.includes(null)) result.facetBuildMatches = compared.every(Boolean);
  result.classification = 'unexpected-difference';
  if (
    d.unexpected.length ||
    d.duplicate.length ||
    d.misrouted.length ||
    d.readbackMismatch.length ||
    Object.keys(facets).length !== 6 ||
    !d.observedCount
  )
    return result;
  const entries = Object.entries(selectors).map(
    ([selector, name]) => selector + ':' + facets[name].address
  );
  result.mapHash = ethers.id(JSON.stringify(entries.sort()));
  if (routesStatus === 'pass') result.classification = 'current-abi';
  else if (
    result.facetBuildMatches === true &&
    report.chainId === 11155111 &&
    engine?.address.toLowerCase() === cut89Diamond &&
    d.compiledCount === 82 &&
    d.observedCount === 80 &&
    result.mapHash === '0x' + CUT89_HASH &&
    d.missing.length === 2 &&
    d.missing.every((row) => row.mutability === 'view') &&
    d.missing.some(
      (row) => row.signature === 'assessTransfer(address,address,uint256,address,uint256)'
    ) &&
    d.missing.some((row) => row.signature === 'quarantineList(uint256)')
  ) {
    result.classification = 'cut-89-view-gap';
  }
  return result;
}

function reviewDependencies(report, check) {
  const contracts = Object.fromEntries(report.contracts.map((row) => [row.name, row]));
  const assets = {};
  for (const [name, previous] of Object.entries(LEGACY)) {
    const observed = contracts[name]?.codeHash;
    const local = localHash(name);
    const historicalMatch = observed ? observed === '0x' + previous.hash : null;
    assets[name] = { localHash: local, historicalMatch };
    const status = historicalMatch
      ? 'blocked'
      : !observed || !local
        ? 'unknown'
        : observed === local
          ? 'pass'
          : 'blocked';
    check(name + ':local-runtime', status);
  }
  // readRole explicitly probes the registered wrapper and stablecoin, even with no history.
  const diamond = contracts.ComplianceEngine;
  const members = diamond?.roles.find((row) => row.role === 'OPERATOR_ROLE')?.members;
  const engine = (name) => {
    const target = report.controls[name + '.complianceEngine'];
    if (!target || !diamond) return 'unknown';
    if (target === ethers.ZeroAddress) return 'unset';
    return target === diamond.address ? 'registered' : 'different';
  };
  const caller = (name, scope) => ({
    scope,
    engine: engine(name),
    granted: members && contracts[name] ? members.includes(contracts[name].address) : null,
  });
  const operator = {
    FidesCompliance: caller('FidesCompliance', 'delegated-checks'),
    CompliantStableCoin: {
      ...caller('CompliantStableCoin', 'simulateTransfer'),
      complianceEnabled: report.controls['CompliantStableCoin.complianceEnabled'] ?? null,
    },
  };
  assets.TestUSD.engine = engine('TestUSD');
  assets.TestUSD.batchChargesRequestedTotal = assets.TestUSD.historicalMatch || null;
  assets.CompliantStableCoin.simulationMayAllowOnEngineError =
    assets.CompliantStableCoin.historicalMatch || null;
  return {
    historicalRevision: LEGACY_REVISION,
    assets,
    operator,
    routes: reviewRoutes(report, diamond),
  };
}

module.exports = { reviewDependencies, artifact, LEGACY, LEGACY_REVISION };
