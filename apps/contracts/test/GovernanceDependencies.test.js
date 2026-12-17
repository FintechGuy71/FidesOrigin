'use strict';

// Data-only fixtures. No provider, account, signer or deployment harness.
const { expect } = require('chai');
const assert = require('node:assert/strict');
const { ethers } = require('ethers');
const { networks } = require('../../../packages/config/deployments.json');
const { reviewDependencies } = require('../scripts/lib/governance-dependencies.cjs');

const { current } = networks.sepolia;
// Independent observations of both direct deployments, including the compiler trailer.
const legacy = {
  TestUSD: 'e94b1c1ba8639e9f6a072038206d4f98b5219a045fa257fd8b9f1e85f20c7da9',
  CompliantStableCoin: '877793638f0506ecbe973db82e689bba2c02798f3daece7494ac69296c5bcb15',
};

function fixture() {
  return {
    chainId: 11155111,
    contracts: [
      {
        name: 'ComplianceEngine',
        address: current.ComplianceEngine,
        roles: [{ role: 'OPERATOR_ROLE', members: [current.FidesCompliance] }],
      },
      ...Object.entries(legacy).map(([name, hash]) => ({
        name,
        address: current[name],
        codeHash: '0x' + hash,
      })),
      { name: 'FidesCompliance', address: current.FidesCompliance },
    ],
    controls: {
      'FidesCompliance.complianceEngine': current.ComplianceEngine,
      'CompliantStableCoin.complianceEngine': current.ComplianceEngine,
      'CompliantStableCoin.complianceEnabled': true,
      'TestUSD.complianceEngine': ethers.ZeroAddress,
    },
    diamond: { facets: {}, selectors: {}, routesStatus: 'unknown' },
    checks: [],
  };
}

function inspect(report) {
  const checks = {};
  const result = reviewDependencies(report, (name, status) => {
    checks[name] = status;
  });
  return { ...result, checks };
}

describe('Governance dependency evidence without network access', function () {
  it('keeps both historical runtimes blocked even if recognized, without certifying other builds', function () {
    const report = fixture();
    const result = inspect(report);
    for (const name of Object.keys(legacy)) {
      expect(result.assets[name].historicalMatch).to.equal(true);
      expect(result.checks[name + ':local-runtime']).to.equal('blocked');
      expect(result.assets[name].localHash).to.match(/^0x[0-9a-f]{64}$/);
    }
    report.contracts[1].codeHash = result.assets.TestUSD.localHash;
    report.contracts[2].codeHash = ethers.id('another build');
    const changed = inspect(report);
    expect(changed.checks['TestUSD:local-runtime']).to.equal('pass');
    expect(changed.assets.TestUSD.historicalMatch).to.equal(false);
    expect(changed.checks['CompliantStableCoin:local-runtime']).to.equal('blocked');
    expect(changed.assets.CompliantStableCoin.historicalMatch).to.equal(false);
    delete report.contracts[2].codeHash;
    expect(inspect(report).checks['CompliantStableCoin:local-runtime']).to.equal('unknown');
  });

  it('separates wrapper checks, legacy token simulation and the unconfigured batch hook', function () {
    const input = fixture();
    const review = inspect(input);
    expect(review.operator.FidesCompliance).to.deep.equal({
      engine: 'registered',
      granted: true,
      scope: 'delegated-checks',
    });
    expect(review.operator.CompliantStableCoin).to.deep.equal({
      engine: 'registered',
      granted: false,
      scope: 'simulateTransfer',
      complianceEnabled: true,
    });
    expect(review.assets.CompliantStableCoin.simulationMayAllowOnEngineError).to.equal(true);
    expect(review.assets.TestUSD.engine).to.equal('unset');
    expect(review.assets.TestUSD.batchChargesRequestedTotal).to.equal(true);
    expect(review.operator).not.to.have.property('TestUSD');
    input.contracts[0].roles[0].members = [current.CompliantStableCoin];
    input.controls['TestUSD.complianceEngine'] = current.ComplianceEngine;
    const connected = inspect(input);
    expect(connected.assets.TestUSD.engine).to.equal('registered');
    expect(connected.operator.FidesCompliance.granted).to.equal(false);
    expect(connected.operator.CompliantStableCoin.granted).to.equal(true);
    expect(connected.assets.CompliantStableCoin.simulationMayAllowOnEngineError).to.equal(true);
    input.contracts[0].roles = [
      { role: 'OPERATOR_ROLE', status: 'unknown', reason: 'readback-unavailable' },
    ];
    input.controls['CompliantStableCoin.complianceEngine'] = current.PolicyEngine;
    input.controls['TestUSD.complianceEngine'] = null;
    input.contracts[2].codeHash = ethers.id('unrecognized runtime');
    const unavailable = inspect(input);
    expect(unavailable.operator.FidesCompliance.granted).to.equal(null);
    expect(unavailable.operator.CompliantStableCoin.engine).to.equal('different');
    expect(unavailable.assets.TestUSD.engine).to.equal('unknown');
    expect(unavailable.assets.CompliantStableCoin.simulationMayAllowOnEngineError).to.equal(null);
  });

  it('recognizes the exact 80-route map without excusing any missing selector or a swapped inherited getter', async function () {
    const { readDiamond } = require('../scripts/lib/governance-upgrades.cjs');
    const deployment = networks.sepolia;
    const all = new Map(),
      runtimes = new Map();
    for (const [name, addr] of Object.entries(deployment.diamond.facets)) {
      const data = require('../artifacts/contracts/facets/' + name + '.sol/' + name + '.json');
      runtimes.set(addr, data.deployedBytecode);
      new ethers.Interface(data.abi).forEachFunction((fn) => {
        if (fn.name !== 'initialize' && !all.has(fn.selector)) all.set(fn.selector, addr);
      });
    }
    const input = fixture();
    input.legacyAdminsChecked = [];
    const map = new Map(all);
    map.delete('0x5e7df1e5');
    map.delete('0xc5740eca');
    const reader = {
      getStorage: async () => ethers.ZeroHash,
      getCode: async (address) => runtimes.get(address),
      call: async (_target, signature, selector) => {
        if (signature.startsWith('facets('))
          return [...runtimes.keys()].map((facetAddress) => ({
            facetAddress,
            functionSelectors: [...map].filter(([, a]) => a === facetAddress).map(([s]) => s),
          }));
        if (signature.startsWith('facetAddress(')) return map.get(selector) || ethers.ZeroAddress;
        if (signature.startsWith('DIAMONDCUT_DELAY(')) return 172800n;
        throw new Error('unexpected read');
      },
    };
    async function routeReview() {
      await readDiamond(reader, deployment, input, () => {});
      return inspect(input).routes;
    }
    const original = await routeReview();
    expect(original.classification).to.equal('cut-89-view-gap');
    expect(original.mapHash).to.equal(
      '0x' + '29f34fe879ce5bca1136ddf2a6746e2e091a27ad4f33efde9758857e7cdcf489'
    );
    expect(input.diamond.routesStatus).to.equal('blocked');
    expect(original.facetBuildMatches).to.equal(true);
    input.diamond.facets.AdminFacet.codeHash = ethers.id('changed facet at the expected address');
    expect(inspect(input).routes.classification).to.equal('unexpected-difference');
    await routeReview();
    input.diamond.routeDifferences.readbackUnavailable.push('0x5e7df1e5');
    expect(inspect(input).routes.classification).to.equal('unknown');
    map.set('0x91d14854', deployment.diamond.facets.AdminFacet);
    expect((await routeReview()).classification).to.equal('unexpected-difference');
    map.set('0x91d14854', all.get('0x91d14854'));
    map.set('0x5e7df1e5', all.get('0x5e7df1e5'));
    map.delete('0x1f931c1c');
    expect((await routeReview()).classification).to.equal('unexpected-difference');
    map.set('0x1f931c1c', all.get('0x1f931c1c'));
    map.set('0xc5740eca', all.get('0xc5740eca'));
    expect((await routeReview()).classification).to.equal('current-abi');
    expect(input.diamond.routesStatus).to.equal('pass');
  });

  it('adds independent local comparisons to the same anchored strict audit without changing the original blocks', async function () {
    const { auditGovernance } = require('../scripts/lib/governance-audit.cjs');
    const block = { number: '0x1234', hash: ethers.id('simulated final block') };
    const hasRole = new ethers.Interface(['function hasRole(bytes32,address) view returns (bool)']);
    const fixtureRead = async (method, [query, tag]) => {
      if (method === 'eth_chainId') return '0xaa36a7';
      if (method === 'eth_getBlockByNumber') return block;
      if (tag !== block.number) throw Error('unavailable');
      if (method === 'eth_getCode') return '0x6000';
      if (method !== 'eth_call') throw Error('unavailable');
      if (query.data.startsWith(ethers.id('getRoleAdmin(bytes32)').slice(0, 10)))
        return ethers.ZeroHash;
      if (query.data.startsWith('0x91d14854')) {
        const [, who] = hasRole.decodeFunctionData('hasRole', query.data);
        return hasRole.encodeFunctionResult('hasRole', [who === current.FidesCompliance]);
      }
      if (query.data === ethers.id('complianceEngine()').slice(0, 10)) {
        return ethers.zeroPadValue(
          query.to === current.TestUSD ? ethers.ZeroAddress : current.ComplianceEngine,
          32
        );
      }
      throw Error('unavailable');
    };
    const report = await auditGovernance({ send: fixtureRead, deployment: networks.sepolia });
    expect(report.writeAuthorized).to.equal(false);
    expect(report.transactionSubmitted).to.equal(false);
    expect(report.status).to.equal('blocked');
    expect(report.dependencyReview.routes.classification).to.equal('unknown');
    expect(report.dependencyReview.operator.CompliantStableCoin.granted).to.equal(false);
    for (const name of [
      'ComplianceEngine:OPERATOR_ROLE',
      'TestUSD.complianceEngine',
      'TestUSD:local-runtime',
      'CompliantStableCoin:local-runtime',
    ]) {
      expect(report.checks.filter((row) => row.name === name)).to.deep.equal([
        { name, status: 'blocked' },
      ]);
    }
  });

  it('does not treat malformed booleans or trailing data as evidence of an operator grant', async function () {
    const { finalizedReader } = require('../scripts/lib/governance-state.cjs');
    const header = { number: '0x1234', hash: ethers.id('anchor') };
    let result = ethers.toBeHex(2, 32);
    const memory = async (method) => {
      if (method === 'eth_chainId') return '0xaa36a7';
      if (method === 'eth_getBlockByNumber') return header;
      if (method === 'eth_call') return result;
      throw Error('unexpected method');
    };
    const reader = await finalizedReader(memory, 11155111);
    const read = () =>
      reader.call(
        current.ComplianceEngine,
        'hasRole(bytes32,address) view returns (bool)',
        ethers.id('OPERATOR_ROLE'),
        current.FidesCompliance
      );
    for (const value of [ethers.toBeHex(2, 32), ethers.toBeHex(1, 32) + '00'.repeat(32)]) {
      result = value;
      await assert.rejects(read(), /Invalid governance readback/);
    }
    result = ethers.toBeHex(1, 32);
    expect(await read()).to.equal(true);
    const signature = 'facets() view returns ((address facetAddress,bytes4[] functionSelectors)[])';
    const iface = new ethers.Interface(['function ' + signature]);
    result = iface.encodeFunctionResult('facets', [[[current.ComplianceEngine, ['0x91d14854']]]]);
    const [facet] = await reader.call(current.ComplianceEngine, signature);
    expect(facet.functionSelectors[0]).to.equal('0x91d14854');
  });

  it('refuses an unrecognized compiler before consulting any historical revision', function () {
    const { spawnSync } = require('node:child_process');
    const path = require('node:path');
    const result = spawnSync(
      process.execPath,
      [path.join(__dirname, '../scripts/reproduce-governance-assets.js'), __filename],
      { env: {}, encoding: 'utf8', timeout: 5000 }
    );
    expect(result.status).to.equal(1);
    expect(result.stdout).to.equal('');
    expect(result.stderr).to.include('Local asset reproduction failed');
    expect(result.stderr).not.to.include(__filename);
  });
});
