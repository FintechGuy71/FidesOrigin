// Current Sepolia read-only acceptance. Addresses come from the shared registry;
// the Merkle root is checked for non-zero live state rather than pinned to history.
const { registryAddresses } = require('./lib/registry-addresses.cjs');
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
  const request = new ethers.FetchRequest(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com');
  request.setHeader('User-Agent', 'FidesOrigin-Readonly-Acceptance');
  const provider = new ethers.JsonRpcProvider(request);
  const network = await provider.getNetwork();
  check('chainId=11155111', network.chainId === 11155111n, String(network.chainId));

  if (network.chainId !== 11155111n) throw new Error('Expected Sepolia');
  const block = await provider.getBlock('finalized');
  if (!block?.hash) throw new Error('No finalized Sepolia block');
  const blockTag = block.number;
  for (const [name, address] of registryAddresses(CURRENT)) {
    const code = await provider.getCode(address, blockTag);
    check(`code:${name}`, code.length > 2, `${address} · ${(code.length - 2) / 2} bytes`);
  }

  for (const [name, record] of Object.entries(REGISTRY.proxies)) {
    const raw = await provider.getStorage(record.proxy, ERC1967_IMPL_SLOT, blockTag);
    const implementation = ethers.getAddress(ethers.dataSlice(raw, 12));
    check(`impl:${name}`, implementation.toLowerCase() === record.implementation.toLowerCase(), implementation);
  }

  const merkle = new ethers.Contract(CURRENT.MerkleRiskRegistry, artifact('MerkleRiskRegistry'), provider);
  const root = await merkle.merkleRoot({ blockTag });
  const updatedAt = await merkle.lastOracleRootUpdate({ blockTag });
  check('merkleRoot is current non-zero state', root !== ethers.ZeroHash, root);
  check('lastOracleRootUpdate>0', updatedAt > 0n, new Date(Number(updatedAt) * 1000).toISOString());

  const accessAbi = ['function hasRole(bytes32,address) view returns(bool)'];
  const admin = ethers.ZeroHash;
  const oracle = ethers.keccak256(ethers.toUtf8Bytes('ORACLE_ROLE'));
  const complianceEngine = ethers.keccak256(ethers.toUtf8Bytes('COMPLIANCE_ENGINE_ROLE'));
  // 部署记录可能不存在（sepolia-latest.json 由 deploy-full.js 在 Sepolia 上生成，
  // 仓库内不一定随代码提交）。缺失时回退到运维脚本通用的测试网 admin EOA，
  // 而不是让 require 抛错终止整个验收。
  const TESTNET_ADMIN = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
  const deploymentRecordPath = path.join(__dirname, '..', 'deployments', 'sepolia-latest.json');
  let legacyTestnetAdmin = TESTNET_ADMIN;
  if (fs.existsSync(deploymentRecordPath)) {
    try {
      const record = JSON.parse(fs.readFileSync(deploymentRecordPath, 'utf8'));
      if (record && typeof record.deployer === 'string' && ethers.isAddress(record.deployer)) {
        legacyTestnetAdmin = record.deployer;
      } else {
        console.log('  note: sepolia-latest.json has no valid deployer field; using TESTNET_ADMIN');
      }
    } catch (error) {
      console.log('  note: sepolia-latest.json is not valid JSON (' + error.message + '); using TESTNET_ADMIN');
    }
  } else {
    console.log('  note: deployments/sepolia-latest.json not present; using TESTNET_ADMIN');
  }
  for (const name of ['RiskRegistry', 'PolicyEngine', 'ComplianceEngine']) {
    const contract = new ethers.Contract(CURRENT[name], accessAbi, provider);
    check(`${name}.DEFAULT_ADMIN_ROLE→documented testnet admin`, await contract.hasRole(admin, legacyTestnetAdmin, { blockTag }), legacyTestnetAdmin);
  }
  const risk = new ethers.Contract(CURRENT.RiskRegistry, accessAbi, provider);
  check('RiskRegistry.ORACLE_ROLE→Diamond', await risk.hasRole(oracle, CURRENT.ComplianceEngine, { blockTag }), CURRENT.ComplianceEngine);
  const policy = new ethers.Contract(CURRENT.PolicyEngine, accessAbi, provider);
  check('PolicyEngine.COMPLIANCE_ENGINE_ROLE→Diamond', await policy.hasRole(complianceEngine, CURRENT.ComplianceEngine, { blockTag }), CURRENT.ComplianceEngine);
  // [P0 FIX] 静态断言：Diamond 引擎的 OPERATOR_ROLE 必须授予 FidesCompliance。
  // 缺失时 FidesCompliance → engine 的每一次调用都会 revert UnauthorizedCaller
  // （引擎按调用者身份授权：msg.sender == from || hasRole(OPERATOR_ROLE, msg.sender)）。
  const operatorRole = ethers.keccak256(ethers.toUtf8Bytes('OPERATOR_ROLE'));
  const diamondEngine = new ethers.Contract(CURRENT.ComplianceEngine, accessAbi, provider);
  check(
    'ComplianceEngine.OPERATOR_ROLE→FidesCompliance',
    await diamondEngine.hasRole(operatorRole, CURRENT.FidesCompliance, { blockTag }),
    CURRENT.FidesCompliance
  );

  const loupe = new ethers.Contract(CURRENT.ComplianceEngine, facetArtifact('DiamondLoupeFacet'), provider);
  const facets = await loupe.facets({ blockTag });
  const actualFacets = facets.map(facet => facet.facetAddress.toLowerCase()).sort();
  const expectedFacets = Object.values(REGISTRY.diamond.facets).map(address => address.toLowerCase()).sort();
  const selectors = facets.flatMap(facet => [...facet.functionSelectors]);
  check('Diamond facets match current registry', JSON.stringify(actualFacets) === JSON.stringify(expectedFacets), `${actualFacets.length} facets`);
  check('Diamond selectors are unique and non-empty', selectors.length > 0 && new Set(selectors).size === selectors.length, `${selectors.length} selectors`);

  const report = {
    network: 'sepolia', chainId: 11155111, blockNumber: blockTag, blockHash: block.hash, generatedAt: new Date().toISOString(),
    registryVersion: REGISTRY.version || require('../../../packages/config/deployments.json').version,
    merkleRoot: root, results,
    summary: { passed: results.filter(item => item.ok).length, failed: results.filter(item => !item.ok).length },
  };
  const target = path.join(__dirname, '..', 'deployments', 'sepolia-readonly-latest.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(report, null, 2));
  console.log(`REPORT  ${target}`);
  console.log(`SUMMARY  ${JSON.stringify(report.summary)}`);
  if (report.summary.failed) process.exit(1);
})().catch(error => {
  console.error('SCRIPT ERROR:', error.message);
  process.exit(2);
});
