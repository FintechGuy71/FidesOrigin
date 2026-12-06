require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');
const { getComplianceEngineFactory } = require('./shared/linkedFactories');
const { readImplementationAddress } = require('../scripts/lib/proxy.cjs');

describe('Linked deployment helpers', function () {
  it('preserves Merkle verification without mutable helper configuration', async function () {
    const { complianceEngine, owner } = await deployFidesOriginFixture();
    const leaf = ethers.keccak256(ethers.solidityPacked(
      ['bytes32'],
      [ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
        ['address', 'uint256', 'uint8'], [owner.address, 20, 1]
      ))]
    ));
    const [valid, compliant] = await complianceEngine.verifyMerkleRisk(owner.address, 20, 1, [], leaf);
    expect(valid).to.equal(true);
    expect(compliant).to.equal(true);
    const [, blocked] = await complianceEngine.verifyMerkleRisk(owner.address, 80, 1, [], leaf);
    expect(blocked).to.equal(false);
  });

  it('keeps view behavior and history through UUPS upgrades', async function () {
    const { complianceEngine, owner } = await deployFidesOriginFixture();
    await complianceEngine.checkAddressCompliance(owner.address);
    const before = await complianceEngine.getCheckHistoryLength();
    const Implementation = await getComplianceEngineFactory();
    const next = await Implementation.deploy();
    const proposal = await complianceEngine.proposeUpgrade(next.target);
    await proposal.wait();
    await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
    await ethers.provider.send('evm_mine');
    await complianceEngine.upgradeToAndCall(next.target, '0x');
    expect(await complianceEngine.getCheckHistoryLength()).to.equal(before);
    expect(await complianceEngine.getWalletPolicy(ethers.ZeroAddress)).to.not.be.null;
    expect(await readImplementationAddress(ethers.provider, await complianceEngine.getAddress()))
      .to.equal(await next.getAddress());
  });

  it('preserves address-check counters, history and reasons through the library', async function () {
    const { complianceEngine, riskRegistry, owner, operator } = await deployFidesOriginFixture();
    const lowRisk = await complianceEngine.checkAddressCompliance.staticCall(owner.address);
    expect(lowRisk.isCompliant).to.equal(true);
    expect(lowRisk.reason).to.equal('Low risk');
    await expect(complianceEngine.checkAddressCompliance(owner.address))
      .to.emit(complianceEngine, 'ComplianceCheckPerformed');
    expect(await complianceEngine.totalChecks()).to.equal(1);
    expect(await complianceEngine.addressCheckCount(owner.address)).to.equal(1);
    expect((await complianceEngine.getCheckRecord(0)).reason).to.equal('Low risk');

    await riskRegistry.updateRiskProfile(operator.address, 95, 4, [], false);
    const highRisk = await complianceEngine.checkAddressCompliance.staticCall(operator.address);
    expect(highRisk.isCompliant).to.equal(false);
    expect(highRisk.reason).to.equal('Critical');
    await complianceEngine.checkAddressCompliance(operator.address);
    expect(await complianceEngine.totalChecks()).to.equal(2);
    expect(await complianceEngine.addressCheckCount(operator.address)).to.equal(1);
    expect((await complianceEngine.getCheckRecord(1)).reason).to.equal('Critical');
  });

  it('decodes responses without changing score caps or sanctioned addresses', async function () {
    const Handler = await ethers.getContractFactory('RiskOracleResponse');
    const handler = await Handler.deploy();
    const coder = ethers.AbiCoder.defaultAbiCoder();
    const processResponse = handler.getFunction('process(uint8,bytes)');
    const scoring = await processResponse(2, coder.encode(['uint256'], [1000]));
    expect(scoring.kind).to.equal(1);
    expect(scoring.score).to.equal(255);

    const transaction = await processResponse(3, coder.encode(['uint256', 'bool'], [80, true]));
    expect(transaction.kind).to.equal(3);
    expect(transaction.score).to.equal(80);
    expect(transaction.sanctioned).to.equal(true);

    const accounts = [ethers.Wallet.createRandom().address, ethers.Wallet.createRandom().address];
    const sanctions = await processResponse(1, coder.encode(['address[]'], [accounts]));
    expect(sanctions.kind).to.equal(2);
    expect(sanctions.accounts).to.deep.equal(accounts);
    expect((await processResponse(1, '0x')).kind).to.equal(0);

    const truncated = coder.encode(['address[]'], [accounts]).slice(0, -64);
    expect((await processResponse(1, truncated)).kind).to.equal(0);
    const invalidHighBits = coder.encode(['uint256', 'uint256', 'uint256'], [32, 1, 2n ** 160n]);
    expect((await processResponse(1, invalidHighBits)).kind).to.equal(0);
    const excessiveLength = coder.encode(['uint256', 'uint256'], [32, 10001]);
    expect((await processResponse(1, excessiveLength)).kind).to.equal(0);
    const invalidOffset = coder.encode(['uint256', 'uint256'], [64, 0]);
    expect((await processResponse(1, invalidOffset)).kind).to.equal(0);
    expect((await processResponse(2, '0x')).kind).to.equal(0);
    expect((await processResponse(3, coder.encode(['uint256'], [1]))).kind).to.equal(0);
    expect((await processResponse(255, '0x')).kind).to.equal(0);
  });

  it('retains the original empty request ledger interface', async function () {
    const { riskOracle } = await deployFidesOriginFixture();
    expect(await riskOracle.requestCount()).to.equal(0);
    expect(await riskOracle.deferredCount()).to.equal(0);
    expect(await riskOracle.getAllRequestIdsLength()).to.equal(0);
    expect(await riskOracle.lastRequestId()).to.equal(ethers.ZeroHash);
  });
});
