require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers, upgrades } = require('hardhat');

// [AUDIT 2026-12-08 P0]
// 升级授权 + 时间锁是整套系统里最关键的上线控制，但原测试套件从未真正断言过它：
// 唯一名为 "should enforce upgrade timelock" 的用例只检查 executeAfter > 0（提案被存过），
// 并在注释里写 "We can't easily test the revert here"。_authorizeUpgrade 无论被削弱成
// 什么样子，468 个测试都会全绿。
//
// 这里对四个 UUPS 合约各补三条真实负向断言：
//   (a) 从未提案过的实现 → 必须以「无提案」revert；
//   (b) 提案后立即升级 → 必须以「时间锁未到期」revert，且到期后同一笔升级成功；
//   (c) 非 ADMIN_ROLE 账户 → 必须以 AccessControlUnauthorizedAccount revert。

const TWO_DAYS = 2 * 24 * 60 * 60;

async function expectRevertContaining(promise, fragment) {
  let error = null;
  try {
    const tx = await promise;
    if (tx && typeof tx.wait === 'function') await tx.wait();
  } catch (e) {
    error = e;
  }
  expect(error, `expected a revert containing "${fragment}"`).to.be.an('error');
  expect(error.message).to.include(fragment);
}

async function deployFreshImpl(factory) {
  return upgrades.deployImplementation(factory, {
    unsafeAllow: ['constructor'],
    unsafeAllowLinkedLibraries: true,
  });
}

async function deployStack() {
  const [owner, attacker] = await ethers.getSigners();

  const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
  const riskRegistry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
    initializer: 'initialize',
    unsafeAllow: ['constructor'],
    unsafeAllowLinkedLibraries: true,
  });
  await riskRegistry.waitForDeployment();

  const PolicyEngine = await ethers.getContractFactory('PolicyEngine');
  const policyEngine = await upgrades.deployProxy(
    PolicyEngine,
    [owner.address, await riskRegistry.getAddress()],
    {
      initializer: 'initialize',
      unsafeAllow: ['constructor'],
      unsafeAllowLinkedLibraries: true,
    }
  );
  await policyEngine.waitForDeployment();

  const ComplianceViews = await ethers.getContractFactory('ComplianceViews');
  const complianceViews = await ComplianceViews.deploy();
  await complianceViews.waitForDeployment();
  const ComplianceEngine = await ethers.getContractFactory('ComplianceEngine', {
    libraries: { ComplianceViews: await complianceViews.getAddress() },
  });
  const complianceEngine = await upgrades.deployProxy(
    ComplianceEngine,
    [await riskRegistry.getAddress(), await policyEngine.getAddress()],
    {
      initializer: 'initialize',
      unsafeAllow: ['constructor'],
      unsafeAllowLinkedLibraries: true,
    }
  );
  await complianceEngine.waitForDeployment();

  const FidesCompliance = await ethers.getContractFactory('FidesCompliance');
  const fidesCompliance = await upgrades.deployProxy(
    FidesCompliance,
    [
      await complianceEngine.getAddress(),
      await riskRegistry.getAddress(),
      await policyEngine.getAddress(),
    ],
    {
      initializer: 'initialize',
      unsafeAllow: ['constructor'],
      unsafeAllowLinkedLibraries: true,
    }
  );
  await fidesCompliance.waitForDeployment();

  return {
    owner,
    attacker,
    riskRegistry,
    policyEngine,
    complianceEngine,
    fidesCompliance,
    factories: { RiskRegistry, PolicyEngine, ComplianceEngine, FidesCompliance },
  };
}

// 每个合约的 revert 文案来自其 _authorizeUpgrade 实现：
//   RiskRegistry.sol:563-571   require(... "No proposal for implementation") / "Timelock not expired"
//   ComplianceEngine.sol:215-221 revert UpgradeNotProposed / UpgradeTimelockActive
//   PolicyEngine.sol:307-322   revert UpgradeNotProposed / UpgradeTimelockActive
//   FidesCompliance.sol:266-281 require(... "No upgrade proposal") / "Upgrade timelock active"
const CASES = [
  {
    name: 'RiskRegistry',
    key: 'riskRegistry',
    factory: 'RiskRegistry',
    noProposal: 'No proposal for implementation',
    timelock: 'Timelock not expired',
  },
  {
    name: 'PolicyEngine',
    key: 'policyEngine',
    factory: 'PolicyEngine',
    noProposal: 'UpgradeNotProposed',
    timelock: 'UpgradeTimelockActive',
  },
  {
    name: 'ComplianceEngine',
    key: 'complianceEngine',
    factory: 'ComplianceEngine',
    noProposal: 'UpgradeNotProposed',
    timelock: 'UpgradeTimelockActive',
  },
  {
    name: 'FidesCompliance',
    key: 'fidesCompliance',
    factory: 'FidesCompliance',
    noProposal: 'No upgrade proposal',
    timelock: 'Upgrade timelock active',
  },
];

describe('Upgrade authorization + timelock (real negative assertions)', function () {
  this.timeout(180000);

  let stack;

  beforeEach(async function () {
    stack = await deployStack();
  });

  for (const c of CASES) {
    describe(c.name, function () {
      it('rejects an implementation that was never proposed', async function () {
        const impl = await deployFreshImpl(stack.factories[c.factory]);

        await expectRevertContaining(
          stack[c.key].connect(stack.owner).upgradeToAndCall(impl, '0x'),
          c.noProposal
        );
      });

      it('rejects an upgrade before the timelock expires, then accepts it after', async function () {
        const impl = await deployFreshImpl(stack.factories[c.factory]);
        await stack[c.key].connect(stack.owner).proposeUpgrade(impl);

        await expectRevertContaining(
          stack[c.key].connect(stack.owner).upgradeToAndCall(impl, '0x'),
          c.timelock
        );

        // 到期后同一笔升级必须成功 —— 证明上面的 revert 确实来自时间锁，
        // 而不是实现地址/权限等无关原因。
        await ethers.provider.send('evm_increaseTime', [TWO_DAYS + 1]);
        await ethers.provider.send('evm_mine');

        await stack[c.key].connect(stack.owner).upgradeToAndCall(impl, '0x');
      });

      it('rejects an upgrade from an account without ADMIN_ROLE', async function () {
        const impl = await deployFreshImpl(stack.factories[c.factory]);
        await stack[c.key].connect(stack.owner).proposeUpgrade(impl);
        await ethers.provider.send('evm_increaseTime', [TWO_DAYS + 1]);
        await ethers.provider.send('evm_mine');

        await expectRevertContaining(
          stack[c.key].connect(stack.attacker).upgradeToAndCall(impl, '0x'),
          'AccessControlUnauthorizedAccount'
        );
      });
    });
  }
});
