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

  it('exports the exact signed transaction and verifies receipt logs, balances, quota and nonce', async function () {
    const { rehearsePilot } = require('../scripts/lib/pilot.cjs');
    const report = await rehearsePilot(pilot);
    expect(report.chainId).to.equal(31337);
    expect(report.receipt.status).to.equal(1);
    expect(report.before).to.include({ payer: 1000n, receiver: 0n, remaining: 120n, used: false });
    expect(report.after).to.include({ payer: 900n, receiver: 100n, remaining: 20n, used: true });
    expect(report.receipt.logs).to.have.length(2);
    expect(report.intentHash).to.equal(report.receipt.logs[1].topics[1]);
    expect(report.finality).to.equal('local-only');
  });

  it('binds the chain, verifying contract, executor, selector, amount and both signatures', async function () {
    const { asset, domain, executor, payer, receiver, roots } = pilot;
    await preparePilot(pilot);
    const [intent, payerSig, permit] = await signTransfer(pilot);
    const execute = asset.connect(executor).executeTransfer;
    await expect(
      asset.connect(receiver).executeTransfer(intent, payerSig, permit)
    ).to.be.revertedWithCustomError(asset, 'InvalidIntent');
    await expect(
      execute({ ...intent, selector: '0x00000000' }, payerSig, permit)
    ).to.be.revertedWithCustomError(asset, 'InvalidIntent');
    for (const changes of [{ amount: 99n }, { to: executor.address }, { nonce: 2n }]) {
      await expect(
        execute({ ...intent, ...changes }, payerSig, permit)
      ).to.be.revertedWithCustomError(asset, 'InvalidPayerSignature');
    }
    for (const changes of [{ chainId: 11155111 }, { verifyingContract: roots.target }]) {
      const wrong = await signTransfer({ ...pilot, domain: { ...domain, ...changes } });
      await expect(execute(...wrong)).to.be.revertedWithCustomError(asset, 'InvalidPayerSignature');
    }
    await expect(execute(intent, permit, permit)).to.be.revertedWithCustomError(
      asset,
      'InvalidPayerSignature'
    );
    await expect(execute(intent, payerSig, payerSig)).to.be.revertedWithCustomError(
      asset,
      'InvalidPermit'
    );
    await expect(
      execute(...(await signTransfer(pilot, { deadline: intent.validAfter + 301 })))
    ).to.be.revertedWithCustomError(asset, 'InvalidWindow');
    await time.increaseTo(intent.deadline);
    await expect(execute(intent, payerSig, permit)).to.be.revertedWithCustomError(
      asset,
      'InvalidWindow'
    );
    expect(await asset.remaining(payer.address)).to.equal(120n);
  });

  describe('17 legacy whitelist and pilot hard denials', function () {
    let signed;
    let firstBlock;

    function legacyPreview(amount = 100n) {
      const { compliance, asset, payer, receiver } = pilot;
      return compliance
        .connect(payer)
        .previewTransaction(payer.address, receiver.address, amount, asset.target, 0);
    }

    beforeEach(async function () {
      const { compliance, asset, receiver, registry } = pilot;
      // Tighten only the legacy quarantine threshold. Keep the Guard and Diamond unchanged.
      await compliance.proposeMinRiskScoreForQuarantine(15);
      await compliance.proposeWhitelist(receiver.address, true);
      await time.increase(await compliance.SETTER_DELAY());
      await compliance.executeMinRiskScoreForQuarantine();
      await preparePilot(pilot);
      expect(await compliance.guardEnabled()).to.equal(true);
      expect(await compliance.minRiskScoreForQuarantine()).to.equal(15n);
      expect(await compliance.isWhitelisted(receiver.address)).to.equal(false);
      expect(await legacyPreview()).to.deep.equal([false, 15n]);
      await expect(compliance.executeWhitelistUpdate()).to.emit(compliance, 'WhitelistUpdated');
      expect(await compliance.isWhitelisted(receiver.address)).to.equal(true);
      expect(await legacyPreview()).to.deep.equal([true, 15n]);
      await time.increase(await registry.MIN_UPDATE_INTERVAL());
      signed = await signTransfer(pilot);
      await asset.connect(pilot.executor).executeTransfer.staticCall(...signed);
      firstBlock = (await ethers.provider.getBlockNumber()) + 1;
    });

    async function rejected(args, contract, error, caller = pilot.executor) {
      const { compliance, asset, payer, receiver, hook } = pilot;
      await expect(
        asset.connect(caller).executeTransfer(...args, { gasLimit: 500000 })
      ).to.be.revertedWithCustomError(contract, error);
      expect(await compliance.isWhitelisted(receiver.address)).to.equal(true);
      expect(await asset.balanceOf(payer.address)).to.equal(1000n);
      expect(await asset.balanceOf(receiver.address)).to.equal(0n);
      expect(await asset.remaining(payer.address)).to.equal(120n);
      expect(await asset.nonceUsed(payer.address, args[0].nonce)).to.equal(false);
      expect(await asset.lastTransferAt(payer.address)).to.equal(0n);
      expect(await hook.getDailySpent(payer.address, asset.target)).to.equal(0n);
      expect(await asset.queryFilter(asset.filters.Transfer(), firstBlock)).to.be.empty;
      expect(await asset.queryFilter(asset.filters.IntentConsumed(), firstBlock)).to.be.empty;
    }

    it('blocks a newly sanctioned receiver even when its score stays low', async function () {
      const { registry, receiver, hook } = pilot;
      await registry.updateRiskProfile(receiver.address, 10, 1, [], true);
      expect(await registry.getProfileLight(receiver.address)).to.deep.equal([10n, 1n, true, true]);
      const [allowed] = await legacyPreview();
      expect(allowed).to.equal(false);
      await rejected(signed, hook, 'RiskBlocked');
    });

    it('respects a Diamond pause and an independent pilot freeze', async function () {
      const { admin, asset, executor, pauser } = pilot;
      await admin.pause();
      expect(await admin.paused()).to.equal(true);
      expect(await legacyPreview()).to.deep.equal([true, 15n]);
      await rejected(signed, asset, 'SnapshotChanged');
      await admin.unpause();
      await asset.connect(executor).executeTransfer.staticCall(...signed);
      await asset.connect(pauser).freeze();
      expect(await asset.frozen()).to.equal(true);
      await rejected(signed, asset, 'Inactive');
    });

    it('requires the named executor, payer signature and issuer permit separately', async function () {
      const { asset, receiver, executor } = pilot;
      const [intent, signature, permit] = signed;
      await rejected(signed, asset, 'InvalidIntent', receiver);
      await rejected([intent, '0x', permit], asset, 'InvalidPayerSignature');
      await rejected([intent, signature, '0x'], asset, 'InvalidPermit');
      await asset.connect(executor).executeTransfer.staticCall(...signed);
    });

    it('enforces the pilot daily limit on a signed amount allowed by the legacy preview', async function () {
      const { asset } = pilot;
      const amount = (await asset.DAILY_LIMIT()) + 1n;
      expect(await legacyPreview(amount)).to.deep.equal([true, 15n]);
      await rejected(await signTransfer(pilot, { amount }), asset, 'DailyLimitExceeded');
    });
  });

  it('18 invalidates an in-flight approval at freeze, again at activation and on a root replacement', async function () {
    const { asset, executor, roots, payer } = pilot;
    await preparePilot(pilot);
    const args = await signTransfer(pilot);
    const execute = asset.connect(executor).executeTransfer;
    await execute.staticCall(...args);
    await asset.freeze();
    await expect(execute(...args)).to.be.revertedWithCustomError(asset, 'Inactive');
    await asset.activate(...(await signRelease(pilot, { dataVersion: 2 })));
    await expect(execute(...args)).to.be.revertedWithCustomError(asset, 'InvalidIntent');
    const fresh = await signTransfer(pilot);
    await execute.staticCall(...fresh);
    const original = await roots.merkleRoot();
    await roots.updateMerkleRoot(ethers.id('unconfirmed'));
    await expect(execute(...fresh)).to.be.revertedWithCustomError(asset, 'SnapshotChanged');
    await roots.updateMerkleRoot(original);
    await expect(execute(...fresh)).to.be.revertedWithCustomError(asset, 'SnapshotChanged');
    expect(await asset.remaining(payer.address)).to.equal(120n);
  });

  it('24 rechecks a new sanction in the Diamond hook and persists no transfer evidence', async function () {
    const { asset, executor, registry, payer, receiver, hook } = pilot;
    await preparePilot(pilot);
    await time.increase(3601);
    const args = await signTransfer(pilot);
    const execute = asset.connect(executor).executeTransfer;
    await execute.staticCall(...args);
    await registry.updateRiskProfile(receiver.address, 15, 1, [], true);
    const start = (await ethers.provider.getBlockNumber()) + 1;
    await expect(execute(...args, { gasLimit: 500000 })).to.be.revertedWithCustomError(
      hook,
      'RiskBlocked'
    );
    expect(await asset.queryFilter(asset.filters.Transfer(), start)).to.be.empty;
    expect(await asset.balanceOf(payer.address)).to.equal(1000n);
    expect(await asset.balanceOf(receiver.address)).to.equal(0n);
    expect(await asset.remaining(payer.address)).to.equal(120n);
    expect(await asset.nonceUsed(payer.address, 1n)).to.equal(false);
  });

  it('does not revive an unused permit after a revoked qualification is renewed', async function () {
    const { asset, executor, eligibility, verifier, receiver } = pilot;
    await preparePilot(pilot);
    const args = await signTransfer(pilot);
    const execute = asset.connect(executor).executeTransfer;
    await eligibility.connect(verifier).setValidity(asset.target, receiver.address, 0);
    await expect(execute(...args))
      .to.be.revertedWithCustomError(asset, 'Ineligible')
      .withArgs(receiver.address);
    await eligibility
      .connect(verifier)
      .setValidity(asset.target, receiver.address, (await time.latest()) + 3600);
    await expect(execute(...args)).to.be.revertedWithCustomError(asset, 'InvalidPermit');
    await execute(...(await signTransfer(pilot)));
  });

  it('uses ERC-1271 for the wallet and the issuer, including validity changes after simulation', async function () {
    const { asset, payer, receiver, issuer, executor } = pilot;
    async function wallet(owner) {
      const contract = await ethers.deployContract('PilotContractWallet', [owner.address]);
      await contract.waitForDeployment();
      return {
        address: contract.target,
        signTypedData: owner.signTypedData.bind(owner),
        contract: contract.connect(owner),
      };
    }
    const smartReceiver = await wallet(receiver);
    const smartIssuer = await wallet(issuer);
    const smartPilot = { ...pilot, receiver: smartReceiver, issuer: smartIssuer };
    await preparePilot(smartPilot);
    await asset.revokeIssuer();
    await asset.appointIssuer(smartIssuer.address);
    const execute = asset.connect(executor).executeTransfer;
    await execute(...(await signTransfer(smartPilot)));
    const back = await signTransfer({ ...smartPilot, payer: smartReceiver, receiver: payer });
    await execute.staticCall(...back);
    await smartReceiver.contract.setEnabled(false);
    await expect(execute(...back)).to.be.revertedWithCustomError(asset, 'InvalidPayerSignature');
    await smartReceiver.contract.setEnabled(true);
    await smartIssuer.contract.setEnabled(false);
    await expect(execute(...back)).to.be.revertedWithCustomError(asset, 'InvalidPermit');
    await smartIssuer.contract.setEnabled(true);
    await execute(...back);
    expect(await asset.balanceOf(payer.address)).to.equal(1000n);
  });

  it('22/23 distinguishes a successful FidesCompliance receipt from movement and custody', async function () {
    const { asset, admin, compliance, vault, guard, payer, receiver } = pilot;
    await preparePilot(pilot);
    await admin.setIssuerPolicy(asset.target, [120, 120, false, false, true, false, 60, []]);
    const check = compliance.connect(payer).checkAndExecuteTransaction;
    const args = [payer.address, receiver.address, 10, asset.target, (await time.latest()) + 300];
    expect(await check.staticCall(...args)).to.equal(true);
    await check(...args);
    expect(await check.staticCall(...args)).to.equal(false);
    const hold = await (await check(...args)).wait();
    expect(hold.status).to.equal(1);
    expect(hold.logs.some((log) => log.fragment?.name === 'TransactionQuarantined')).to.equal(true);
    await guard.updateSanctionedCache(receiver.address, true);
    expect(await check.staticCall(...args)).to.equal(false);
    const blocked = await (await check(...args)).wait();
    expect(blocked.status).to.equal(1);
    expect(
      blocked.logs.find((log) => log.fragment?.name === 'TransactionChecked').args.allowed
    ).to.equal(false);
    expect(await asset.balanceOf(payer.address)).to.equal(1000n);
    expect(await asset.balanceOf(receiver.address)).to.equal(0n);
    expect(await asset.balanceOf(vault.target)).to.equal(0n);
    expect(await vault.tokenQuarantinedAmount(asset.target)).to.equal(0n);
    expect(await asset.remaining(payer.address)).to.equal(120n);
  });

  it('rejects a policy-only release that tries to reuse a data version over a different root', async function () {
    const { asset, roots } = pilot;
    await preparePilot(pilot);
    await asset.freeze();
    await roots.updateMerkleRoot(ethers.id('different-root'));
    const changed = await signRelease(pilot, { policyVersion: 2 });
    await expect(asset.activate(...changed)).to.be.revertedWithCustomError(asset, 'InvalidRelease');
    expect(await asset.frozen()).to.equal(true);
  });

  it('maintains verifier separation after rotation and requires new credentials after recovery', async function () {
    const { asset, eligibility, pauser, verifier, executor, payer, receiver, witnesses } = pilot;
    await preparePilot(pilot);
    const expiry = (await time.latest()) + 600;
    for (const conflict of [pauser, witnesses[0]]) {
      await eligibility.rotateVerifier(conflict.address);
      for (const party of [payer, receiver])
        await eligibility.connect(conflict).setValidity(asset.target, party.address, expiry);
      await expect(
        asset.connect(executor).executeTransfer(...(await signTransfer(pilot)))
      ).to.be.revertedWithCustomError(asset, 'InvalidIssuer');
    }
    await eligibility.rotateVerifier(verifier.address);
    await expect(
      asset.connect(executor).executeTransfer(...(await signTransfer(pilot)))
    ).to.be.revertedWithCustomError(asset, 'Ineligible');
    expect(await asset.remaining(payer.address)).to.equal(120n);
  });

  it('conserves supply and consumes only successful amounts across both directions and a UTC rollover', async function () {
    const { asset, payer, receiver, executor } = pilot;
    await preparePilot(pilot);
    const execute = asset.connect(executor).executeTransfer;
    const reverse = { ...pilot, payer: receiver, receiver: payer };
    // Each line gives direction, amount, rejection reason (if any) and expected remaining budgets.
    const cases = [
      [reverse, 1n, 'InsufficientBalance', 120n, 120n],
      [pilot, 0n, 'InvalidIntent', 120n, 120n],
      [pilot, 75n, null, 45n, 120n],
      [reverse, 76n, 'InsufficientBalance', 45n, 120n],
      [reverse, 25n, null, 45n, 95n],
      [pilot, 46n, 'DailyLimitExceeded', 45n, 95n],
      [pilot, 45n, null, 0n, 95n],
      [reverse, 95n, null, 0n, 0n],
      [pilot, 1n, 'DailyLimitExceeded', 0n, 0n],
    ];
    for (const [i, [parties, amount, error, outbound, inbound]] of cases.entries()) {
      await time.increase(61);
      const args = await signTransfer(parties, { amount, nonce: i });
      const tx = execute(...args);
      if (error) await expect(tx).to.be.revertedWithCustomError(asset, error);
      else await (await tx).wait();
      expect(await asset.nonceUsed(parties.payer.address, i)).to.equal(!error);
      expect(await asset.remaining(payer.address)).to.equal(outbound);
      expect(await asset.remaining(receiver.address)).to.equal(inbound);
      expect(
        (await asset.balanceOf(payer.address)) + (await asset.balanceOf(receiver.address))
      ).to.equal(1000n);
    }
    expect(await asset.balanceOf(payer.address)).to.equal(1000n);
    await time.increaseTo((Math.floor((await time.latest()) / 86400) + 1) * 86400);
    expect(await asset.remaining(payer.address)).to.equal(120n);
    await expect(
      execute(...(await signTransfer(pilot, { amount: 1n, nonce: 2 })))
    ).to.be.revertedWithCustomError(asset, 'NonceUnavailable');
    await execute(...(await signTransfer(pilot, { amount: 120n, nonce: 12 })));
    expect(await asset.remaining(payer.address)).to.equal(0n);
  });

  it('honors dependency pauses and blocks missing profiles even if the Diamond default is changed', async function () {
    const { asset, payer, admin, registry, roots, executor, verifier, eligibility } = pilot;
    await preparePilot(pilot);
    const execute = asset.connect(executor).executeTransfer;
    const args = await signTransfer(pilot);
    for (const gate of [admin, registry, roots]) {
      await gate.pause();
      await expect(execute(...args)).to.be.revertedWithCustomError(asset, 'SnapshotChanged');
      await gate.unpause();
    }
    await admin.setBlockUnknownProfiles(false);
    await eligibility
      .connect(verifier)
      .setValidity(asset.target, executor.address, (await time.latest()) + 300);
    const missing = await signTransfer(pilot, { to: executor.address });
    await expect(execute(...missing))
      .to.be.revertedWithCustomError(asset, 'Ineligible')
      .withArgs(executor.address);
    expect(await asset.remaining(payer.address)).to.equal(120n);
    await time.increaseTo(Number((await asset.active()).validUntil));
    await expect(execute(...args)).to.be.revertedWithCustomError(asset, 'Inactive');
  });
});
