// Current Sepolia read-only acceptance. Addresses come from the shared registry;
// the Merkle root is checked for non-zero live state rather than pinned to history.
require('dotenv').config();
const { ethers } = require('ethers');
const fs = require('fs');
const path = require('path');

const REGISTRY = require('../../../packages/config/deployments.json').networks.sepolia;
const CURRENT = REGISTRY.current;
const ERC1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const artifact = name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'artifacts', 'contracts', `${name}.sol`, `${name}.json`), 'utf8')).abi;
const facetArtifact = name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'artifacts', 'contracts', 'facets', `${name}.sol`, `${name}.json`), 'utf8')).abi;

(async () => {
  // The deployment directory is intentionally not committed. Require an explicit
  // public admin address before making any network request.
  const documentedTestnetAdmin = process.env.TESTNET_ADMIN_ADDRESS;
  if (!ethers.isAddress(documentedTestnetAdmin)) {
    throw new Error('TESTNET_ADMIN_ADDRESS must be explicitly set to the public admin address being checked');
  }
  const request = new ethers.FetchRequest(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com');
  request.setHeader('User-Agent', 'FidesOrigin-Readonly-Acceptance');
  const provider = new ethers.JsonRpcProvider(request);
  const network = await provider.getNetwork();
  check('chainId=11155111', network.chainId === 11155111n, String(network.chainId));

  for (const [name, address] of Object.entries(CURRENT)) {
    const code = await provider.getCode(address);
    check(`code:${name}`, code.length > 2, `${address} · ${(code.length - 2) / 2} bytes`);
  }

  for (const [name, record] of Object.entries(REGISTRY.proxies)) {
    const raw = await provider.getStorage(record.proxy, ERC1967_IMPL_SLOT);
    const implementation = ethers.getAddress(ethers.dataSlice(raw, 12));
    check(`impl:${name}`, implementation.toLowerCase() === record.implementation.toLowerCase(), implementation);
  }

  const merkle = new ethers.Contract(CURRENT.MerkleRiskRegistry, artifact('MerkleRiskRegistry'), provider);
  const root = await merkle.merkleRoot();
  const updatedAt = await merkle.lastOracleRootUpdate();
  check('merkleRoot is current non-zero state', root !== ethers.ZeroHash, root);
  check('lastOracleRootUpdate>0', updatedAt > 0n, new Date(Number(updatedAt) * 1000).toISOString());

  const accessAbi = ['function hasRole(bytes32,address) view returns(bool)'];
  const admin = ethers.ZeroHash;
  const oracle = ethers.keccak256(ethers.toUtf8Bytes('ORACLE_ROLE'));
  const complianceEngine = ethers.keccak256(ethers.toUtf8Bytes('COMPLIANCE_ENGINE_ROLE'));
  for (const name of ['RiskRegistry', 'PolicyEngine', 'ComplianceEngine']) {
    const contract = new ethers.Contract(CURRENT[name], accessAbi, provider);
    check(`${name}.DEFAULT_ADMIN_ROLE→documented testnet admin`, await contract.hasRole(admin, documentedTestnetAdmin), documentedTestnetAdmin);
  }
  const risk = new ethers.Contract(CURRENT.RiskRegistry, accessAbi, provider);
  check('RiskRegistry.ORACLE_ROLE→Diamond', await risk.hasRole(oracle, CURRENT.ComplianceEngine), CURRENT.ComplianceEngine);
  const policy = new ethers.Contract(CURRENT.PolicyEngine, accessAbi, provider);
  check('PolicyEngine.COMPLIANCE_ENGINE_ROLE→Diamond', await policy.hasRole(complianceEngine, CURRENT.ComplianceEngine), CURRENT.ComplianceEngine);

  const loupe = new ethers.Contract(CURRENT.ComplianceEngine, facetArtifact('DiamondLoupeFacet'), provider);
  const facets = await loupe.facets();
  const actualFacets = facets.map(facet => facet.facetAddress.toLowerCase()).sort();
  const expectedFacets = Object.values(REGISTRY.diamond.facets).map(address => address.toLowerCase()).sort();
  const selectors = facets.flatMap(facet => [...facet.functionSelectors]);
  check('Diamond facets match current registry', JSON.stringify(actualFacets) === JSON.stringify(expectedFacets), `${actualFacets.length} facets`);
  check('Diamond selectors are unique and non-empty', selectors.length > 0 && new Set(selectors).size === selectors.length, `${selectors.length} selectors`);

  const report = {
    network: 'sepolia', chainId: 11155111, generatedAt: new Date().toISOString(),
    registryVersion: REGISTRY.version || require('../../../packages/config/deployments.json').version,
    merkleRoot: root, results,
    summary: { passed: results.filter(item => item.ok).length, failed: results.filter(item => !item.ok).length },
  };
  const target = path.join(__dirname, '..', 'deployments', 'sepolia-readonly-latest.json');
  fs.writeFileSync(target, JSON.stringify(report, null, 2));
  console.log(`REPORT  ${target}`);
  console.log(`SUMMARY  ${JSON.stringify(report.summary)}`);
  if (report.summary.failed) process.exit(1);
})().catch(error => {
  console.error('SCRIPT ERROR:', error.message);
  process.exit(2);
});
