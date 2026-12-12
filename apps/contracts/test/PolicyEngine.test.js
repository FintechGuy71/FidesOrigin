require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

describe('PolicyEngine', function () {
  let policyEngine, riskRegistry, complianceEngine, owner, admin, user1, user2, issuer;

  beforeEach(async function () {
    const fixture = await deployFidesOriginFixture();
    policyEngine = fixture.policyEngine;
    riskRegistry = fixture.riskRegistry;
    complianceEngine = fixture.complianceEngine;
    owner = fixture.owner;
    admin = fixture.admin;
    user1 = fixture.user1;
    user2 = fixture.user2;
    issuer = fixture.issuer;

    // [F-21 FIX R2] 默认策略已改为"未配置即 FLAG_FOR_REVIEW"（精度陷阱修复）。
    // 测试需要限额语义，显式配置发行方策略（与旧默认值一致）。
    await policyEngine.connect(owner).setIssuerPolicy(issuer.address, {
      maxTxAmount: 1000n * 10n ** 18n,
      dailyLimit: 5000n * 10n ** 18n,
      allowMediumRisk: false,
      allowHighRisk: false,
      blockMixer: true,
      requireDestinationKYC: false,
      cooldownPeriod: 0,
      blockedTokens: []
    });
  });

  describe('Deployment', function () {
    it('should set RiskRegistry reference correctly', async function () {
      expect(await policyEngine.riskRegistry()).to.equal(await riskRegistry.getAddress());
    });

    it('should have conservative zero default issuer policy (F-21 R2)', async function () {
      // [F-21 FIX R2] 默认策略改为零值（未配置），避免 10^18 精度默认
      // 被低小数代币误用导致限额放大；未配置发行方评估结果为 FLAG_FOR_REVIEW。
      const defaultPolicy = await policyEngine.defaultIssuerPolicy();
      expect(defaultPolicy.maxTxAmount).to.equal(0);
      expect(defaultPolicy.dailyLimit).to.equal(0);
      const unconfigured = ethers.Wallet.createRandom().address;
      const [, , decision] = await policyEngine.evaluateTransaction(user1.address, user2.address, 1, unconfigured);
      expect(decision).to.equal(5); // FLAG_FOR_REVIEW: No issuer policy configured
    });
  });

  describe('Transfer Evaluation', function () {
    it('should BLOCK sanctioned addresses', async function () {
      await riskRegistry.connect(owner).updateRiskProfile(user1.address, 90, 3, [], true); // HIGH + sanctioned
      const [tier, riskScore, decision, reason] = await policyEngine.evaluateTransaction(user1.address, user2.address, 100, issuer.address);
      expect(decision).to.equal(1); // BLOCK
      expect(reason).to.include('Sanctioned');
    });

    it('should BLOCK if amount exceeds maxTxAmount', async function () {
      // [F-21 FIX R2] 使用夹具中显式配置的发行方策略限额（默认策略已为零值）
      const maxTx = (await policyEngine.issuerPolicies(issuer.address)).maxTxAmount;
      const [tier, riskScore, decision, reason] = await policyEngine.evaluateTransaction(user1.address, user2.address, maxTx + 1n, issuer.address);
      expect(decision).to.equal(1); // BLOCK
      expect(reason).to.include('max transaction');
    });

    it('should FLAG_FOR_REVIEW medium risk when allowMediumRisk is false', async function () {
      await riskRegistry.connect(owner).updateRiskProfile(user1.address, 50, 2, [], false); // MEDIUM
      const [tier, riskScore, decision] = await policyEngine.evaluateTransaction(user1.address, user2.address, 100, issuer.address);
      expect(decision).to.equal(5); // FLAG_FOR_REVIEW (ActionType.FLAG_FOR_REVIEW = 5)
    });

    it('should ALLOW low risk transfer within limits', async function () {
      await riskRegistry.connect(owner).updateRiskProfile(user1.address, 20, 1, [], false); // LOW
      const [tier, riskScore, decision] = await policyEngine.evaluateTransaction(user1.address, user2.address, 100, issuer.address);
      expect(decision).to.equal(0); // ALLOW
    });

    it('should BLOCK high risk address', async function () {
      await riskRegistry.connect(owner).updateRiskProfile(user1.address, 90, 3, [], false); // HIGH
      const [tier, riskScore, decision] = await policyEngine.evaluateTransaction(user1.address, user2.address, 100, issuer.address);
      expect(decision).to.equal(1); // BLOCK
    });

    it('should BLOCK mixer transactions', async function () {
      const mixer = ethers.Wallet.createRandom().address;
      await policyEngine.connect(owner).addMixer(mixer);

      const [tier, riskScore, decision] = await policyEngine.evaluateTransaction(user1.address, mixer, 100, issuer.address);
      expect(decision).to.equal(1); // BLOCK
    });

    it('should use custom issuer policy when set', async function () {
      const customPolicy = {
        maxTxAmount: 500n * 10n ** 18n,
        dailyLimit: 1000n * 10n ** 18n,
        allowMediumRisk: true,
        allowHighRisk: false,
        blockMixer: true,
        requireDestinationKYC: false,
        cooldownPeriod: 0,
        blockedTokens: [],
      };
      await policyEngine.connect(owner).setIssuerPolicy(issuer.address, customPolicy);

      // Medium risk should be ALLOWED with custom policy
      await riskRegistry.connect(owner).updateRiskProfile(user1.address, 50, 2, [], false);
      const [tier, riskScore, decision] = await policyEngine.evaluateTransaction(user1.address, user2.address, 100, issuer.address);
      expect(decision).to.equal(0); // ALLOW
    });
  });

  // [High Fix #37] TODO: ComplianceEngine needs IWalletCompliance implementation. Re-enable after contract implements wallet-level operation blocking.
  describe('Operation Evaluation', function () {
    // [AUDIT 2026-12-07 05-P3] 原此处有一段 "SKIP REASON" 注释，声称 evaluateOperation 对
    // 制裁地址返回 FLAG_FOR_REVIEW 而非 BLOCK。该缺陷已不存在：PolicyEngine._evaluateTransfer
    // （PolicyEngine.sol:602-605，C-01 双向制裁检查）在风险评分之前先判断
    // riskRegistry.isSanctioned(from) || riskRegistry.isSanctioned(to) 并直接返回 BLOCK。
    // 本用例现在真实通过；注释已删除，以免后续维护者据此"补回" FLAG_FOR_REVIEW 路径。
    it('should BLOCK wallet operation for sanctioned owner', async function () {
      await riskRegistry.connect(owner).updateRiskProfile(user1.address, 90, 3, [], true); // HIGH + sanctioned
      const op = {
        opType: 0, // TRANSFER
        target: user2.address,
        value: 100,
        data: '0x',
        token: ethers.ZeroAddress,
        tokenAmount: 0,
        chainId: 31337,
      };
      const [decision] = await policyEngine.connect(user1).evaluateOperation(op, ethers.Wallet.createRandom().address);
      expect(decision).to.equal(1); // BLOCK
    });

    // [AUDIT 2026-12-07 05-P3] 原此处有一段 "SKIP REASON" 注释，声称 evaluateOperation 不检查
    // blockContractCalls。该缺陷已不存在：PolicyEngine.evaluateOperation（PolicyEngine.sol:709-715）
    // 在 opType == 1（CONTRACT_CALL）且 walletPolicyEnabled[op.target] 时读取 walletPolicies[op.target]，
    // 并在 blockContractCalls 为真时返回 BLOCK。本用例现在真实通过。
    it('should BLOCK contract calls when blockContractCalls is true', async function () {
      const wallet = ethers.Wallet.createRandom().address;
      const policy = {
        maxTxValue: 100n * 10n ** 18n,
        maxTokenTxAmount: 1000000n * 10n ** 18n,
        dailyEthLimit: 500n * 10n ** 18n,
        dailyTokenLimit: 5000000n * 10n ** 18n,
        blockContractCalls: true,
        blockUnknownToken: true,
        requireWhitelist: false,
        allowedDex: [],
        blockedContracts: [],
        whitelistedContracts: [],
      };
      await policyEngine.connect(owner).setWalletPolicy(wallet, policy);

      const op = {
        opType: 1, // CONTRACT_CALL
        target: wallet,
        value: 0,
        data: '0x',
        token: ethers.ZeroAddress,
        tokenAmount: 0,
        chainId: 31337,
      };
      const [decision] = await policyEngine.connect(user1).evaluateOperation(op, wallet);
      expect(decision).to.equal(1); // BLOCK
    });
  });

  describe('Policy Configuration', function () {
    it('should allow admin to set issuer policy', async function () {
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
      await expect(policyEngine.connect(owner).setIssuerPolicy(issuer.address, policy))
        .to.emit(policyEngine, 'IssuerPolicySet');
    });

    it('should reject invalid policy (zero maxTxAmount and dailyLimit)', async function () {
      const policy = {
        maxTxAmount: 0,
        dailyLimit: 0,
        allowMediumRisk: false,
        allowHighRisk: false,
        blockMixer: true,
        requireDestinationKYC: false,
        cooldownPeriod: 0,
        blockedTokens: [],
      };
      await expect(
        policyEngine.connect(owner).setIssuerPolicy(issuer.address, policy)
      ).to.be.revertedWithCustomError(policyEngine, 'InvalidPolicy');
    });

    it('should allow adding and removing mixers', async function () {
      const mixer = ethers.Wallet.createRandom().address;
      await policyEngine.connect(owner).addMixer(mixer);
      expect(await policyEngine.knownMixers(mixer)).to.be.true;

      await policyEngine.connect(owner).removeMixer(mixer);
      expect(await policyEngine.knownMixers(mixer)).to.be.false;
    });
  });

  describe('Recording Functions', function () {
    it('records a transfer for a COMPLIANCE_ENGINE_ROLE holder (recordTransfer is DEPRECATED)', async function () {
      // [AUDIT 2026-12-07 05-P2] 原用例名声称"只有 ComplianceEngine 可调用"，但夹具把
      // COMPLIANCE_ENGINE_ROLE 同时授予了 owner（shared/fixtures.js:70），因此正例实际由人类
      // 签名者执行，而非引擎合约。核实后结论如下：
      //  1) 合约侧没有任何调用方使用 recordTransfer —— PolicyEngine.sol:668-672 明确标注
      //     "DEPRECATED: 单独调用 recordTransfer 存在竞态条件"，生产路径改用
      //     evaluateAndRecordTransfer；所以"引擎 → recordTransfer"这条链路本就不存在，
      //     原 finding 建议的"让正例经引擎真实调用"在这里无法实现。
      //  2) 引擎 → PolicyEngine 的真实接线（evaluateTransaction 钩子，_evaluateTransfer 传
      //     includePolicyHooks=true）已由 R2AuditFixes.test.js 的 F-04 describe 覆盖。
      // 因此本用例改为如实命名，并补一条断言证明生产接线（引擎地址持有该角色）成立。
      const COMPLIANCE_ENGINE_ROLE = await policyEngine.COMPLIANCE_ENGINE_ROLE();
      expect(
        await policyEngine.hasRole(COMPLIANCE_ENGINE_ROLE, await complianceEngine.getAddress())
      ).to.be.true;

      await policyEngine.connect(owner).recordTransfer(user1.address, user2.address, 500, issuer.address);
      const spent = await policyEngine.dailySpent(issuer.address, user1.address);
      expect(spent).to.equal(500);
    });

    it('should reject recordTransfer from non-ComplianceEngine', async function () {
      await expect(
        policyEngine.connect(user1).recordTransfer(user1.address, user2.address, 500, issuer.address)
      ).to.be.revertedWithCustomError(policyEngine, 'AccessControlUnauthorizedAccount');
    });
  });
});
