require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseSubscriptionId } = require('../scripts/lib/chainlink-config.cjs');

const root = path.join(__dirname, '..');

describe('Deployment script safety', function () {
  it('rejects placeholder subscriptions and accepts the full valid uint64 range', function () {
    for (const invalid of [undefined, '', '0', '-1', '1.5', '1e3', '18446744073709551616']) {
      expect(() => parseSubscriptionId(invalid)).to.throw('CHAINLINK_SUBSCRIPTION_ID');
    }
    expect(parseSubscriptionId(' 1 ')).to.equal('1');
    expect(parseSubscriptionId('18446744073709551615')).to.equal('18446744073709551615');
  });

  it('keeps read-only acceptance independent of ignored deployment files', function () {
    const script = path.join(root, 'scripts', 'verify-onchain-readonly.js');
    const source = fs.readFileSync(script, 'utf8');
    expect(source).not.to.include("require('../deployments/sepolia-latest.json')");

    const result = spawnSync(process.execPath, [script], {
      cwd: root,
      env: { ...process.env, TESTNET_ADMIN_ADDRESS: '', SEPOLIA_RPC: 'http://127.0.0.1:1' },
      encoding: 'utf8',
      timeout: 30000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, output).to.equal(2);
    expect(output).to.include('TESTNET_ADMIN_ADDRESS must be explicitly set');
    expect(output).not.to.include('sepolia-latest.json');
  });

  it('fails closed before historical scripts can touch old addresses', function () {
    for (const name of ['deploy-minimal-riskoracle-sepolia.js', 'upgrade-proxy.js']) {
      const result = spawnSync(process.execPath, [path.join(root, 'scripts', name)], {
        encoding: 'utf8',
        timeout: 30000,
      });
      expect(result.status, result.stderr).to.equal(1);
      expect(result.stderr).to.include('deprecated contract script is disabled');
    }
  });

  it('completes the canonical deployment on an isolated local chain', function () {
    this.timeout(120000);
    const hardhatPackage = require.resolve('hardhat/package.json');
    const hardhatCli = path.join(path.dirname(hardhatPackage), require(hardhatPackage).bin.hardhat);
    const result = spawnSync(process.execPath, [
      hardhatCli, 'run', 'scripts/deploy-full.js', '--network', 'hardhat',
    ], {
      cwd: root,
      env: { ...process.env, HARDHAT_NETWORK: 'hardhat' },
      encoding: 'utf8',
      timeout: 110000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, output).to.equal(0);
    expect(output).to.include('Deployment Complete');
    if (process.env.ADMIN_PRIVATE_KEY) expect(output).not.to.include(process.env.ADMIN_PRIVATE_KEY);

    const record = JSON.parse(fs.readFileSync(path.join(root, 'deployments', 'hardhat-latest.json'), 'utf8'));
    expect(record.chainId).to.equal(31337);
    for (const name of ['RiskRegistry', 'PolicyEngine', 'DiamondComplianceEngine', 'FidesCompliance']) {
      expect(record.contracts[name]?.address).to.match(/^0x[0-9a-fA-F]{40}$/);
    }
    expect(Object.keys(record.contracts.DiamondComplianceEngine.facets)).to.have.length(6);
  });
});
