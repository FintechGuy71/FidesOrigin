require('./hardhat-v3.cjs');
const { expect } = require('chai');
const {ethers} = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

/**
 * @title Enhanced Integration Test Suite
 * @notice End-to-end integration tests covering full compliance flow
 * @dev 扩展测试覆盖：QuarantineVault、FidesOriginTimelock、RiskOracle 集成
 */

describe('Integration Tests', function () {
  let 
    riskRegistry, policyEngine, complianceEngine, riskOracle, timelock,
    stableCoin, smartWallet, testUSD, quarantineVault,
    owner, admin, oracle, operator, user1, user2, issuer, walletOwner;

  beforeEach(async function () {
    const fixture = await deployFidesOriginFixture();
    riskRegistry = fixture.riskRegistry;
    policyEngine = fixture.policyEngine;
    complianceEngine = fixture.complianceEngine;
    riskOracle = fixture.riskOracle;
    timelock = fixture.timelock;
    stableCoin = fixture.stableCoin;
    smartWallet = fixture.smartWallet;
    testUSD = fixture.testUSD;
    quarantineVault = fixture.quarantineVault;
    owner = fixture.owner;
    admin = fixture.admin;
    oracle = fixture.oracle;
    operator = fixture.operator;
    user1 = fixture.user1;
    user2 = fixture.user2;
    issuer = fixture.issuer;
    walletOwner = fixture.walletOwner;

    // Disable compliance in stableCoin and smartWallet since ComplianceEngine
    // does not implement IAssetCompliance/IWalletCompliance interfaces.
    // [K3 Fix C-17] Compliance enabled for testing - previously disabled
    // [K3 Fix C-17] Compliance enabled for testing - previously disabled

    // Set up risk profiles for addresses used in compliance checks
    await riskRegistry.connect(owner).updateRiskProfile(user1.address, 10, 1, [], false);
    await riskRegistry.connect(owner).updateRiskProfile(user2.address, 10, 1, [], false);

    // Disable compliance before minting to bypass preTransferHook(address(0), ...) revert
    // [F-11/F-12 FIX R2] 同步停用本地策略（mint 现受限额约束；1M 代币=默认单笔上限，防御性关闭）
    await stableCoin.connect(owner).toggleCompliance(false);
    await stableCoin.connect(owner).setLocalPolicyEnabled(false);

    // Mint stablecoin to user1
    await stableCoin.connect(owner).mint(user1.address, 1000000 * 10 ** 6);

    // Re-enable compliance for transfer tests
    await stableCoin.connect(owner).toggleCompliance(true);
    await stableCoin.connect(owner).setLocalPolicyEnabled(true);

    // Fund smart wallet
    await owner.sendTransaction({
      to: await smartWallet.getAddress(),
      value: ethers.parseEther('10'),
    });
  });

  // ==================== QuarantineVault Integration ====================
  describe('QuarantineVault Integration', function () {
    beforeEach(async function () {
      // Mint testUSD to user1 and approve vault
      await testUSD.mint(user1.address, ethers.parseEther('10000'));
      await testUSD.connect(user1).approve(quarantineVault.target, ethers.parseEther('10000'));
    });

    it('should deposit and release funds through vault', async function () {
      const amount = ethers.parseEther('100');
      const reason = ethers.keccak256(ethers.toUtf8Bytes('SUSPICIOUS_ACTIVITY'));

      // [AUDIT 2026-12-07 P1] 原断言是 balanceOf(user1) >= amount，而 user1 存款前就持有
      // 10,000e18 —— 存款前、存款后、释放后都为真，释放没付钱或付错金额都检测不到。
      // 现改为记录存取前后的余额差额（净零往返）。
      const balanceBefore = await testUSD.balanceOf(user1.address);

      await quarantineVault.connect(user1).deposit(user1.address, testUSD.target, amount, reason);

      expect(await quarantineVault.getRecordCount()).to.equal(1);
      expect(await testUSD.balanceOf(quarantineVault.target)).to.equal(amount);
      // 存款确实从 user1 扣款
      expect(await testUSD.balanceOf(user1.address)).to.equal(balanceBefore - amount);

      // Release funds back to owner (user1) via releaseFunds
      const recordId = await quarantineVault.allRecordIds(0);
      await quarantineVault.connect(owner).releaseFunds(recordId);

      // 释放后必须回到存款前的余额（净额为零），而不是"不少于某个数"
      expect(await testUSD.balanceOf(user1.address)).to.equal(balanceBefore);
      expect(await testUSD.balanceOf(quarantineVault.target)).to.equal(0);
    });

    // [High Fix #37] TODO: ComplianceEngine needs IWalletCompliance implementation. Re-enable after implementing interface.
    // [H-37] Blocked: Requires ComplianceEngine IWalletCompliance implementation.
    // The freezePermanently + governanceUnlock path is unit-tested in QuarantineVault.test.js,
    // but integration test needs ComplianceEngine to trigger automatic freeze.
    // TODO: Re-enable after implementing IWalletCompliance in ComplianceEngine.sol
    it('should freeze funds permanently for high-risk addresses', async function () {
      const amount = ethers.parseEther('100');
      const reason = ethers.keccak256(ethers.toUtf8Bytes('HIGH_RISK_ADDRESS'));

      // user1 deposits funds into quarantine vault
      await quarantineVault.connect(user1).deposit(user1.address, testUSD.target, amount, reason);
      const recordId = await quarantineVault.allRecordIds(0);

      // Owner freezes the funds permanently
      await quarantineVault.connect(owner).freezePermanently(recordId);

      // Verify governanceUnlock reverts with AlreadyFrozen
      await expect(
        quarantineVault.connect(owner).governanceUnlock(recordId)
      ).to.be.revertedWithCustomError(quarantineVault, 'AlreadyFrozen');
    });

    it('should batch deposit multiple records', async function () {
      const owners = [user1.address, user2.address];
      const tokens = [testUSD.target, testUSD.target];
      const amounts = [ethers.parseEther('100'), ethers.parseEther('200')];
      const reasons = [ethers.ZeroHash, ethers.ZeroHash];

      await testUSD.mint(user2.address, ethers.parseEther('1000'));
      await testUSD.connect(user2).approve(quarantineVault.target, ethers.parseEther('1000'));
      // Also mint and approve for user1
      await testUSD.mint(user1.address, ethers.parseEther('1000'));
      await testUSD.connect(user1).approve(quarantineVault.target, ethers.parseEther('1000'));
      // Grant QUARANTINE_ROLE to user1 for batchDeposit
      await quarantineVault.connect(owner).grantRole(await quarantineVault.QUARANTINE_ROLE(), user1.address);

      await quarantineVault.connect(user1).batchDeposit(owners, tokens, amounts, reasons);

      expect(await quarantineVault.getRecordCount()).to.equal(2);
      expect(await quarantineVault.totalQuarantinedAmountForToken(testUSD.target)).to.equal(ethers.parseEther('300'));
    });

    it('should pause vault during emergency', async function () {
      await quarantineVault.emergencyPause();

      await expect(
        quarantineVault.connect(user1).deposit(user1.address, testUSD.target, ethers.parseEther('100'), ethers.ZeroHash)
      ).to.be.revertedWithCustomError(quarantineVault, 'EmergencyPausedError');

      // Advance time past emergency cooldown
      await ethers.provider.send('evm_increaseTime', [3601]);
      await ethers.provider.send('evm_mine');

      await quarantineVault.emergencyUnpause();

      await expect(
        quarantineVault.connect(user1).deposit(user1.address, testUSD.target, ethers.parseEther('100'), ethers.ZeroHash)
      ).to.not.revert(ethers);
    });
  });

  // ==================== FidesOriginTimelock Integration ====================
  describe('FidesOriginTimelock Integration', function () {
    it('should have correct delay constants', async function () {
      expect(await timelock.MIN_DELAY()).to.equal(2 * 24 * 60 * 60); // 2 days
      expect(await timelock.EMERGENCY_DELAY()).to.equal(4 * 60 * 60); // 4 hours
    });

    it('should start with emergency mode disabled', async function () {
      expect(await timelock.emergencyMode()).to.be.false;
    });

    // [High Fix #37] TODO: ComplianceEngine needs IWalletCompliance implementation. Re-enable after event signature alignment.
    // [H-37] Blocked: Event signature mismatch between Timelock contract and test expectations.
    // proposeEnableEmergencyMode event needs alignment with FidesOriginTimelock.sol.
    // Unit tests for emergency mode exist in FidesOriginTimelock.test.js.
    // TODO: Re-enable after aligning event names in integration setup.
    it('should enable and disable emergency mode', async function () {
      // 1. Add emergency operator
      await timelock.addEmergencyOperator(owner.address);

      // 2. Propose enable emergency mode
      await timelock.proposeEnableEmergencyMode();

      // 3. Wait EMERGENCY_DELAY (4 hours)
      await ethers.provider.send('evm_increaseTime', [4 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');

      // 4. Execute — emergency mode should be enabled
      await timelock.executeEmergencyModeChange();
      expect(await timelock.emergencyMode()).to.be.true;

      // 5. Propose disable emergency mode
      await timelock.proposeDisableEmergencyMode();

      // 6. Wait EMERGENCY_DELAY (4 hours)
      await ethers.provider.send('evm_increaseTime', [4 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');

      // 7. Execute — emergency mode should be disabled
      await timelock.executeEmergencyModeChange();
      expect(await timelock.emergencyMode()).to.be.false;
    });

    it('should return correct effective delay', async function () {
      expect(await timelock.getEffectiveDelay()).to.equal(2 * 24 * 60 * 60);

      await timelock.addEmergencyOperator(owner.address);
      await timelock.proposeEnableEmergencyMode();

      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');

      await timelock.executeEmergencyModeChange();

      expect(await timelock.getEffectiveDelay()).to.equal(4 * 60 * 60);
    });

    it('should manage emergency operators', async function () {
      await expect(timelock.addEmergencyOperator(user1.address))
        .to.emit(timelock, 'EmergencyOperatorAdded')
        .withArgs(user1.address);

      expect(await timelock.isEmergencyOperator(user1.address)).to.be.true;

      await expect(timelock.removeEmergencyOperator(user1.address))
        .to.emit(timelock, 'EmergencyOperatorRemoved')
        .withArgs(user1.address);

      expect(await timelock.isEmergencyOperator(user1.address)).to.be.false;
    });
  });

});
