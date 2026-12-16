require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers, upgrades, network } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');
const {
  deployPilot,
  publishProfiles,
  signRelease,
  preparePilot,
  signTransfer,
} = require('../scripts/lib/pilot.cjs');

describe('PilotAsset / isolated transfer', function () {
  let pilot;
  let snapshot;
  before(async function () {
    pilot = await deployPilot({ ethers, upgrades, network });
  });
  beforeEach(async function () {
    snapshot = await ethers.provider.send('evm_snapshot', []);
    // Exercise the daily limit away from a UTC rollover, even on a busy shared test chain.
    await time.increaseTo((Math.floor((await time.latest()) / 86400) + 1) * 86400 + 21600);
  });
  afterEach(async function () {
    await ethers.provider.send('evm_revert', [snapshot]);
  });

  it('starts frozen with only the synthetic payer funded and no alternative balance entry', async function () {
    const { asset, payer, receiver } = pilot;
    expect(await asset.frozen()).to.equal(true);
    expect(await asset.balanceOf(payer.address)).to.equal(1000n);
    expect(await asset.balanceOf(receiver.address)).to.equal(0n);
    expect(await asset.totalSupply()).to.equal(1000n);
    for (const method of ['transfer', 'transferFrom', 'approve', 'mint', 'burn', 'batchTransfer']) {
      expect(asset.interface.hasFunction(method)).to.equal(false);
    }
  });

  it('limits fresh qualifications to a wallet and product and invalidates them on verifier rotation', async function () {
    const { eligibility, verifier, payer, receiver, asset, roots, executor } = pilot;
    const issue = eligibility.connect(verifier).setValidity;
    const expiry = (await time.latest()) + 3600;
    await expect(
      eligibility.connect(executor).setValidity(asset.target, payer.address, expiry)
    ).to.be.revertedWithCustomError(eligibility, 'Unauthorized');
    await expect(issue(asset.target, payer.address, expiry + 86400)).to.be.revertedWithCustomError(
      eligibility,
      'InvalidValidity'
    );
    await issue(asset.target, payer.address, expiry);
    expect(await eligibility.qualification(asset.target, payer.address)).to.equal(1n);
    expect(await eligibility.qualification(roots.target, payer.address)).to.equal(0n);
    expect(await eligibility.qualification(asset.target, receiver.address)).to.equal(0n);
    await issue(asset.target, payer.address, 0);
    expect(await eligibility.qualification(asset.target, payer.address)).to.equal(0n);
    await issue(asset.target, payer.address, expiry);
    expect(await eligibility.qualification(asset.target, payer.address)).to.equal(3n);
    await eligibility.rotateVerifier(executor.address);
    await eligibility.rotateVerifier(verifier.address);
    expect(await eligibility.qualification(asset.target, payer.address)).to.equal(0n);
    await issue(asset.target, payer.address, expiry);
    await time.increaseTo(expiry);
    expect(await eligibility.qualification(asset.target, payer.address)).to.equal(0n);
  });

  it('requires a frozen, reconciled release and two different witnesses on one digest', async function () {
    const { asset, pauser, executor, roots } = pilot;
    await publishProfiles(pilot);
    const [release, signers, signatures] = await signRelease(pilot);
    await expect(
      asset.connect(executor).activate(release, signers, signatures)
    ).to.be.revertedWithCustomError(asset, 'Unauthorized');
    await expect(
      asset.activate(release, [signers[0], signers[0]], [signatures[0], signatures[0]])
    ).to.be.revertedWithCustomError(asset, 'InvalidWitnesses');
    await expect(
      asset.activate({ ...release, policyVersion: 2 }, signers, signatures)
    ).to.be.revertedWithCustomError(asset, 'InvalidWitnesses');
    await expect(
      asset.activate(...(await signRelease(pilot, { root: ethers.id('wrong') })))
    ).to.be.revertedWithCustomError(asset, 'SnapshotChanged');
    await asset.activate(release, signers, signatures);
    expect(await asset.frozen()).to.equal(false);
    expect((await asset.active()).root).to.equal(await roots.merkleRoot());
    await expect(publishProfiles(pilot)).to.be.rejectedWith('must be frozen');
    await expect(asset.activate(release, signers, signatures)).to.be.revertedWithCustomError(
      asset,
      'NotFrozen'
    );
    await expect(asset.connect(executor).freeze()).to.be.revertedWithCustomError(
      asset,
      'Unauthorized'
    );
    await asset.connect(pauser).freeze();
    await expect(asset.activate(release, signers, signatures)).to.be.revertedWithCustomError(
      asset,
      'InvalidRelease'
    );
    await asset.activate(...(await signRelease(pilot, { policyVersion: 2 })));
    expect((await asset.active()).policyVersion).to.equal(2n);
  });

  it('19/20 transfers exactly 100 once, spending 120 → 20 locally and refusing reuse', async function () {
    const { asset, payer, receiver, executor, hook } = pilot;
    await preparePilot(pilot);
    const args = await signTransfer(pilot);
    const execute = asset.connect(executor).executeTransfer;
    await execute.staticCall(...args);
    expect(await asset.balanceOf(payer.address)).to.equal(1000n);
    expect(await asset.remaining(payer.address)).to.equal(120n);
    await expect(execute(...args))
      .to.emit(asset, 'Transfer')
      .withArgs(payer.address, receiver.address, 100n);
    expect(await asset.balanceOf(payer.address)).to.equal(900n);
    expect(await asset.balanceOf(receiver.address)).to.equal(100n);
    expect(await asset.remaining(payer.address)).to.equal(20n);
    expect(await hook.getDailySpent(payer.address, asset.target)).to.equal(0n);
    expect(await asset.nonceUsed(payer.address, args[0].nonce)).to.equal(true);
    await expect(execute(...args)).to.be.revertedWithCustomError(asset, 'NonceUnavailable');
    expect(await asset.remaining(payer.address)).to.equal(20n);
  });

  it('21 rechecks quota at execution when a different transfer filled it', async function () {
    const { asset, payer, receiver, executor } = pilot;
    await preparePilot(pilot);
    const first = await signTransfer(pilot, { amount: 120n, nonce: 2n });
    const second = await signTransfer(pilot, { amount: 1n });
    const execute = asset.connect(executor).executeTransfer;
    await execute.staticCall(...second);
    await execute(...first);
    await time.increase(61);
    await expect(execute(...second)).to.be.revertedWithCustomError(asset, 'DailyLimitExceeded');
    expect(await asset.balanceOf(payer.address)).to.equal(880n);
    expect(await asset.balanceOf(receiver.address)).to.equal(120n);
    expect(await asset.remaining(payer.address)).to.equal(0n);
    expect(await asset.nonceUsed(payer.address, 1n)).to.equal(false);
  });

  it('23/24 cooldown reverts without a debit or a custody claim and cannot extend itself', async function () {
    const { asset, payer, receiver, executor } = pilot;
    await preparePilot(pilot);
    const execute = asset.connect(executor).executeTransfer;
    await execute(...(await signTransfer(pilot)));
    const second = await signTransfer(pilot, { amount: 20n, nonce: 2n });
    await time.increase(30);
    await expect(execute(...second)).to.be.revertedWithCustomError(asset, 'PendingReview');
    expect(await asset.balanceOf(payer.address)).to.equal(900n);
    expect(await asset.balanceOf(receiver.address)).to.equal(100n);
    expect(await asset.remaining(payer.address)).to.equal(20n);
    expect(await asset.nonceUsed(payer.address, 2n)).to.equal(false);
    await time.increase(30);
    await execute(...second);
    expect(await asset.remaining(payer.address)).to.equal(0n);
  });

  it('28 lets the pauser revoke immediately and never revives permits on issuer reappointment', async function () {
    const { asset, payer, issuer, pauser, executor } = pilot;
    await preparePilot(pilot);
    const args = await signTransfer(pilot);
    const execute = asset.connect(executor).executeTransfer;
    await execute.staticCall(...args);
    await expect(asset.connect(executor).revokeIssuer()).to.be.revertedWithCustomError(
      asset,
      'Unauthorized'
    );
    await asset.connect(pauser).revokeIssuer();
    expect(await asset.issuer()).to.equal(ethers.ZeroAddress);
    await expect(execute(...args)).to.be.revertedWithCustomError(asset, 'InvalidIssuer');
    await expect(asset.connect(pauser).appointIssuer(issuer.address)).to.be.revertedWithCustomError(
      asset,
      'Unauthorized'
    );
    await asset.appointIssuer(issuer.address);
    await expect(execute(...args)).to.be.revertedWithCustomError(asset, 'InvalidIssuer');
    expect(await asset.nonceUsed(payer.address, 1n)).to.equal(false);
    expect(await asset.remaining(payer.address)).to.equal(120n);
    await execute(...(await signTransfer(pilot)));
  });

  it('allows the holder to cancel delegated execution before the signed deadline', async function () {
    const { asset, payer, executor } = pilot;
    await preparePilot(pilot);
    const args = await signTransfer(pilot);
    await asset.connect(payer).cancelNonce(args[0].nonce);
    await expect(asset.connect(executor).executeTransfer(...args)).to.be.revertedWithCustomError(
      asset,
      'NonceUnavailable'
    );
    expect(await asset.balanceOf(payer.address)).to.equal(1000n);
    expect(await asset.remaining(payer.address)).to.equal(120n);
  });

  it('invalidates active approvals when a profile is removed without a last-update timestamp change', async function () {
    const { asset, registry, executor } = pilot;
    await registry.updateRiskProfile(executor.address, 5, 1, [], false);
    await preparePilot(pilot);
    const args = await signTransfer(pilot);
    await registry.removeRiskProfile(executor.address);
    await expect(asset.connect(executor).executeTransfer(...args)).to.be.revertedWithCustomError(
      asset,
      'SnapshotChanged'
    );
  });
});
