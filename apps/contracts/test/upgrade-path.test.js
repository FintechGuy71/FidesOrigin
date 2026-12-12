require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers, upgrades } = require('hardhat');
const { getComplianceEngineAt } = require('./shared/linkedFactories');
const { readImplementationAddress } = require('../scripts/lib/proxy.cjs');
const { expectStorageLayoutMismatch } = require('./shared/storageLayoutGate');

describe('Upgrade Path Tests', function () {
  let owner, addr1, addr2, oracle;

  beforeEach(async function () {
    [owner, addr1, addr2, oracle] = await ethers.getSigners();
  });

  describe('RiskRegistry Upgrade Path', function () {
    it('should deploy RiskRegistry V1 and initialize correctly', async function () {
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      expect(await riskRegistry.VERSION()).to.equal('2.1.0');
      expect(await riskRegistry.hasRole(await riskRegistry.ADMIN_ROLE(), owner.address)).to.be.true;
    });

    it('should block V1 → V2 upgrade (incompatible storage layout)', async function () {
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      // Add some data
      await riskRegistry.connect(owner).updateRiskProfile(addr1.address, 75, 2, [], false);
      const profileBefore = await riskRegistry.getProfile(addr1.address);
      expect(profileBefore.riskScore).to.equal(75);

      const proxyAddress = await riskRegistry.getAddress();
      const implementationBefore = await readImplementationAddress(ethers.provider, proxyAddress);

      // RiskRegistryV2 使用位打包的 _packedProfiles，与 V1 的 riskProfiles 存储布局不兼容
      // 实现合约必须由 OZ 插件部署，才能进入 manifest 并被插件拿到存储布局做比较
      const RiskRegistryV2 = await ethers.getContractFactory('RiskRegistryV2');
      const riskRegistryV2ImplAddress = await upgrades.deployImplementation(RiskRegistryV2, {
        unsafeAllow: ['constructor'],
      });
      const riskRegistryV2Impl = await ethers.getContractAt('RiskRegistryV2', riskRegistryV2ImplAddress);
      expect(await riskRegistryV2Impl.VERSION()).to.equal('2.0.0');

      // [AUDIT 2026-12-07 P1] 原用例从未尝试升级，只部署了独立的 V2 实现合约并断言
      // 其 VERSION —— 标题声称的"升级被阻断"从未被验证。现改用 OZ 插件的升级前置校验
      // API（upgradeProxy 发交易前执行的就是这一步存储布局比较）验证该升级会被拒绝。
      let upgradeError = null;
      try {
        await upgrades.validateUpgrade(RiskRegistry, RiskRegistryV2, {
          unsafeAllow: ['constructor'],
        });
      } catch (e) {
        upgradeError = e;
      }
      expect(upgradeError, 'V1 → V2 升级必须被存储布局校验拒绝').to.not.be.null;
      expect(upgradeError.message).to.match(/storage layout is incompatible/i);

      // [AUDIT 2026-12-08 P1 FIX] 上面的 validateUpgrade 只是 **off-chain 的部署期** 校验；
      // 真正的风险是 ADMIN_ROLE 持有者可以完全绕过它，直接发起链上升级
      // （proxy.upgradeToAndCall(v2Impl,'0x')）。因此补上链上断言：
      // 正常提案 + 时间锁到期后，链上门禁必须以 StorageLayoutMismatch(1, 0) 拒绝该升级
      // （expected = 代理存储里的 storageLayoutVersion = 1；actual = 目标未声明布局标记 = 0）。
      await riskRegistry.connect(owner).proposeUpgrade(riskRegistryV2ImplAddress);
      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');
      await expectStorageLayoutMismatch(
        riskRegistry.connect(owner).upgradeToAndCall(riskRegistryV2ImplAddress, '0x'),
        1n,
        0n
      );

      // 阻断后：代理仍指向原实现，风险档案未被破坏
      expect(await readImplementationAddress(ethers.provider, proxyAddress)).to.equal(implementationBefore);
      expect((await riskRegistry.getProfile(addr1.address)).riskScore).to.equal(75);
    });

    it('should V2 → V3 upgrade preserve data integrity', async function () {
      // Deploy V2 fresh (simulating a fresh V2 deployment)
      const RiskRegistryV2 = await ethers.getContractFactory('RiskRegistryV2');
      const riskRegistryV2 = await upgrades.deployProxy(RiskRegistryV2, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistryV2.waitForDeployment();

      // Initialize V2 specific state
      await riskRegistryV2.connect(owner).initializeV2();

      // Add data
      await riskRegistryV2.connect(owner).updateRiskProfile(addr1.address, 80, 3, [], false);
      await riskRegistryV2.connect(owner).updateRiskProfile(addr2.address, 30, 1, [], false);

      const scoreBefore = await riskRegistryV2.getRiskScore(addr1.address);
      const tierBefore = await riskRegistryV2.getRiskTier(addr1.address);
      const totalProfilesBefore = await riskRegistryV2.totalProfiles();

      // Upgrade to V2.2/V2.3 (using reinitializer)
      await riskRegistryV2.connect(owner).initializeV2_2();

      // Verify data integrity
      const scoreAfter = await riskRegistryV2.getRiskScore(addr1.address);
      const tierAfter = await riskRegistryV2.getRiskTier(addr1.address);
      const totalProfilesAfter = await riskRegistryV2.totalProfiles();

      expect(scoreAfter).to.equal(scoreBefore);
      expect(tierAfter).to.equal(tierBefore);
      expect(totalProfilesAfter).to.equal(totalProfilesBefore);
    });

    it('should backfill counters after V2 upgrade', async function () {
      const RiskRegistryV2 = await ethers.getContractFactory('RiskRegistryV2');
      const riskRegistryV2 = await upgrades.deployProxy(RiskRegistryV2, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistryV2.waitForDeployment();
      await riskRegistryV2.connect(owner).initializeV2();

      // Backfill counters
      await riskRegistryV2.connect(owner).backfillCounters(100, 20, 5);

      expect(await riskRegistryV2.totalProfiles()).to.equal(100);
      expect(await riskRegistryV2.totalHighRisk()).to.equal(20);
      expect(await riskRegistryV2.totalSanctioned()).to.equal(5);

      // Should not allow double backfill
      await expect(riskRegistryV2.connect(owner).backfillCounters(200, 40, 10)).to.be.revertedWith('Already backfilled');
    });
  });

  describe('PolicyEngine Upgrade', function () {
    it('should preserve policy version history after upgrade', async function () {
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      const PolicyEngine = await ethers.getContractFactory('PolicyEngine');
      const policyEngine = await upgrades.deployProxy(PolicyEngine, [owner.address, await riskRegistry.getAddress()], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await policyEngine.waitForDeployment();

      // Create initial version
      expect(await policyEngine.currentVersion()).to.equal(1);

      // Create rules and new version
      const ruleId = ethers.keccak256(ethers.toUtf8Bytes('test-rule'));
      await policyEngine.connect(owner).createRule(
        ruleId,
        'Test Rule',
        'Test description',
        50,
        100,
        false,
        false,
        1, // BLOCK
        100
      );

      await policyEngine.connect(owner).createPolicyVersion(ethers.keccak256(ethers.toUtf8Bytes('v2')), 'Added test rule');
      expect(await policyEngine.currentVersion()).to.equal(2);

      // Upgrade the implementation
      // [FIX] Deploy new impl, propose upgrade, wait for timelock, then execute
      const PolicyEngineV2 = await ethers.getContractFactory('PolicyEngine');
      const newImpl = await PolicyEngineV2.deploy();
      await newImpl.waitForDeployment();

      await policyEngine.connect(owner).proposeUpgrade(await newImpl.getAddress());
      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');

      await policyEngine.connect(owner).upgradeToAndCall(await newImpl.getAddress(), '0x');
      const upgraded = await ethers.getContractAt('PolicyEngine', await policyEngine.getAddress());

      // Verify version history preserved
      expect(await upgraded.currentVersion()).to.equal(2);
      const version = await upgraded.versionHistory(1);
      expect(version.version).to.equal(2);
    });

    it('should maintain rule existence after upgrade', async function () {
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      const PolicyEngine = await ethers.getContractFactory('PolicyEngine');
      const policyEngine = await upgrades.deployProxy(PolicyEngine, [owner.address, await riskRegistry.getAddress()], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await policyEngine.waitForDeployment();

      const ruleId = ethers.keccak256(ethers.toUtf8Bytes('persistent-rule'));
      await policyEngine.connect(owner).createRule(
        ruleId,
        'Persistent Rule',
        'Should survive upgrade',
        60,
        90,
        true,
        false,
        2, // QUARANTINE
        50
      );

      expect(await policyEngine.ruleExists(ruleId)).to.be.true;

      // Upgrade
      // [FIX] Deploy new impl, propose upgrade, wait for timelock, then execute
      const PolicyEngineV2 = await ethers.getContractFactory('PolicyEngine');
      const newImpl = await PolicyEngineV2.deploy();
      await newImpl.waitForDeployment();

      await policyEngine.connect(owner).proposeUpgrade(await newImpl.getAddress());
      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');

      await policyEngine.connect(owner).upgradeToAndCall(await newImpl.getAddress(), '0x');
      const upgraded = await ethers.getContractAt('PolicyEngine', await policyEngine.getAddress());

      expect(await upgraded.ruleExists(ruleId)).to.be.true;
      const rule = await upgraded.getRule(ruleId);
      expect(rule.name).to.equal('Persistent Rule');
      expect(rule.action).to.equal(2);
    });

    it('should preserve wallet policy across upgrade', async function () {
      // [AUDIT 2026-12-07 P1] 原"升级保留状态"用例只写了
      // expect(await upgraded.getWalletPolicy(...)).to.not.be.null —— struct 永不为 null，
      // 因此"策略在升级后被保留"从未被真正验证。现补一个带真实字段的用例。
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      const PolicyEngine = await ethers.getContractFactory('PolicyEngine');
      const policyEngine = await upgrades.deployProxy(PolicyEngine, [owner.address, await riskRegistry.getAddress()], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await policyEngine.waitForDeployment();

      // 设置一个非默认的钱包策略
      const policy = {
        maxTxValue: ethers.parseEther('5'),
        maxTokenTxAmount: ethers.parseEther('100'),
        dailyEthLimit: ethers.parseEther('20'),
        dailyTokenLimit: ethers.parseEther('400'),
        blockContractCalls: true,
        blockUnknownToken: false,
        requireWhitelist: true,
        allowedDex: [addr1.address],
        blockedContracts: [addr2.address],
        // PolicyEngine.WalletPolicy.whitelistedContracts 的类型是 address[]（PolicyEngine.sol:125）
        whitelistedContracts: [oracle.address],
      };
      await policyEngine.connect(owner).setWalletPolicy(addr1.address, policy);

      const before = await policyEngine.walletPolicies(addr1.address);
      expect(before.maxTxValue).to.equal(policy.maxTxValue);
      expect(before.maxTokenTxAmount).to.equal(policy.maxTokenTxAmount);
      expect(before.dailyEthLimit).to.equal(policy.dailyEthLimit);
      expect(before.dailyTokenLimit).to.equal(policy.dailyTokenLimit);
      expect(before.blockContractCalls).to.be.true;
      expect(before.blockUnknownToken).to.be.false;
      expect(before.requireWhitelist).to.be.true;

      // 升级实现
      const PolicyEngineV2 = await ethers.getContractFactory('PolicyEngine');
      const newImpl = await PolicyEngineV2.deploy();
      await newImpl.waitForDeployment();

      await policyEngine.connect(owner).proposeUpgrade(await newImpl.getAddress());
      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');
      await policyEngine.connect(owner).upgradeToAndCall(await newImpl.getAddress(), '0x');
      const upgraded = await ethers.getContractAt('PolicyEngine', await policyEngine.getAddress());

      // 升级后策略必须原样保留
      const after = await upgraded.walletPolicies(addr1.address);
      expect(after.maxTxValue).to.equal(policy.maxTxValue);
      expect(after.maxTokenTxAmount).to.equal(policy.maxTokenTxAmount);
      expect(after.dailyEthLimit).to.equal(policy.dailyEthLimit);
      expect(after.dailyTokenLimit).to.equal(policy.dailyTokenLimit);
      expect(after.blockContractCalls).to.be.true;
      expect(after.blockUnknownToken).to.be.false;
      expect(after.requireWhitelist).to.be.true;
      // 策略启用标记也必须保留
      expect(await upgraded.walletPolicyEnabled(addr1.address)).to.be.true;
    });
  });

  describe('ComplianceEngine Upgrade', function () {
    it('should preserve check history after upgrade', async function () {
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      const PolicyEngine = await ethers.getContractFactory('PolicyEngine');
      const policyEngine = await upgrades.deployProxy(PolicyEngine, [owner.address, await riskRegistry.getAddress()], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await policyEngine.waitForDeployment();

      const ComplianceViews = await ethers.getContractFactory('ComplianceViews');
      const complianceViews = await ComplianceViews.deploy();
      const ComplianceEngine = await ethers.getContractFactory('ComplianceEngine', {
        libraries: { ComplianceViews: await complianceViews.getAddress() },
      });
      const complianceEngine = await upgrades.deployProxy(ComplianceEngine, [
        await riskRegistry.getAddress(),
        await policyEngine.getAddress(),
      ], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await complianceEngine.waitForDeployment();

      // Set up risk profile and do checks
      await riskRegistry.connect(owner).updateRiskProfile(addr1.address, 50, 1, [], false);
      await complianceEngine.checkAddressCompliance(addr1.address);

      const historyLengthBefore = await complianceEngine.getCheckHistoryLength();
      const totalChecksBefore = await complianceEngine.totalChecks();
      // Linked libraries do not add proxy storage or mutable helper configuration.

      // Upgrade
      // [FIX] Deploy new impl, propose upgrade, wait for timelock, then execute
      const ComplianceEngineV2 = await ethers.getContractFactory('ComplianceEngine', {
        libraries: { ComplianceViews: await complianceViews.getAddress() },
      });
      const newImpl = await ComplianceEngineV2.deploy();
      await newImpl.waitForDeployment();

      const tx = await complianceEngine.connect(owner).proposeUpgrade(await newImpl.getAddress());
      const receipt = await tx.wait();
      const event = receipt.logs.find((l) => l.fragment && l.fragment.name === 'UpgradeProposed');
      const proposalId = event.args[0];
      const executeAfter = event.args[2];

      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');

      await complianceEngine.connect(owner).upgradeToAndCall(await newImpl.getAddress(), '0x');
      const upgraded = await getComplianceEngineAt(await complianceEngine.getAddress(), owner);

      const historyLengthAfter = await upgraded.getCheckHistoryLength();
      const totalChecksAfter = await upgraded.totalChecks();

      expect(historyLengthAfter).to.equal(historyLengthBefore);
      expect(totalChecksAfter).to.equal(totalChecksBefore);
      // [AUDIT 2026-12-07 P1] getWalletPolicy 返回的是 struct，to.not.be.null 对任何非空对象
      // 都成立，即使每个字段都被清零也照样通过。现改为逐字段断言。
      const walletPolicy = await upgraded.getWalletPolicy(ethers.ZeroAddress);
      expect(walletPolicy.maxTxValue).to.equal(0n);
      expect(walletPolicy.maxTokenTxAmount).to.equal(0n);
      expect(walletPolicy.dailyEthLimit).to.equal(0n);
      expect(walletPolicy.dailyTokenLimit).to.equal(0n);
      expect(walletPolicy.blockContractCalls).to.be.false;
      expect(walletPolicy.blockUnknownTokens).to.be.false;
      expect(walletPolicy.requireWhitelist).to.be.false;
      expect(walletPolicy.allowedDex.length).to.equal(0);
      expect(walletPolicy.blockedContracts.length).to.equal(0);
      expect(walletPolicy.whitelistedContracts.length).to.equal(0);
    });

    it('should preserve quarantine records after upgrade', async function () {
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      const PolicyEngine = await ethers.getContractFactory('PolicyEngine');
      const policyEngine = await upgrades.deployProxy(PolicyEngine, [owner.address, await riskRegistry.getAddress()], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await policyEngine.waitForDeployment();

      const ComplianceViews = await ethers.getContractFactory('ComplianceViews');
      const complianceViews = await ComplianceViews.deploy();
      const ComplianceEngine = await ethers.getContractFactory('ComplianceEngine', {
        libraries: { ComplianceViews: await complianceViews.getAddress() },
      });
      const complianceEngine = await upgrades.deployProxy(ComplianceEngine, [
        await riskRegistry.getAddress(),
        await policyEngine.getAddress(),
      ], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await complianceEngine.waitForDeployment();

      // Grant operator role
      const OPERATOR_ROLE = await complianceEngine.OPERATOR_ROLE();
      await complianceEngine.connect(owner).grantRole(OPERATOR_ROLE, owner.address);

      // Create quarantine
      const tx = await complianceEngine.quarantineTransaction(addr1.address, addr2.address, 1000, ethers.ZeroAddress, 'Test');
      const receipt = await tx.wait();
      const quarantineListLengthBefore = await complianceEngine.getQuarantineListLength();

      // Upgrade
      // [FIX] Deploy new impl, propose upgrade, wait for timelock, then execute
      const ComplianceEngineV2 = await ethers.getContractFactory('ComplianceEngine', {
        libraries: { ComplianceViews: await complianceViews.getAddress() },
      });
      const newImpl = await ComplianceEngineV2.deploy();
      await newImpl.waitForDeployment();

      await complianceEngine.connect(owner).proposeUpgrade(await newImpl.getAddress());

      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');

      await complianceEngine.connect(owner).upgradeToAndCall(await newImpl.getAddress(), '0x');
      const upgraded = await getComplianceEngineAt(await complianceEngine.getAddress(), owner);

      const quarantineListLengthAfter = await upgraded.getQuarantineListLength();
      expect(quarantineListLengthAfter).to.equal(quarantineListLengthBefore);
    });
  });

  describe('Upgrade Rollback', function () {
    it('should cancel upgrade proposal by overwriting', async function () {
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      // 升级前的实现地址（用于验证失败的升级没有改变实现）
      const implementationBefore = await readImplementationAddress(
        ethers.provider,
        await riskRegistry.getAddress()
      );

      // Propose upgrade — the implementation must be an address WITH code.
      // RiskRegistry rejects codeless implementations (AUDIT 2026-12-08 P1: a UUPS
      // proxy could otherwise be upgraded to an EOA and be permanently bricked).
      const newImpl = await upgrades.deployImplementation(RiskRegistry, {
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      const tx = await riskRegistry.connect(owner).proposeUpgrade(newImpl);
      const receipt = await tx.wait();
      const event = receipt.logs.find((l) => l.fragment && l.fragment.name === 'UpgradeProposed');
      const proposalId = event.args[0];

      // Verify proposal exists
      const executeAfter = await riskRegistry.upgradeProposals(proposalId);
      expect(executeAfter).to.be.gt(0);
      expect(await riskRegistry.implementationToProposal(newImpl)).to.equal(proposalId);

      // After cooldown, can propose again (overwriting old proposal)
      await ethers.provider.send('evm_increaseTime', [86401]); // 1 day + 1 second
      await ethers.provider.send('evm_mine');

      const tx2 = await riskRegistry.connect(owner).proposeUpgrade(newImpl);
      const receipt2 = await tx2.wait();
      const event2 = receipt2.logs.find((l) => l.fragment && l.fragment.name === 'UpgradeProposed');
      const newProposalId = event2.args[0];
      expect(newProposalId).to.not.equal(proposalId); // New proposalId due to different timestamp

      // [AUDIT 2026-12-07 P1] 原断言只有"新 proposalId 不等于旧 proposalId"，而 proposalId
      // 内嵌 timestamp/block.number，该断言按构造恒成立，完全没有验证标题声称的"旧提案被作废"。
      // 现断言旧提案确实被删除、新提案已登记、映射已指向新提案。
      expect(await riskRegistry.upgradeProposals(proposalId)).to.equal(0);
      expect(await riskRegistry.upgradeProposals(newProposalId)).to.be.gt(0);
      expect(await riskRegistry.implementationToProposal(newImpl)).to.equal(newProposalId);

      // 旧提案被作废后，立即执行升级必须失败（新提案的时间锁尚未到期）
      await expect(
        riskRegistry.connect(owner).upgradeToAndCall(newImpl, '0x')
      ).to.be.revertedWith('Timelock not expired');

      // 失败的升级不会消费提案：_authorizeUpgrade 成功时才会 delete upgradeProposals
      expect(await riskRegistry.upgradeProposals(newProposalId)).to.be.gt(0);
      // 代理的实现地址没有被改变
      expect(
        await readImplementationAddress(ethers.provider, await riskRegistry.getAddress())
      ).to.equal(implementationBefore);
    });

    it('should enforce upgrade timelock', async function () {
      const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
      const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
        initializer: 'initialize',
        unsafeAllow: ['constructor'],
        unsafeAllowLinkedLibraries: true,
      });
      await riskRegistry.waitForDeployment();

      // Propose upgrade
      const RiskRegistryV2 = await ethers.getContractFactory('RiskRegistry');
      const newImpl = await RiskRegistryV2.deploy();
      await newImpl.waitForDeployment();

      const tx = await riskRegistry.connect(owner).proposeUpgrade(await newImpl.getAddress());
      const receipt = await tx.wait();
      const event = receipt.logs.find((l) => l.fragment && l.fragment.name === 'UpgradeProposed');
      const proposalId = event.args[0];

      // [AUDIT 2026-12-08 P0] 旧实现只断言 executeAfter > 0（提案被存过），
      // 并在注释里声称 "We can't easily test the revert here" —— 这是错的：
      // 代理上的 upgradeToAndCall 会把 _authorizeUpgrade 的 revert 原样抛出。
      // 只检查时间戳意味着 _authorizeUpgrade 被削弱成任何样子这个测试都会绿。
      const executeAfter = await riskRegistry.upgradeProposals(proposalId);
      expect(executeAfter).to.be.gt(0);

      await expect(
        riskRegistry.connect(owner).upgradeToAndCall(await newImpl.getAddress(), '0x')
      ).to.be.revertedWith('Timelock not expired');

      // 时间锁到期后同一笔升级必须成功，证明上面的 revert 来自时间锁本身。
      await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
      await ethers.provider.send('evm_mine');
      await riskRegistry.connect(owner).upgradeToAndCall(await newImpl.getAddress(), '0x');
      expect(await riskRegistry.upgradeProposals(proposalId)).to.equal(0);
    });
  });
});
