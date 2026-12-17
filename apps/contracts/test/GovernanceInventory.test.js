require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers, upgrades, network } = require('hardhat');
const { deployPilot } = require('../scripts/lib/pilot.cjs');
const { readImplementationAddress } = require('../scripts/lib/proxy.cjs');

describe('Read-only governance inventory', function () {
  let pilot, deployment, policy, snapshot;
  const send = (method, params) => network.provider.send(method, params);
  async function inspect(overrides = {}) {
    const { auditGovernance } = require('../scripts/lib/governance-audit.cjs');
    return auditGovernance({ send, deployment, policy, ...overrides });
  }
  before(async function () {
    const historyStartBlock = (await ethers.provider.getBlockNumber()) + 1;
    pilot = await deployPilot({ ethers, upgrades, network });
    const {
      governor,
      registry,
      policy: engine,
      admin,
      diamond,
      roots,
      guard,
      vault,
      compliance,
      facets,
    } = pilot;
    const timelock = await ethers.deployContract('FidesOriginTimelock', [
      [governor.address],
      [governor.address],
      governor.address,
    ]);
    const token = await ethers.deployContract('TestUSD');
    const stable = await ethers.deployContract('CompliantStableCoin', [
      'Mock USD',
      'mUSD',
      diamond.target,
    ]);
    await token.setComplianceEngine(diamond.target);
    await engine.grantRole(await engine.COMPLIANCE_ENGINE_ROLE(), diamond.target);
    await admin.grantRoleWithReason(await admin.OPERATOR_ROLE(), stable.target, 'local test');
    pilot.timelock = timelock;
    const current = {
      RiskRegistry: registry.target,
      PolicyEngine: engine.target,
      ComplianceEngine: diamond.target,
      FidesCompliance: compliance.target,
      QuarantineVault: vault.target,
      MerkleRiskRegistry: roots.target,
      FidesOriginTimelock: timelock.target,
      TestUSD: token.target,
      CompliantStableCoin: stable.target,
      PreTransactionGuard: guard.target,
    };
    const proxies = {};
    for (const name of ['RiskRegistry', 'PolicyEngine', 'FidesCompliance']) {
      proxies[name] = {
        proxy: current[name],
        implementation: await readImplementationAddress(ethers.provider, current[name]),
      };
    }
    deployment = { current, proxies, diamond: { diamond: diamond.target, facets }, chainId: 31337 };
    policy = { legacyAdmins: [governor.address], historyStartBlock };
    await send('hardhat_mine', ['0x41']);
  });

  beforeEach(async function () {
    snapshot = await send('evm_snapshot', []);
  });
  afterEach(async function () {
    await send('evm_revert', [snapshot]);
  });

  it('reads every deployment at one finalized block and refuses to certify missing history', async function () {
    const reads = [];
    const report = await inspect({
      policy: { legacyAdmins: [pilot.governor.address] },
      send: async (method, params) => {
        reads.push({ method, params });
        return send(method, params);
      },
    });
    expect(report.status).to.equal('blocked');
    expect(report.readOnly).to.equal(true);
    expect(report.transactionSubmitted).to.equal(false);
    expect(report.writeAuthorized).to.equal(false);
    expect(report.contracts.map((c) => c.name)).to.have.members(Object.keys(deployment.current));
    for (const target of report.contracts) {
      expect(target.history.status).to.equal('unknown');
      expect(
        target.roles.find((role) => role.role === 'DEFAULT_ADMIN_ROLE').legacyResults[0].hasRole
      ).to.equal(true);
    }
    expect(
      report.contracts.find((c) => c.name === 'QuarantineVault').roles.map((r) => r.role)
    ).to.include.members(['RELEASE_ROLE', 'EMERGENCY_ROLE', 'QUARANTINE_ROLE']);
    expect(
      report.contracts.find((c) => c.name === 'FidesCompliance').roles.map((r) => r.role)
    ).to.include.members(['ADMIN_ROLE', 'OPERATOR_ROLE']);
    for (const { method, params } of reads) {
      expect([
        'eth_getCode',
        'eth_getStorageAt',
        'eth_chainId',
        'eth_call',
        'eth_getBlockByNumber',
        'eth_getLogs',
      ]).to.include(method);
      if (['eth_getCode', 'eth_getStorageAt', 'eth_call'].includes(method)) {
        expect(params.at(-1)).to.equal(ethers.toQuantity(report.block.number));
      }
    }
  });

  it('reconstructs grants and revocations, including unexpected members and emergency mappings', async function () {
    const { registry, timelock, pauser, issuer, governor } = pilot;
    const role = await registry.ORACLE_ROLE();
    await registry.grantRole(role, pauser.address);
    await registry.grantRole(role, issuer.address);
    await registry.revokeRole(role, pauser.address);
    await timelock.addEmergencyOperator(pauser.address);
    await send('hardhat_mine', ['0x41']);
    const report = await inspect({
      policy: {
        historyStartBlock: policy.historyStartBlock,
        legacyAdmins: [pauser.address],
        roles: { RiskRegistry: { ORACLE_ROLE: [governor.address] } },
      },
    });
    const get = (name) => report.contracts.find((c) => c.name === name);
    for (const c of report.contracts) expect(c.history.status, c.name).to.equal('pass');
    const publishers = get('RiskRegistry').roles.find((r) => r.role === 'ORACLE_ROLE');
    expect(publishers.members).to.have.members([governor.address, issuer.address]);
    expect(publishers.status).to.equal('blocked');
    expect(publishers.legacyResults[0].hasRole).to.equal(false);
    expect(
      get('FidesOriginTimelock').roles.find((r) => r.role === 'EMERGENCY_OPERATOR').members
    ).to.deep.equal([pauser.address]);
    expect(
      get('ComplianceEngine').roles.find((r) => r.role === 'OPERATOR_ROLE').additionalAdmin
    ).to.equal(ethers.id('ADMIN_ROLE'));
    expect(get('FidesCompliance').roles.find((r) => r.role === 'ADMIN_ROLE').admin).to.equal(
      ethers.id('ADMIN_ROLE')
    );
  });

  it('does not trust a truncated archive or an unknown role', async function () {
    const { registry, receiver } = pilot;
    await registry.grantRole(ethers.id('UNDECLARED_ROLE'), receiver.address);
    await send('hardhat_mine', ['0x41']);
    const result = await inspect();
    const registryReport = result.contracts.find((c) => c.name === 'RiskRegistry');
    expect(registryReport.unrecognizedRoles).to.include(ethers.id('UNDECLARED_ROLE'));
    expect(registryReport.history.status).to.equal('blocked');
    const partial = await inspect({
      send: async (method, params) => {
        if (method === 'eth_getLogs') throw new Error('sensitive endpoint text');
        return send(method, params);
      },
    });
    expect(partial.contracts.every((c) => c.history.status === 'unknown')).to.equal(true);
    expect(JSON.stringify(partial)).not.to.include('sensitive endpoint text');
    const recent = await inspect({ policy: { ...policy, historyStartBlock: result.block.number } });
    expect(recent.contracts.every((c) => c.history.status === 'unknown')).to.equal(true);
  });

  it('checks each ERC-1967 slot, Diamond owner, full selector ownership and wiring', async function () {
    const report = await inspect();
    expect(report.proxies.map((row) => row.name)).to.have.members(Object.keys(deployment.proxies));
    for (const proxy of report.proxies) {
      expect(proxy.status, proxy.name).to.equal('pass');
      expect(proxy.delaySeconds).to.equal(172800);
      expect(proxy.implementation).to.equal(deployment.proxies[proxy.name].implementation);
    }
    expect(report.diamond.owner).to.equal(pilot.governor.address);
    expect(report.diamond.delaySeconds).to.equal(172800);
    expect(report.diamond.routesStatus).to.equal('pass');
    expect(
      report.diamond.selectors[pilot.hook.interface.getFunction('preTransferHook').selector]
    ).to.equal('AssetComplianceFacet');
    expect(report.controls['FidesCompliance.guardEnabled']).to.equal(true);
    expect(report.controls['PreTransactionGuard.blockThreshold']).to.equal(80);
    expect(report.controls['FidesOriginTimelock.getMinDelay']).to.equal(172800);
    expect(report.controls['FidesOriginTimelock.getEmergencyDelay']).to.equal(14400);
    expect(report.checks.find((c) => c.name === 'diamond:owner').status).to.equal('blocked');
    expect(JSON.stringify(report)).to.include('RiskRegistry');
  });

  it('blocks a changed implementation, swapped Diamond routing, disabled Guard or incomplete finality', async function () {
    const modified = structuredClone(deployment);
    modified.proxies.FidesCompliance.implementation = pilot.registry.target;
    const facets = modified.diamond.facets;
    [facets.AssetComplianceFacet, facets.AdminFacet] = [
      facets.AdminFacet,
      facets.AssetComplianceFacet,
    ];
    await pilot.compliance.disableGuard();
    await send('hardhat_mine', ['0x41']);
    const report = await inspect({ deployment: modified });
    expect(report.proxies.find((p) => p.name === 'FidesCompliance').status).to.equal('blocked');
    expect(report.diamond.routesStatus).to.equal('blocked');
    expect(report.checks.find((c) => c.name === 'FidesCompliance.guardEnabled').status).to.equal(
      'blocked'
    );
    await expect(inspect({ deployment: { ...deployment, chainId: 1 } })).to.be.rejectedWith(
      'Unexpected governance network'
    );
    await expect(
      inspect({
        send: async (method, params) => {
          if (method === 'eth_getBlockByNumber' && params[0] === 'finalized') return null;
          return send(method, params);
        },
      })
    ).to.be.rejectedWith('A finalized block is required');
    await expect(
      inspect({
        send: async (method, params) => {
          const data = await send(method, params);
          return method === 'eth_getBlockByNumber' && params[0] !== 'finalized'
            ? { ...data, hash: ethers.id('orphan') }
            : data;
        },
      })
    ).to.be.rejectedWith('Finalized anchor changed');
  });

  it('detects authority conflicts, an open executor and a non-Safe without requesting any write', async function () {
    const { timelock, issuer, governor, payer, receiver, verifier } = pilot;
    await timelock.grantRole(await timelock.EXECUTOR_ROLE(), ethers.ZeroAddress);
    await send('hardhat_mine', ['0x41']);
    const report = await inspect({
      policy: {
        ...policy,
        safe: issuer.address,
        owners: [payer.address, receiver.address, verifier.address],
        threshold: 2,
      },
    });
    const checks = new Map(report.checks.map(({ name, status }) => [name, status]));
    for (const name of [
      'safe:identity',
      'separation:publish-upgrade',
      'separation:vault',
      'FidesOriginTimelock:EXECUTOR_ROLE',
      'privileged-admin-policy',
    ]) {
      expect(checks.get(name), name).to.equal('blocked');
    }
    expect(report.conflicts.publishUpgrade).to.include(governor.address);
    expect(report.writeAuthorized).to.equal(false);
    const noPolicy = await inspect({ policy: {} });
    expect(noPolicy.checks.find((c) => c.name === 'safe:identity').status).to.equal('unknown');
    await expect(
      inspect({ policy: { owners: [issuer.address, issuer.address] } })
    ).to.be.rejectedWith('Duplicate address');
  });

  it('compares separate role allowlists and reports a single unavailable read without hiding other results', async function () {
    const { registry, governor, guard, payer } = pilot;
    const report = await inspect({
      policy: {
        historyStartBlock: policy.historyStartBlock,
        legacyAdmins: [payer.address],
        roles: { RiskRegistry: { ORACLE_ROLE: [governor.address] } },
      },
      send: async (method, params) => {
        if (
          method === 'eth_call' &&
          params[0].to === guard.target &&
          params[0].data.startsWith(guard.interface.getFunction('getRoleAdmin').selector)
        ) {
          throw new Error('do not expose raw provider text');
        }
        return send(method, params);
      },
    });
    const oracle = report.contracts
      .find((c) => c.address === registry.target)
      .roles.find((r) => r.role === 'ORACLE_ROLE');
    expect(oracle.status).to.equal('pass');
    expect(
      report.contracts
        .find((c) => c.address === guard.target)
        .roles.every((r) => r.status === 'unknown')
    ).to.equal(true);
    expect(report.checks.find((c) => c.name === 'separation:publish-upgrade').status).to.equal(
      'blocked'
    );
    expect(JSON.stringify(report)).not.to.include('do not expose raw provider text');
    expect(report.status).to.equal('blocked');
  });

  it('fails closed without printing RPC credentials or raw provider errors', function () {
    const { spawnSync } = require('node:child_process');
    const path = require('node:path');
    const result = spawnSync(
      process.execPath,
      [path.resolve(__dirname, '../scripts/governance-preflight.js')],
      {
        encoding: 'utf8',
        timeout: 5000,
        env: {
          ...process.env,
          GOVERNANCE_SAFE_ADDRESS: 'invalid',
          SEPOLIA_RPC: 'invalid://synthetic-sensitive-input',
        },
      }
    );
    expect(result.status).to.equal(1);
    expect(result.stderr).not.to.include('synthetic-sensitive-input');
    expect(result.stderr).not.to.include(process.cwd());
    expect(result.stderr).to.include('no authorization');
  });

  it('treats an offline migration plan only as a review draft and rejects duplicate signers and unordered stages', function () {
    const { spawnSync } = require('node:child_process');
    const path = require('node:path');
    const fs = require('node:fs');
    const file = path.resolve(__dirname, '../cache/test-governance-draft.json');
    const draft = {
      ...require('../governance-migration.example.json'),
      confirmedByHardwareOwners: true,
      safe: pilot.timelock.target,
      owners: pilot.witnesses.map((w) => w.address),
      threshold: 2,
      externalAudit: { reportUrl: 'https://example.invalid/audit', criticalOpen: 0, highOpen: 0 },
    };
    const validate = (data) => {
      fs.writeFileSync(file, JSON.stringify(data));
      const result = spawnSync(
        process.execPath,
        [path.resolve(__dirname, '../scripts/governance-migration-plan.js'), file],
        { encoding: 'utf8' }
      );
      return JSON.parse(result.stdout);
    };
    const valid = validate(draft);
    expect(valid.status).to.equal('review-only');
    expect(valid.writeAuthorized).to.equal(false);
    for (const invalid of [
      { ...draft, safe: ethers.ZeroAddress },
      { ...draft, owners: [...draft.owners, draft.owners[0]] },
      { ...draft, steps: [...draft.steps].reverse() },
      {
        ...draft,
        steps: [
          ...draft.steps,
          { stage: 'broadcast', execute: false, type: 'safe-multisig-proposal' },
        ],
      },
    ])
      expect(validate(invalid).status).to.equal('blocked');
  });

  it('blocks role-admin drift and reconciles a revoked privilege against live membership', async function () {
    const { registry, issuer, governor, payer } = pilot;
    const oracle = await registry.ORACLE_ROLE();
    await registry.grantRole(oracle, issuer.address);
    await registry.revokeRole(oracle, issuer.address);
    await send('hardhat_mine', ['0x41']);
    const root = await registry.DEFAULT_ADMIN_ROLE();
    const report = await inspect({
      policy: {
        historyStartBlock: policy.historyStartBlock,
        legacyAdmins: [payer.address],
        roles: {
          RiskRegistry: { DEFAULT_ADMIN_ROLE: [governor.address], ORACLE_ROLE: [governor.address] },
        },
      },
      send: async (method, params) => {
        if (method === 'eth_call' && params[0].to === registry.target) {
          if (params[0].data === registry.interface.encodeFunctionData('getRoleAdmin', [root]))
            return oracle;
          if (
            params[0].data ===
            registry.interface.encodeFunctionData('hasRole', [oracle, issuer.address])
          ) {
            return ethers.AbiCoder.defaultAbiCoder().encode(['bool'], [true]);
          }
        }
        return send(method, params);
      },
    });
    const rows = report.contracts.find((c) => c.name === 'RiskRegistry').roles;
    expect(rows.find((r) => r.id === root).status).to.equal('blocked');
    expect(rows.find((r) => r.id === oracle).eventAgreement).to.equal(false);
    expect(rows.find((r) => r.id === oracle).status).to.equal('blocked');
  });

  it('matches TestUSD delegated role administrators and leaves an unverified non-timelock owner unknown', async function () {
    const report = await inspect({ policy: { historyStartBlock: policy.historyStartBlock } });
    const roles = report.contracts.find((c) => c.name === 'TestUSD').roles;
    for (const role of roles.filter((r) => ['OPERATOR_ROLE', 'VIEWER_ROLE'].includes(r.role))) {
      expect(role.admin).to.equal(ethers.id('ADMIN_ROLE'));
      expect(role.status, role.role).to.equal('unknown');
    }
    expect(report.checks.find((c) => c.name === 'diamond:owner').status).to.equal('unknown');
    expect(report.status).to.equal('blocked');
  });

  it('separates direct ownership from a timelock-only mandate and never approves an unverified Safe', async function () {
    const strict = await inspect({ policy: { diamondOwnerPolicy: 'timelock-only' } });
    expect(strict.diamond.ownerIsTimelock).to.equal(false);
    expect(strict.checks.find((c) => c.name === 'diamond:owner').status).to.equal('blocked');
    const claimed = await inspect({ policy: { safe: pilot.governor.address } });
    expect(claimed.checks.find((c) => c.name === 'diamond:owner').status).to.equal('blocked');
    expect(claimed.writeAuthorized).to.equal(false);
  });

  it('reports missing read-only routes separately and verifies every remaining selector at the same anchor', async function () {
    const loupe = await ethers.getContractAt('DiamondLoupeFacet', pilot.diamond.target);
    const core = await ethers.getContractAt('ComplianceCoreFacet', pilot.diamond.target);
    const omitted = [
      pilot.admin.interface.getFunction('quarantineList').selector,
      core.interface.getFunction('assessTransfer').selector,
    ];
    const calls = new Set();
    const report = await inspect({
      send: async (method, params) => {
        if (method === 'eth_call' && params[0].to === pilot.diamond.target) {
          const data = params[0].data;
          const abi = loupe.interface;
          if (data === abi.encodeFunctionData('facets', [])) {
            const [facets] = abi.decodeFunctionResult('facets', await send(method, params));
            return abi.encodeFunctionResult('facets', [
              facets.map(([addr, selectors]) => [
                addr,
                selectors.filter((item) => !omitted.includes(item)),
              ]),
            ]);
          }
          if (data.startsWith(abi.getFunction('facetAddress').selector)) {
            const [selector] = abi.decodeFunctionData('facetAddress', data);
            calls.add(selector);
            if (omitted.includes(selector))
              return abi.encodeFunctionResult('facetAddress', [ethers.ZeroAddress]);
          }
        }
        return send(method, params);
      },
    });
    const { routeDifferences: delta } = report.diamond;
    expect(report.diamond.routesStatus).to.equal('blocked');
    expect(delta.missing.map((f) => f.signature)).to.have.members([
      'quarantineList(uint256)',
      'assessTransfer(address,address,uint256,address,uint256)',
    ]);
    expect(delta.missing.every((f) => f.mutability === 'view')).to.equal(true);
    expect(delta.misrouted).to.be.empty;
    expect(delta.readbackMismatch).to.be.empty;
    expect(calls.size).to.equal(delta.compiledCount);
    expect(delta.observedCount).to.equal(delta.compiledCount - 2);
    expect(report.diamond.routeDigest).to.match(/^0x[0-9a-f]{64}$/);
  });
});
