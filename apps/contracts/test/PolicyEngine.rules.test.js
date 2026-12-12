require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

/**
 * [P1-2 FIX 回归测试] PolicyEngine 规则集评估（rule set evaluation）
 *
 * 背景（审计 P1-3 / 归档报告 01-contracts-core.md:62）：
 *   原实现中规则扫描只存在于 evaluatePolicy，而 evaluatePolicy 在整个仓库中
 *   没有任何调用方 → createRule / activateRule / rulesHash 全部惰性：
 *   RULE_MANAGER_ROLE 创建的 BLOCK 规则永远不会阻断任何交易，
 *   createPolicyVersion 记录的 rulesHash 也只是"无执行效果的配置"背书。
 *
 * 修复后：_evaluateTransfer（唯一的执行路径）复用 _collectMatchingRules，
 *         evaluatePolicy（视图）与执行路径共用同一份扫描逻辑。
 *
 * 本文件覆盖：
 *   1. 激活的 BLOCK 规则确实阻断转账（核心正向回归）
 *   2. 未激活的规则不生效
 *   3. 风险分数窗口不匹配的规则不生效
 *   4. QUARANTINE / REQUIRE_KYC / REQUIRE_AML / FLAG_FOR_REVIEW 各自的动作与 reason
 *   5. evaluatePolicy（视图）与执行路径结论一致
 *   6. createPolicyVersion 记录的 rulesHash 与"实际生效规则"一致
 *   7. 端到端：ComplianceEngine 开启策略钩子后规则真的阻断转账
 */

const ACTION = {
  ALLOW: 0,
  BLOCK: 1,
  QUARANTINE: 2,
  REQUIRE_KYC: 3,
  REQUIRE_AML: 4,
  FLAG_FOR_REVIEW: 5,
};

const TIER = {
  UNKNOWN: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

// 与 PolicyEngine._actionSeverity 保持一致（BLOCK > QUARANTINE > REQUIRE_* > FLAG > ALLOW）
const SEVERITY = {
  0: 0,
  1: 4,
  2: 3,
  3: 2,
  4: 2,
  5: 1,
};

const EXPECTED_REASON = {
  [ACTION.BLOCK]: 'Policy rule blocked transfer',
  [ACTION.QUARANTINE]: 'Policy rule requires quarantine',
  [ACTION.REQUIRE_KYC]: 'Policy rule requires KYC',
  [ACTION.REQUIRE_AML]: 'Policy rule requires AML',
  [ACTION.FLAG_FOR_REVIEW]: 'Policy rule flags for review',
};

describe('PolicyEngine rule set enforcement', function () {
  let policyEngine, riskRegistry, complianceEngine, owner, user1, user2, issuer;

  // 固定的风险分数：两个 LOW 风险地址 → _evaluateTransfer 内部 maxScore = 10
  const RISK_SCORE = 10;

  const ruleId = (name) => ethers.id(name);

  beforeEach(async function () {
    const fixture = await deployFidesOriginFixture();
    policyEngine = fixture.policyEngine;
    riskRegistry = fixture.riskRegistry;
    complianceEngine = fixture.complianceEngine;
    owner = fixture.owner;
    user1 = fixture.user1;
    user2 = fixture.user2;
    issuer = fixture.issuer;

    // evaluatePolicy（视图）在 complianceEngine 未配置时 revert EngineNotSet，
    // 而 PolicyEngine.initialize 不设置该引用 —— 必须显式接线。
    await policyEngine.connect(owner).setComplianceEngine(await complianceEngine.getAddress());

    // 宽松发行方策略：让规则判定不被"未配置发行方策略"/tier 门槛抢先遮蔽，
    // 使本文件的断言只反映规则集本身的行为。
    await policyEngine.connect(owner).setIssuerPolicy(issuer.address, {
      maxTxAmount: 1000000n * 10n ** 18n,
      dailyLimit: 1000000n * 10n ** 18n,
      allowMediumRisk: true,
      allowHighRisk: true,
      blockMixer: true,
      requireDestinationKYC: false,
      cooldownPeriod: 0,
      blockedTokens: [],
    });

    await riskRegistry.connect(owner).updateRiskProfile(user1.address, RISK_SCORE, TIER.LOW, [], false);
    await riskRegistry.connect(owner).updateRiskProfile(user2.address, RISK_SCORE, TIER.LOW, [], false);
  });

  // ── helpers ────────────────────────────────────────────────────────────

  async function createRule(id, action, min = 0, max = 100, opts = {}) {
    await policyEngine.connect(owner).createRule(
      id,
      'rule-' + id.slice(0, 8),
      'rule set regression test rule',
      min,
      max,
      opts.requiresKYC === true,
      opts.requiresAML === true,
      action,
      opts.priority === undefined ? 10 : opts.priority
    );
    // createRule 默认 active = true
    return id;
  }

  async function evaluate(from, to, amount = 100n, issuerAddress = issuer.address) {
    const [, , decision, reason] = await policyEngine.evaluateTransaction(from, to, amount, issuerAddress);
    return { decision: Number(decision), reason };
  }

  // evaluatePolicy 有两个重载（3 参 / 4 参），必须用完整签名选择 4 参版本
  async function evaluateView(addr, riskScore = RISK_SCORE, tier = TIER.LOW, deadline = 0) {
    const [actions, requiresKYC, requiresAML] = await policyEngine[
      'evaluatePolicy(address,uint256,uint8,uint256)'
    ](addr, riskScore, tier, deadline);
    return { actions: Array.from(actions).map(Number), requiresKYC, requiresAML };
  }

  function strongest(actions) {
    return actions.reduce((acc, a) => (SEVERITY[a] > SEVERITY[acc] ? a : acc), ACTION.ALLOW);
  }

  // 从链上读取"实际生效"的规则集合（仅 active = true 的规则参与评估）
  async function readEffectiveRules() {
    const count = await policyEngine.getRuleIdsLength();
    const out = [];
    for (let i = 0; i < Number(count); i++) {
      const id = await policyEngine.ruleIds(i);
      const r = await policyEngine.rules(id);
      if (!r.active) continue; // 未激活的规则不参与评估
      out.push({
        id,
        action: Number(r.action),
        minRiskScore: r.minRiskScore,
        maxRiskScore: r.maxRiskScore,
        requiresKYC: r.requiresKYC,
        requiresAML: r.requiresAML,
      });
    }
    return out;
  }

  function hashRules(rules) {
    const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
      ['bytes32[]', 'uint8[]', 'uint256[]', 'uint256[]', 'bool[]', 'bool[]'],
      [
        rules.map((r) => r.id),
        rules.map((r) => r.action),
        rules.map((r) => r.minRiskScore),
        rules.map((r) => r.maxRiskScore),
        rules.map((r) => r.requiresKYC),
        rules.map((r) => r.requiresAML),
      ]
    );
    return ethers.keccak256(encoded);
  }

  // ── 1. BLOCK 规则确实阻断（核心正向回归）────────────────────────────────

  it('BLOCKS a transfer when a RULE_MANAGER_ROLE rule with BLOCK action is active', async function () {
    await createRule(ruleId('block-all'), ACTION.BLOCK);

    const { decision, reason } = await evaluate(user1.address, user2.address);

    expect(decision).to.equal(ACTION.BLOCK);
    expect(reason).to.equal(EXPECTED_REASON[ACTION.BLOCK]);
  });

  it('BLOCKS even when the issuer has no configured policy (rule check precedes the issuer-policy gate)', async function () {
    await createRule(ruleId('block-no-issuer'), ACTION.BLOCK);
    const unconfiguredIssuer = ethers.Wallet.createRandom().address;

    const { decision, reason } = await evaluate(user1.address, user2.address, 100n, unconfiguredIssuer);

    expect(decision).to.equal(ACTION.BLOCK);
    expect(reason).to.equal(EXPECTED_REASON[ACTION.BLOCK]);
  });

  // ── 2. 未激活的规则不生效 ────────────────────────────────────────────────

  it('does NOT apply a deactivated rule', async function () {
    const id = await createRule(ruleId('block-deactivated'), ACTION.BLOCK);
    await policyEngine.connect(owner).deactivateRule(id);

    const { decision, reason } = await evaluate(user1.address, user2.address);

    expect(decision).to.equal(ACTION.ALLOW);
    expect(reason).to.equal('Transfer allowed');
  });

  it('applies a rule again after re-activation', async function () {
    const id = await createRule(ruleId('block-reactivated'), ACTION.BLOCK);
    await policyEngine.connect(owner).deactivateRule(id);
    expect((await evaluate(user1.address, user2.address)).decision).to.equal(ACTION.ALLOW);

    await policyEngine.connect(owner).activateRule(id);

    expect((await evaluate(user1.address, user2.address)).decision).to.equal(ACTION.BLOCK);
  });

  // ── 3. 规则未命中时不阻断 ────────────────────────────────────────────────

  it('does NOT apply a rule whose risk-score window does not match', async function () {
    // 规则窗口 [50,100]，而参与评估的 maxScore = 10 → 不命中
    await createRule(ruleId('block-high-window'), ACTION.BLOCK, 50, 100);

    const { decision, reason } = await evaluate(user1.address, user2.address);

    expect(decision).to.equal(ACTION.ALLOW);
    expect(reason).to.equal('Transfer allowed');
  });

  it('does NOT apply a rule when the score is above the rule window', async function () {
    // 规则窗口 [0,5]，而 maxScore = 10 → 不命中
    await createRule(ruleId('block-low-window'), ACTION.BLOCK, 0, 5);

    expect((await evaluate(user1.address, user2.address)).decision).to.equal(ACTION.ALLOW);
  });

  // ── 4. 各 ActionType 的动作与 reason ────────────────────────────────────

  const nonBlockActions = [
    ACTION.QUARANTINE,
    ACTION.REQUIRE_KYC,
    ACTION.REQUIRE_AML,
    ACTION.FLAG_FOR_REVIEW,
  ];

  for (const action of nonBlockActions) {
    it('returns action ' + action + ' with the matching reason for a matching rule', async function () {
      await createRule(ruleId('action-' + action), action);

      const { decision, reason } = await evaluate(user1.address, user2.address);

      expect(decision).to.equal(action);
      expect(reason).to.equal(EXPECTED_REASON[action]);
    });
  }

  it('reports requiresKYC / requiresAML flags collected from matching rules', async function () {
    await createRule(ruleId('kyc-flag'), ACTION.REQUIRE_KYC, 0, 100, { requiresKYC: true });
    await createRule(ruleId('aml-flag'), ACTION.REQUIRE_AML, 0, 100, { requiresAML: true });

    const view = await evaluateView(user1.address);

    expect(view.requiresKYC).to.equal(true);
    expect(view.requiresAML).to.equal(true);
  });

  // ── 5. 视图路径与执行路径结论一致 ────────────────────────────────────────

  for (const action of [ACTION.BLOCK, ACTION.QUARANTINE, ACTION.REQUIRE_KYC, ACTION.REQUIRE_AML, ACTION.FLAG_FOR_REVIEW]) {
    it('evaluatePolicy (view) and the execution path agree on action ' + action, async function () {
      await createRule(ruleId('agree-' + action), action);

      const view = await evaluateView(user1.address);
      const exec = await evaluate(user1.address, user2.address);

      expect(strongest(view.actions)).to.equal(action);
      expect(exec.decision).to.equal(action);
      expect(exec.reason).to.equal(EXPECTED_REASON[action]);
    });
  }

  it('evaluatePolicy (view) and the execution path agree that no rule matches', async function () {
    await createRule(ruleId('agree-none'), ACTION.BLOCK, 50, 100);

    const view = await evaluateView(user1.address);
    const exec = await evaluate(user1.address, user2.address);

    expect(view.actions.length).to.equal(0);
    expect(exec.decision).to.equal(ACTION.ALLOW);
  });

  it('evaluatePolicy (view) and the execution path agree that a deactivated rule does not match', async function () {
    const id = await createRule(ruleId('agree-deactivated'), ACTION.BLOCK);
    await policyEngine.connect(owner).deactivateRule(id);

    const view = await evaluateView(user1.address);
    const exec = await evaluate(user1.address, user2.address);

    expect(view.actions.length).to.equal(0);
    expect(exec.decision).to.equal(ACTION.ALLOW);
  });

  // ── 6. rulesHash 与实际生效规则一致 ─────────────────────────────────────

  it('createPolicyVersion records a rulesHash that matches the rules actually in force', async function () {
    const activeId = await createRule(ruleId('hash-active'), ACTION.BLOCK, 0, 100);
    const inactiveId = await createRule(ruleId('hash-inactive'), ACTION.QUARANTINE, 0, 100);
    await policyEngine.connect(owner).deactivateRule(inactiveId);

    // 实际生效的规则集合：只含 active 规则
    const effective = await readEffectiveRules();
    expect(effective.length).to.equal(1);
    expect(effective[0].id).to.equal(activeId);
    expect(effective[0].action).to.equal(ACTION.BLOCK);

    const expectedHash = hashRules(effective);
    await policyEngine.connect(owner).createPolicyVersion(expectedHash, 'effective rule set');

    const version = await policyEngine.currentVersion();
    const recorded = await policyEngine.versionHistory(version - 1n);

    expect(recorded.version).to.equal(version);
    expect(recorded.rulesHash).to.equal(expectedHash);

    // 被哈希覆盖的规则集合，正是实际生效（并被执行）的规则集合
    expect((await evaluate(user1.address, user2.address)).decision).to.equal(ACTION.BLOCK);
  });

  it('createPolicyVersion excludes deactivated rules from the effective rule set', async function () {
    const id = await createRule(ruleId('hash-excluded'), ACTION.QUARANTINE, 0, 100);
    await policyEngine.connect(owner).deactivateRule(id);

    const effective = await readEffectiveRules();
    expect(effective.some((r) => r.id === id)).to.equal(false);

    const expectedHash = hashRules(effective);
    await policyEngine.connect(owner).createPolicyVersion(expectedHash, 'effective rule set without the deactivated rule');

    const version = await policyEngine.currentVersion();
    const recorded = await policyEngine.versionHistory(version - 1n);

    expect(recorded.rulesHash).to.equal(expectedHash);
    // 未激活的规则不产生任何执行效果
    expect((await evaluate(user1.address, user2.address)).decision).to.equal(ACTION.ALLOW);
  });

  // ── 7. 访问控制 + 端到端 ────────────────────────────────────────────────

  it('rejects rule creation from an account without RULE_MANAGER_ROLE', async function () {
    await expect(
      policyEngine.connect(user1).createRule(
        ruleId('unauthorized'), 'unauthorized', 'desc', 0, 100, false, false, ACTION.BLOCK, 0
      )
    ).to.be.revertedWithCustomError(policyEngine, 'AccessControlUnauthorizedAccount');
  });

  it('BLOCKS through ComplianceEngine once the policy hook is enabled', async function () {
    await createRule(ruleId('e2e-block'), ACTION.BLOCK);
    await complianceEngine.connect(owner).setPolicyEngineHooksEnabled(true);

    // [AUDIT FIX 2026-12-08] deadline 必须取链上时间，不能取墙上时钟：
    // deployFidesOriginFixture 不用 loadFixture、不重置 EVM 时间，套件里更早的用例
    // 会把 block.timestamp 向前推进数十天。用 Date.now() 算出的 deadline 在全量
    // 运行中恒已过期 → checkTransferWithDeadline 以 DeadlineExpired revert，
    // 两个端到端用例变成顺序相关（单独跑绿、全量跑红）。断言本身不变。
    const { timestamp: chainNow } = await ethers.provider.getBlock('latest');
    const deadline = chainNow + 3600;
    const [decision, reason] = await complianceEngine.connect(owner).checkTransferWithDeadline.staticCall(
      user1.address,
      user2.address,
      100,
      issuer.address,
      deadline
    );

    expect(Number(decision)).to.equal(1); // IAssetCompliance.Decision.BLOCK
    expect(reason).to.equal(EXPECTED_REASON[ACTION.BLOCK]);
  });

  it('allows the transfer through ComplianceEngine when no rule matches', async function () {
    await createRule(ruleId('e2e-none'), ACTION.BLOCK, 50, 100);
    await complianceEngine.connect(owner).setPolicyEngineHooksEnabled(true);

    // [AUDIT FIX 2026-12-08] deadline 必须取链上时间，不能取墙上时钟：
    // deployFidesOriginFixture 不用 loadFixture、不重置 EVM 时间，套件里更早的用例
    // 会把 block.timestamp 向前推进数十天。用 Date.now() 算出的 deadline 在全量
    // 运行中恒已过期 → checkTransferWithDeadline 以 DeadlineExpired revert，
    // 两个端到端用例变成顺序相关（单独跑绿、全量跑红）。断言本身不变。
    const { timestamp: chainNow } = await ethers.provider.getBlock('latest');
    const deadline = chainNow + 3600;
    const [decision] = await complianceEngine.connect(owner).checkTransferWithDeadline.staticCall(
      user1.address,
      user2.address,
      100,
      issuer.address,
      deadline
    );

    expect(Number(decision)).to.equal(0); // IAssetCompliance.Decision.ALLOW
  });
});
