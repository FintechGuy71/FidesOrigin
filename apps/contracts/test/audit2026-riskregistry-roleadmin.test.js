require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers, upgrades } = require('hardhat');

/**
 * [audit 2026-12-07 / 单元 27] RiskRegistry 角色管理可达性回归
 *
 * 背景：线上 Sepolia 的 RiskRegistry 曾被误判为「角色管理永久冻结」。根因是链上探测脚本用
 * keccak256("DEFAULT_ADMIN_ROLE") 作为角色哈希，而 OpenZeppelin 的 DEFAULT_ADMIN_ROLE 实际是
 * bytes32(0)（OZ 文档明确：DEFAULT_ADMIN_ROLE = 0x00）。用正确哈希复测后，部署者
 * 0x5F6Ae278e7a62E64F9F467a91B693f372b84a374 在 RiskRegistry / PolicyEngine / FidesCompliance /
 * Diamond 四个合约上均持有 DEFAULT_ADMIN_ROLE，grantRoleWithReason 一直可调用；全历史事件扫描
 * （部署区块 11550877 起）也确认从未出现过针对 DEFAULT_ADMIN_ROLE 的 RoleRevoked 事件。
 *
 * 因此本文件不修改合约，只把该结论固化为断言，防止再次误判。
 */
describe('audit2026: RiskRegistry 角色管理可达性', function () {
  // OpenZeppelin 的 DEFAULT_ADMIN_ROLE 是 bytes32(0)，而不是角色名的 keccak256。
  const ZERO_ROLE = '0x0000000000000000000000000000000000000000000000000000000000000000';
  // keccak256("DEFAULT_ADMIN_ROLE") —— 误判时使用的错误哈希，仅用于断言二者不相等。
  const WRONG_ROLE = '0x1effbbff9c66c5e59634f24fe842750c60d18891155c32dd155fc2d661a4c86d';

  let owner, other, registry;

  beforeEach(async function () {
    [owner, other] = await ethers.getSigners();
    const RiskRegistry = await ethers.getContractFactory('RiskRegistry');
    registry = await upgrades.deployProxy(RiskRegistry, [owner.address], {
      initializer: 'initialize',
      unsafeAllow: ['constructor']
    });
    await registry.waitForDeployment();
  });

  it('DEFAULT_ADMIN_ROLE 是 bytes32(0)，不是 keccak256("DEFAULT_ADMIN_ROLE")', async function () {
    expect(await registry.DEFAULT_ADMIN_ROLE()).to.equal(ZERO_ROLE);
    expect(ZERO_ROLE).to.not.equal(WRONG_ROLE);
  });

  it('initialize 授予 admin DEFAULT_ADMIN_ROLE，角色授予与撤销均可用', async function () {
    const ORACLE_ROLE = await registry.ORACLE_ROLE();
    expect(await registry.hasRole(ZERO_ROLE, owner.address)).to.equal(true);
    expect(await registry.getRoleAdmin(ORACLE_ROLE)).to.equal(ZERO_ROLE);
    await registry.connect(owner).grantRoleWithReason(ORACLE_ROLE, other.address, 'rotate oracle signer');
    expect(await registry.hasRole(ORACLE_ROLE, other.address)).to.equal(true);
    await registry.connect(owner).revokeRoleWithReason(ORACLE_ROLE, other.address, 'revoke');
    expect(await registry.hasRole(ORACLE_ROLE, other.address)).to.equal(false);
  });

  it('非 DEFAULT_ADMIN_ROLE 持有者无法授予角色', async function () {
    const ORACLE_ROLE = await registry.ORACLE_ROLE();
    await expect(
      registry.connect(other).grantRoleWithReason(ORACLE_ROLE, other.address, 'attempt')
    ).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
  });

  it('一旦 DEFAULT_ADMIN_ROLE 被放弃，角色管理永久不可用且无恢复路径（线上当前未发生）', async function () {
    const ORACLE_ROLE = await registry.ORACLE_ROLE();
    await registry.connect(owner).renounceRole(ZERO_ROLE, owner.address);
    expect(await registry.hasRole(ZERO_ROLE, owner.address)).to.equal(false);
    await expect(
      registry.connect(owner).grantRoleWithReason(ORACLE_ROLE, other.address, 'attempt')
    ).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
    // initialize 受 initializer 保护不可重入，因此不存在任何重新授予的入口。
    await expect(
      registry.connect(owner).initialize(owner.address)
    ).to.be.revertedWithCustomError(registry, 'InvalidInitialization');
  });
});