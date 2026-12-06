require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

describe('RiskOracleLite retirement safeguards', function () {
  it('rejects unsupported response types before invoking Chainlink', async function () {
    const [owner, other] = await ethers.getSigners();
    const Lite = await ethers.getContractFactory('RiskOracleLite');
    const lite = await Lite.deploy(owner.address, ethers.id('don'), 1, other.address);

    for (const requestType of [0, 2, 3, 4]) {
      await expect(lite.requestRiskUpdate(requestType, 'return new Uint8Array()', 1, 100000))
        .to.be.revertedWithCustomError(lite, 'InvalidRequestType');
    }
  });

  it('refuses to execute the deprecated deployment script', function () {
    const script = path.join(__dirname, '..', 'scripts', 'deploy-riskoracle-lite-sepolia.js');
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(result.status).to.equal(1);
    expect(result.stderr).to.include('RiskOracleLite is deprecated and cannot be deployed');
  });
});
