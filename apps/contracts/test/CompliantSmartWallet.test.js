require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

/**
 * @title CompliantSmartWallet Test Suite
 * @notice Tests for CompliantSmartWallet.sol - smart wallet compliance integration
 */

describe('CompliantSmartWallet', function () {
  let wallet, complianceEngine, riskRegistry, owner, admin, oracle, walletOwner, user1, user2;

  beforeEach(async function () {
    const fixture = await deployFidesOriginFixture();
    wallet = fixture.smartWallet;
    complianceEngine = fixture.complianceEngine;
    riskRegistry = fixture.riskRegistry;
    owner = fixture.owner;
    admin = fixture.admin;
    oracle = fixture.oracle;
    walletOwner = fixture.walletOwner;
    user1 = fixture.user1;
    user2 = fixture.user2;

    // [K3 Fix C-17] Compliance enabled for testing - previously disabled

    // Set up risk profiles for addresses used in compliance checks
    await riskRegistry.connect(owner).updateRiskProfile(user1.address, 10, 1, [], false);
    await riskRegistry.connect(owner).updateRiskProfile(user2.address, 10, 1, [], false);
    await riskRegistry.connect(owner).updateRiskProfile(walletOwner.address, 10, 1, [], false);

    // Fund wallet with ETH
    await owner.sendTransaction({
      to: await wallet.getAddress(),
      value: ethers.parseEther('10'),
    });
  });

  describe('Deployment', function () {
    it('should set owner correctly', async function () {
      expect(await wallet.owner()).to.equal(walletOwner.address);
    });

    it('should set compliance engine correctly', async function () {
      expect(await wallet.complianceEngine()).to.equal(await complianceEngine.getAddress());
    });

    it('should have default policy with limits', async function () {
      const policy = await wallet.policy();
      expect(policy.maxTxValue).to.be.gt(0);
      expect(policy.dailyEthLimit).to.be.gt(0);
    });
  });

  describe('ETH Transfer', function () {
    it('should transfer ETH to clean address', async function () {
      const initialBalance = await ethers.provider.getBalance(user1.address);
      await wallet.connect(walletOwner).transferETH(user1.address, ethers.parseEther('1'));
      const finalBalance = await ethers.provider.getBalance(user1.address);
      expect(finalBalance - initialBalance).to.equal(ethers.parseEther('1'));
    });

    it('should revert for zero address', async function () {
      await expect(
        wallet.connect(walletOwner).transferETH(ethers.ZeroAddress, ethers.parseEther('1'))
      ).to.be.revertedWithCustomError(wallet, 'InvalidAddress');
    });
  });

  describe('Contract Call', function () {
    it('should call contract successfully', async function () {
      // Use a simple contract (the TestUSD contract) as target
      const TestUSD = await ethers.getContractFactory('TestUSD');
      const testToken = await TestUSD.deploy();
      await testToken.waitForDeployment();

      const data = testToken.interface.encodeFunctionData('name');
      const result = await wallet.connect(walletOwner).callContract.staticCall(
        await testToken.getAddress(),
        0,
        data
      );
      // [AUDIT 2026-12-07 05-P3] 原断言 `expect(result).to.not.be.empty` 只检查返回非空，
      // 从不比较实际值——目标地址错误或返回解码错误都能通过。callContract 返回
      // `bytes memory`（CompliantSmartWalletBase.sol:400），因此必须先按 ABI 解码再比较。
      const [decodedName] = ethers.AbiCoder.defaultAbiCoder().decode(['string'], result);
      expect(decodedName).to.equal(await testToken.name());
    });

    it('should revert for zero address target', async function () {
      await expect(
        wallet.connect(walletOwner).callContract(ethers.ZeroAddress, 0, '0x')
      ).to.be.revertedWithCustomError(wallet, 'InvalidAddress');
    });
  });

  describe('Token Transfer', function () {
    it('should transfer ERC20 tokens', async function () {
      // Deploy a simple ERC20
      const TestUSD = await ethers.getContractFactory('TestUSD');
      const testToken = await TestUSD.deploy();
      await testToken.waitForDeployment();

      // Mint to wallet
      await testToken.mint(await wallet.getAddress(), ethers.parseEther('1000'));

      await wallet.connect(walletOwner).transferToken(
        await testToken.getAddress(),
        user1.address,
        ethers.parseEther('100')
      );

      expect(await testToken.balanceOf(user1.address)).to.equal(ethers.parseEther('100'));
    });

    it('should revert for zero token address', async function () {
      await expect(
        wallet.connect(walletOwner).transferToken(ethers.ZeroAddress, user1.address, 100)
      ).to.be.revertedWithCustomError(wallet, 'InvalidAddress');
    });
  });

  describe('Batch Operations', function () {
    it('should execute multiple operations', async function () {
      const ops = [
        {
          opType: 0, // TRANSFER
          target: user1.address,
          value: ethers.parseEther('0.5'),
          data: '0x',
          token: ethers.ZeroAddress,
          tokenAmount: 0,
          chainId: 1,
        },
        {
          opType: 0, // TRANSFER
          target: user2.address,
          value: ethers.parseEther('0.5'),
          data: '0x',
          token: ethers.ZeroAddress,
          tokenAmount: 0,
          chainId: 1,
        },
      ];

      // [AUDIT 2026-12-07 05-P2] 原用例只用 staticCall 模拟批量执行——staticCall 不产生任何
      // 状态变更，因此批量路径的真实效果（ETH 转账、逐条合规门禁、部分失败语义）从未被观测。
      // 一个静默丢弃操作、颠倒顺序或对第 2 条跳过合规检查的批量实现照样能通过。
      // 现保留 staticCall 以校验返回值形状，再真正发送交易并断言余额变化。
      const results = await wallet.connect(walletOwner).executeBatch.staticCall(ops);
      expect(results.length).to.equal(2);

      const before1 = await ethers.provider.getBalance(user1.address);
      const before2 = await ethers.provider.getBalance(user2.address);

      await wallet.connect(walletOwner).executeBatch(ops);

      expect((await ethers.provider.getBalance(user1.address)) - before1).to.equal(ethers.parseEther('0.5'));
      expect((await ethers.provider.getBalance(user2.address)) - before2).to.equal(ethers.parseEther('0.5'));
    });
  });

  describe('Emergency Pause', function () {
    it('should allow owner to emergency pause', async function () {
      await expect(wallet.connect(walletOwner).emergencyPause())
        .to.emit(wallet, 'EmergencyPaused')
        .withArgs(walletOwner.address);
      expect(await wallet.emergencyPaused()).to.be.true;
    });

    it('should BLOCK operations when paused', async function () {
      await wallet.connect(walletOwner).emergencyPause();
      await expect(
        wallet.connect(walletOwner).transferETH(user1.address, ethers.parseEther('1'))
      ).to.be.revertedWith('Emergency mode active');
    });

    it('should allow owner to unpause', async function () {
      await wallet.connect(walletOwner).emergencyPause();
      await expect(wallet.connect(walletOwner).emergencyUnpause())
        .to.emit(wallet, 'EmergencyUnpaused')
        .withArgs(walletOwner.address);
      expect(await wallet.emergencyPaused()).to.be.false;
    });
  });

  describe('Owner Change', function () {
    it('should allow owner to propose ownership transfer', async function () {
      await expect(wallet.connect(walletOwner).transferOwnership(user1.address))
        .to.emit(wallet, 'OwnerChangeProposed');
    });

    it('should reject non-owner from transferring ownership', async function () {
      await expect(
        wallet.connect(user1).transferOwnership(user2.address)
      ).to.be.revertedWith('Not owner');
    });
  });

  describe('Compliance Toggle', function () {
    it('should default to compliance enabled', async function () {
      // [K3 Fix C-17] Compliance enabled for testing - default is true
      expect(await wallet.complianceEnabled()).to.be.true;
    });

    it('should reject an immediate compliance disable', async function () {
      // [AUDIT 2026-12-07 03-P2-5] 关闭合规走 fail-open 方向，必须经 ENGINE_CHANGE_TIMELOCK，
      // 与「替换合规引擎」同等；此前是单笔无延迟 setter 且无事件留痕。
      await expect(
        wallet.connect(walletOwner).setComplianceEnabled(false)
      ).to.be.revertedWithCustomError(wallet, 'ComplianceDisableRequiresTimelock');
      expect(await wallet.complianceEnabled()).to.be.true;
    });

    it('should require the timelock before disabling compliance', async function () {
      await expect(wallet.connect(walletOwner).proposeComplianceDisable())
        .to.emit(wallet, 'ComplianceDisableProposed');
      expect(await wallet.pendingComplianceDisableTime()).to.be.greaterThan(0);

      await expect(
        wallet.connect(walletOwner).executeComplianceDisable()
      ).to.be.revertedWithCustomError(wallet, 'TimelockNotExpired');
      expect(await wallet.complianceEnabled()).to.be.true;

      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');

      await expect(wallet.connect(walletOwner).executeComplianceDisable())
        .to.emit(wallet, 'ComplianceToggled')
        .withArgs(false, walletOwner.address);
      expect(await wallet.complianceEnabled()).to.be.false;
      expect(await wallet.pendingComplianceDisableTime()).to.equal(0);

      // 开启是 fail-closed 方向，保持即时生效
      await wallet.connect(walletOwner).setComplianceEnabled(true);
      expect(await wallet.complianceEnabled()).to.be.true;
    });

    it('should reject a second disable proposal while one is pending', async function () {
      await wallet.connect(walletOwner).proposeComplianceDisable();
      await expect(
        wallet.connect(walletOwner).proposeComplianceDisable()
      ).to.be.revertedWithCustomError(wallet, 'ComplianceDisableAlreadyProposed');
    });

    it('should let the owner cancel a pending disable', async function () {
      await wallet.connect(walletOwner).proposeComplianceDisable();
      expect(await wallet.pendingComplianceDisableTime()).to.be.greaterThan(0);
      await expect(wallet.connect(walletOwner).cancelComplianceDisable())
        .to.emit(wallet, 'ComplianceDisableCancelled')
        .withArgs(walletOwner.address);
      expect(await wallet.pendingComplianceDisableTime()).to.equal(0);
      expect(await wallet.complianceEnabled()).to.be.true;
    });

    it('should reject a non-owner disable proposal', async function () {
      await expect(
        wallet.connect(user1).proposeComplianceDisable()
      ).to.be.revertedWith('Not owner');
    });
  });

  describe('Whitelist', function () {
    it('should add and remove from whitelist', async function () {
      await expect(wallet.connect(walletOwner).whitelistTarget(user1.address))
        .to.emit(wallet, 'TargetWhitelisted')
        .withArgs(user1.address);
      expect(await wallet.whitelistedTargets(user1.address)).to.be.true;

      await expect(wallet.connect(walletOwner).removeFromWhitelist(user1.address))
        .to.emit(wallet, 'TargetRemovedFromWhitelist')
        .withArgs(user1.address);
      expect(await wallet.whitelistedTargets(user1.address)).to.be.false;
    });
  });

  describe('View Functions', function () {
    it('should return daily ETH spent', async function () {
      await wallet.connect(walletOwner).transferETH(user1.address, ethers.parseEther('1'));
      const ethSpent = await wallet.getDailyEthSpent();
      expect(ethSpent).to.equal(ethers.parseEther('1'));
    });
  });
});
