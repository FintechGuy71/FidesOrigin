require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

describe('CompliantStableCoin', function () {
  let stableCoin, complianceEngine, riskRegistry, owner, admin, user1, user2, oracle;

  beforeEach(async function () {
    const fixture = await deployFidesOriginFixture();
    stableCoin = fixture.stableCoin;
    complianceEngine = fixture.complianceEngine;
    riskRegistry = fixture.riskRegistry;
    owner = fixture.owner;
    admin = fixture.admin;
    user1 = fixture.user1;
    user2 = fixture.user2;
    oracle = fixture.oracle;

    // [AUDIT 2026-12-07 05-P3] 原注释声称 ComplianceEngine.sol 未实现 IAssetCompliance
    // （preTransferHook / validateTransfer 等）。该说法已过期：ComplianceEngine.preTransferHook
    // 存在于 ComplianceEngine.sol:499。合规开关现由下方 beforeEach 显式控制（先关后开），
    // 不再依赖"引擎未实现"这一旧前提。

    // Set up risk profiles for addresses used in compliance checks
    await riskRegistry.connect(owner).updateRiskProfile(user1.address, 10, 1, [], false);
    await riskRegistry.connect(owner).updateRiskProfile(user2.address, 10, 1, [], false);

    // Disable compliance before minting to bypass preTransferHook(address(0), ...) revert
    // [F-11/F-12 FIX R2] mint 现在也受本地限额约束（maxTxAmount/dailyLimit），
    // 夹具铸造量（10M 代币）超过默认限额，需同时停用本地策略。
    await stableCoin.connect(owner).toggleCompliance(false);
    await stableCoin.connect(owner).setLocalPolicyEnabled(false);

    // Mint some tokens to user1 for testing (more than maxTxAmount)
    await stableCoin.connect(owner).mint(user1.address, 10000000 * 10 ** 6);

    // Re-enable compliance for transfer tests
    await stableCoin.connect(owner).toggleCompliance(true);
    await stableCoin.connect(owner).setLocalPolicyEnabled(true);
  });

  describe('Deployment', function () {
    it('should set compliance engine correctly', async function () {
      expect(await stableCoin.complianceEngine()).to.equal(await complianceEngine.getAddress());
    });

    it('should have correct token metadata', async function () {
      expect(await stableCoin.name()).to.equal('CompliantUSD');
      expect(await stableCoin.symbol()).to.equal('cUSD');
      expect(await stableCoin.decimals()).to.equal(6);
    });

    it('should have default policy with limits', async function () {
      const policy = await stableCoin.policy();
      expect(policy.maxTxAmount).to.be.gt(0);
      expect(policy.blockMixer).to.be.true;
    });
  });

  describe('Transfers', function () {
    it('should ALLOW transfer between addresses', async function () {
      await expect(stableCoin.connect(user1).transfer(user2.address, 1000 * 10 ** 6)).to.not.revert(ethers);
      expect(await stableCoin.balanceOf(user2.address)).to.equal(1000 * 10 ** 6);
    });

    // [AUDIT 2026-12-07 05-P2] 原用例只断言 ComplianceCheckFailed 这个错误名，而本地策略层
    // （CompliantStableCoin.sol:277-290）与引擎 hook 层（:292-300）抛出的是同一个自定义错误，
    // 因此无法区分究竟哪一层拦截——任一层被绕过都会被另一层掩盖。改为两条各自隔离一层的用例。
    it('should BLOCK transfer exceeding maxTxAmount via the local policy layer', async function () {
      // 关闭引擎 hook，只留本地策略层。
      await stableCoin.connect(owner).toggleCompliance(false);
      await stableCoin.connect(owner).setLocalPolicyEnabled(true);

      const maxTx = (await stableCoin.policy()).maxTxAmount;
      await expect(
        stableCoin.connect(user1).transfer(user2.address, maxTx + 1n)
      ).to.be.revertedWithCustomError(stableCoin, 'ComplianceCheckFailed')
        .withArgs('Exceeds max transaction amount');
    });

    it('should BLOCK a transfer rejected by the compliance engine hook', async function () {
      // 关闭本地策略层，只留引擎 hook。目标地址无风险档案且引擎开启严格模式，
      // ComplianceViews.preTransferHook → _assertNotBlocked 必然 revert RiskBlocked
      // （ComplianceViews.sol:309-316），再由 _checkCompliance 包装成 ComplianceCheckFailed。
      await stableCoin.connect(owner).setLocalPolicyEnabled(false);
      await stableCoin.connect(owner).toggleCompliance(true);
      await complianceEngine.connect(owner).setBlockUnknownProfiles(true);

      const stranger = ethers.Wallet.createRandom().address;
      await expect(
        stableCoin.connect(user1).transfer(stranger, 1n)
      ).to.be.revertedWithCustomError(stableCoin, 'ComplianceCheckFailed');
    });
  });

  describe('Minting', function () {
    it('should allow minting to clean address', async function () {
      // Disable compliance to bypass preTransferHook(address(0), ...) revert
      await stableCoin.connect(owner).toggleCompliance(false);
      await expect(stableCoin.connect(owner).mint(user2.address, 1000000 * 10 ** 6))
        .to.emit(stableCoin, 'Transfer')
        .withArgs(ethers.ZeroAddress, user2.address, 1000000 * 10 ** 6);
      // Re-enable compliance
      await stableCoin.connect(owner).toggleCompliance(true);
    });

    // [H-2 FIX 回归测试] 合规开启时 mint/burn 不再必然失败
    // 原缺陷：mint 传 from=address(0)、burn 传 to=address(0) 调用
    // preTransferHook，引擎对零地址 revert → 合规开启时 mint/burn 完全不可用
    // （原测试以"先关合规"绕过）。修复后合规开启即可正常铸造/销毁。
    it('should mint WITH compliance enabled [H-2 FIX]', async function () {
      await stableCoin.connect(owner).toggleCompliance(true);
      // user2 已有低风险档案（beforeEach 设置），小额在默认限额内
      await expect(stableCoin.connect(owner).mint(user2.address, 1000 * 10 ** 6))
        .to.emit(stableCoin, 'Transfer')
        .withArgs(ethers.ZeroAddress, user2.address, 1000 * 10 ** 6);
    });

    it('should burn WITH compliance enabled [H-2 FIX]', async function () {
      await stableCoin.connect(owner).toggleCompliance(true);
      // beforeEach 每个用例重新部署合约，先铸造再销毁
      await stableCoin.connect(owner).mint(user2.address, 1000 * 10 ** 6);
      const balance = await stableCoin.balanceOf(user2.address);
      expect(balance).to.be.gt(0n);
      // 销毁他人代币需要 allowance（C-01 修复语义）
      await stableCoin.connect(user2).approve(owner.address, 500 * 10 ** 6);
      await expect(stableCoin.connect(owner).burn(user2.address, 500 * 10 ** 6))
        .to.emit(stableCoin, 'Transfer')
        .withArgs(user2.address, ethers.ZeroAddress, 500 * 10 ** 6);
    });

    it('should refuse mint to sanctioned address with compliance enabled [H-2 FIX]', async function () {
      await stableCoin.connect(owner).toggleCompliance(true);
      // 推进时间避开 RiskRegistry 的 1 小时更新频率限制
      await ethers.provider.send('evm_increaseTime', [3700]);
      await ethers.provider.send('evm_mine');
      await riskRegistry.connect(owner).updateRiskProfile(user2.address, 100, 4, [], true);
      await expect(
        stableCoin.connect(owner).mint(user2.address, 1000 * 10 ** 6)
      ).to.be.revertedWithCustomError(stableCoin, 'ComplianceCheckFailed');
    });
  });

  describe('Batch Transfer', function () {
    it('should execute batch transfer', async function () {
      // Disable compliance because oracle.address lacks a risk profile (fail-closed)
      await stableCoin.connect(owner).toggleCompliance(false);
      const recipients = [user2.address, oracle.address];
      const amounts = [1000 * 10 ** 6, 2000 * 10 ** 6];
      await expect(stableCoin.connect(user1).batchTransfer(recipients, amounts)).to.not.revert(ethers);
      expect(await stableCoin.balanceOf(user2.address)).to.equal(1000 * 10 ** 6);
      // Re-enable compliance
      await stableCoin.connect(owner).toggleCompliance(true);
    });
  });

  describe('KYC Integration', function () {
    it('should require KYC when enabled', async function () {
      await stableCoin.connect(owner).toggleCompliance(true);
      await stableCoin.connect(owner).setPolicy({
        maxTxAmount: 1000000n * 10n ** 6n,
        dailyLimit: 5000000n * 10n ** 6n,
        allowMediumRisk: false,
        allowHighRisk: false,
        blockMixer: true,
        requireDestinationKYC: true,
        cooldownPeriod: 0,
        blockedTokens: [],
      });

      // user2 not KYC verified
      await expect(
        stableCoin.connect(user1).transfer(user2.address, 1000 * 10 ** 6)
      ).to.be.revertedWithCustomError(stableCoin, 'NotKYCVerified');
    });

    it('should allow transfer after KYC verification', async function () {
      // [AUDIT 2026-12-07 05-P3] 原注释声称 "ComplianceEngine.preTransferHook does not exist"，
      // 因此合规必须保持关闭。该说法已过期：ComplianceEngine.preTransferHook 确实存在
      // （ComplianceEngine.sol:499，委派给 ComplianceViews.preTransferHook）。本文件 beforeEach
      // （:38-40）已重新开启 toggleCompliance 与 setLocalPolicyEnabled，因此本用例同时经过本地
      // 策略层与引擎 hook 两层；user1/user2 在 :26-27 已设为低风险档案，引擎应放行。
      await stableCoin.connect(owner).setPolicy({
        maxTxAmount: 1000000n * 10n ** 6n,
        dailyLimit: 5000000n * 10n ** 6n,
        allowMediumRisk: false,
        allowHighRisk: false,
        blockMixer: true,
        requireDestinationKYC: true,
        cooldownPeriod: 0,
        blockedTokens: [],
      });

      await stableCoin.connect(owner).setKYCStatus(user2.address, true);
      await expect(stableCoin.connect(user1).transfer(user2.address, 1000 * 10 ** 6)).to.not.revert(ethers);
    });
  });

  describe('Admin Functions', function () {
    it('should allow admin to toggle compliance', async function () {
      await stableCoin.connect(owner).toggleCompliance(true);
      expect(await stableCoin.complianceEnabled()).to.be.true;

      await stableCoin.connect(owner).toggleCompliance(false);
      expect(await stableCoin.complianceEnabled()).to.be.false;
    });

    it('should allow admin to set policy', async function () {
      const newPolicy = {
        maxTxAmount: 2000000n * 10n ** 6n,
        dailyLimit: 10000000n * 10n ** 6n,
        allowMediumRisk: true,
        allowHighRisk: false,
        blockMixer: true,
        requireDestinationKYC: false,
        cooldownPeriod: 0,
        blockedTokens: [],
      };
      await stableCoin.connect(owner).setPolicy(newPolicy);
      const policy = await stableCoin.policy();
      expect(policy.maxTxAmount).to.equal(newPolicy.maxTxAmount);
    });

    // [F-07 FIX R2] claimOperatorRole 已删除（原实现必然 revert，属误导性死函数）。
    // 正确流程验证：由 ComplianceEngine 的 ADMIN_ROLE 直接给代币授予 OPERATOR_ROLE。
    it('should allow engine admin to grant OPERATOR_ROLE to token (replaces claimOperatorRole)', async function () {
      const CompliantStableCoin = await ethers.getContractFactory('CompliantStableCoin');
      const newStableCoin = await CompliantStableCoin.deploy(
        'TestUSD',
        'tUSD',
        await complianceEngine.getAddress()
      );
      await newStableCoin.waitForDeployment();

      const opRole = await complianceEngine.OPERATOR_ROLE();
      expect(await complianceEngine.hasRole(opRole, await newStableCoin.getAddress())).to.be.false;

      await complianceEngine.connect(owner).grantRole(opRole, await newStableCoin.getAddress());

      expect(await complianceEngine.hasRole(opRole, await newStableCoin.getAddress())).to.be.true;
    });
  });

});
