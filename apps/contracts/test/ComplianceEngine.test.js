require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

describe('ComplianceEngine', function () {
  let complianceEngine, riskRegistry, policyEngine, owner, admin, oracle, operator, user1, user2, issuer;

  beforeEach(async function () {
    const fixture = await deployFidesOriginFixture();
    complianceEngine = fixture.complianceEngine;
    riskRegistry = fixture.riskRegistry;
    policyEngine = fixture.policyEngine;
    owner = fixture.owner;
    admin = fixture.admin;
    oracle = fixture.oracle;
    operator = fixture.operator;
    user1 = fixture.user1;
    user2 = fixture.user2;
    issuer = fixture.issuer;
  });

  describe('Deployment', function () {
    it('should set component addresses correctly', async function () {
      expect(await complianceEngine.riskRegistry()).to.equal(await riskRegistry.getAddress());
      expect(await complianceEngine.policyEngine()).to.equal(await policyEngine.getAddress());
    });

    it('should have ADMIN_ROLE assigned to deployer', async function () {
      const ADMIN_ROLE = await complianceEngine.ADMIN_ROLE();
      expect(await complianceEngine.hasRole(ADMIN_ROLE, owner.address)).to.be.true;
    });
  });

  describe('Core Compliance Checks', function () {
    it('should check address compliance for clean addresses', async function () {
      const [isCompliant, riskScore, reason] = await complianceEngine.checkAddressCompliance.staticCall(user1.address);
      // [F-05 FIX R2] 未知地址默认 fail-open（无档案不阻断）
      expect(isCompliant).to.be.true;
    });

    it('should fail closed for unknown address in strict mode (F-05 R2)', async function () {
      await complianceEngine.connect(owner).setBlockUnknownProfiles(true);
      const [isCompliant, , reason] = await complianceEngine.checkAddressCompliance.staticCall(user1.address);
      expect(isCompliant).to.be.false;
      expect(reason).to.include('fail closed');
      await complianceEngine.connect(owner).setBlockUnknownProfiles(false);
    });

    it('should check address compliance for sanctioned address', async function () {
      await riskRegistry.connect(oracle).updateRiskProfile(user1.address, 50, 2, [], true);
      const [isCompliant, , reason] = await complianceEngine.checkAddressCompliance.staticCall(user1.address);
      expect(isCompliant).to.be.false;
      expect(reason).to.include('Sanctioned');
    });

    it('should check transfer and return ALLOW for clean addresses', async function () {
      // Set a profile so user1 is not fail-closed
      await riskRegistry.connect(oracle).updateRiskProfile(user1.address, 20, 1, [], false);
      await riskRegistry.connect(oracle).updateRiskProfile(user2.address, 20, 1, [], false);
      const [decision, reason] = await complianceEngine.connect(user1).checkTransfer.staticCall(user1.address, user2.address, 100, issuer.address);
      expect(decision).to.equal(0); // ALLOW
      expect(reason).to.equal('Transfer allowed');
    });

    it('should BLOCK transfer for sanctioned address', async function () {
      await riskRegistry.connect(oracle).updateRiskProfile(user1.address, 50, 2, [], true);
      const [decision, reason] = await complianceEngine.connect(user1).checkTransfer.staticCall(user1.address, user2.address, 100, issuer.address);
      expect(decision).to.equal(1); // BLOCK
      expect(reason).to.include('Sanctioned');
    });
  });

  describe('Quarantine', function () {
    it('should quarantine a transaction', async function () {
      const tx = await complianceEngine.connect(operator).quarantineTransaction(user1.address, user2.address, 100, issuer.address, 'Test quarantine');
      await expect(tx).to.emit(complianceEngine, 'TransactionQuarantined');
      expect(await complianceEngine.getQuarantineListLength()).to.equal(1);
    });

    it('should release quarantine', async function () {
      // [AUDIT 2026-12-07 P1] 原用例把唯一一条断言包在 if 条件里：隔离列表为空时
      // 整条用例一条断言都不执行也照样算 passing。现改为无条件执行并断言释放结果。
      await complianceEngine.connect(operator).quarantineTransaction(user1.address, user2.address, 100, issuer.address, 'Test');
      expect(await complianceEngine.getQuarantineListLength()).to.equal(1);

      const quarantineId = await complianceEngine.quarantineList(0);
      expect(quarantineId).to.not.equal(ethers.ZeroHash);

      const before = await complianceEngine.getQuarantineRecord(quarantineId);
      expect(before.released).to.be.false;
      expect(before.from).to.equal(user1.address);
      expect(before.to).to.equal(user2.address);
      expect(before.operator).to.equal(operator.address);

      await complianceEngine.connect(operator).releaseQuarantine(quarantineId);

      const record = await complianceEngine.getQuarantineRecord(quarantineId);
      expect(record.released).to.be.true;
      // 释放不会新增隔离记录
      expect(await complianceEngine.getQuarantineListLength()).to.equal(1);

      // 重复释放必须失败
      await expect(
        complianceEngine.connect(operator).releaseQuarantine(quarantineId)
      ).to.be.revertedWithCustomError(complianceEngine, 'AlreadyReleased');

      // 释放不存在的隔离记录必须失败
      await expect(
        complianceEngine.connect(operator).releaseQuarantine(ethers.ZeroHash)
      ).to.be.revertedWithCustomError(complianceEngine, 'QuarantineNotFound');
    });
  });

  describe('Batch Checks', function () {
    it('should batch check addresses', async function () {
      await riskRegistry.connect(oracle).updateRiskProfile(user1.address, 20, 1, [], false);
      const [results, scores] = await complianceEngine.batchCheckAddressCompliance.staticCall([user1.address, user2.address]);
      expect(results.length).to.equal(2);
      expect(scores.length).to.equal(2);
      expect(results[0]).to.be.true;
    });
  });

  describe('Issuer Policy', function () {
    it('should set issuer policy', async function () {
      const policy = {
        maxTxAmount: 1000n * 10n ** 18n,
        dailyLimit: 5000n * 10n ** 18n,
        allowMediumRisk: false,
        allowHighRisk: false,
        blockMixer: true,
        requireDestinationKYC: false,
        cooldownPeriod: 0,
        blockedTokens: [],
      };
      await expect(complianceEngine.connect(owner).setIssuerPolicy(issuer.address, policy)).to.not.revert(ethers);
    });
  });

  describe('Pausable', function () {
    it('should allow admin to pause and unpause', async function () {
      await complianceEngine.connect(owner).pause();
      expect(await complianceEngine.paused()).to.be.true;

      await complianceEngine.connect(owner).unpause();
      expect(await complianceEngine.paused()).to.be.false;
    });
  });
});
