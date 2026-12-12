require('./hardhat-v3.cjs');
'use strict';

const { expect } = require('chai');
const { ethers, upgrades } = require('hardhat');
const { ContractFactory } = require('ethers');
const { readImplementationAddress, IMPLEMENTATION_SLOT } = require('../scripts/lib/proxy.cjs');
const { expectStorageLayoutMismatch } = require('./shared/storageLayoutGate');

// 加门禁之前的 RiskRegistry(V1) 实现 —— 它没有 STORAGE_LAYOUT_VERSION() getter。
const legacyFixture = require('./fixtures/legacy-riskregistry-v1.json');

const TWO_DAYS = 2 * 24 * 60 * 60;

// [AUDIT 2026-12-08 P1 FIX]
// RiskRegistry 的 _authorizeUpgrade 原本只校验三件事：目标有代码 / 存在提案 / 时间锁到期。
// 存储布局兼容性只由 off-chain 的 upgrades.validateUpgrade 检查，而那只在部署/升级脚本里跑，
// 任何 ADMIN_ROLE 持有者（包括 Safe / timelock 交易）都能绕过它直接调用
// proxy.upgradeToAndCall(impl, '0x') 把代理换到布局不兼容的实现。
//
// 这里补齐的是**链上**回归测试：真正发起一笔链上升级，断言它被 StorageLayoutMismatch 拒绝，
// 并断言实现地址与业务数据都原样保留。

describe('RiskRegistry on-chain storage-layout upgrade gate', function () {
  this.timeout(180000);

  let owner, addr1;
  let RiskRegistryFactory;

  beforeEach(async function () {
    [owner, addr1] = await ethers.getSigners();
    RiskRegistryFactory = await ethers.getContractFactory('RiskRegistry');
  });

  async function deployProxy() {
    const proxy = await upgrades.deployProxy(RiskRegistryFactory, [owner.address], {
      initializer: 'initialize',
      unsafeAllow: ['constructor'],
      unsafeAllowLinkedLibraries: true,
    });
    await proxy.waitForDeployment();
    return proxy;
  }

  // 同布局的新 V1 实现（走 OZ 插件部署，确保它进入 manifest）。
  // 注意：OZ 插件在字节码相同且 manifest 里已有该实现时会**复用**已有地址，
  // 因此另有一个 plainDeployV1Impl() 用于需要一个全新地址的场景。
  async function deployV1Impl() {
    return upgrades.deployImplementation(RiskRegistryFactory, {
      unsafeAllow: ['constructor'],
      unsafeAllowLinkedLibraries: true,
    });
  }

  // 全新地址的同布局实现
  async function plainDeployV1Impl() {
    const impl = await RiskRegistryFactory.deploy();
    await impl.waitForDeployment();
    return impl.getAddress();
  }

  // 布局不兼容的 V2 实现（位打包 _packedProfiles vs V1 的 riskProfiles）
  async function deployV2Impl() {
    const v2 = await ethers.getContractFactory('RiskRegistryV2');
    return upgrades.deployImplementation(v2, { unsafeAllow: ['constructor'] });
  }

  // 加门禁之前的 V1 实现：没有 STORAGE_LAYOUT_VERSION() getter
  async function deployLegacyImpl() {
    const factory = new ContractFactory(legacyFixture.abi, legacyFixture.bytecode, owner);
    const impl = await factory.deploy();
    await impl.waitForDeployment();
    return impl;
  }

  async function advancePastTimelock() {
    await ethers.provider.send('evm_increaseTime', [TWO_DAYS + 1]);
    await ethers.provider.send('evm_mine');
  }

  it('declares the layout version on the implementation and records it in the proxy', async function () {
    const proxy = await deployProxy();

    // 目标侧标记（编译期常量，代理与实现上读到的值一致）
    expect(await proxy.STORAGE_LAYOUT_VERSION()).to.equal(1);
    // 期望值（代理存储里的 state var，initialize 置为 1）
    expect(await proxy.storageLayoutVersion()).to.equal(1);

    const impl = await deployV1Impl();
    const implContract = await ethers.getContractAt('RiskRegistry', impl);
    expect(await implContract.STORAGE_LAYOUT_VERSION()).to.equal(1);
  });

  it('rejects an on-chain upgrade to a layout-incompatible implementation (V1 -> V2)', async function () {
    const proxy = await deployProxy();
    const proxyAddress = await proxy.getAddress();

    // 先写真实数据，升级被阻断后必须原样保留
    await proxy.connect(owner).updateRiskProfile(addr1.address, 75, 2, [], false);
    expect((await proxy.getProfile(addr1.address)).riskScore).to.equal(75);

    const implementationBefore = await readImplementationAddress(ethers.provider, proxyAddress);

    const v2Impl = await deployV2Impl();

    // 正常提案 + 时间锁到期，然后绕过所有 off-chain 校验直接发起链上升级
    await proxy.connect(owner).proposeUpgrade(v2Impl);
    await advancePastTimelock();

    await expectStorageLayoutMismatch(
      proxy.connect(owner).upgradeToAndCall(v2Impl, '0x'),
      1n,
      0n,
    );

    // 实现地址未变、业务数据未损
    expect(await readImplementationAddress(ethers.provider, proxyAddress)).to.equal(implementationBefore);
    expect((await proxy.getProfile(addr1.address)).riskScore).to.equal(75);
  });

  it('allows an on-chain upgrade to a same-layout implementation and preserves data', async function () {
    const proxy = await deployProxy();
    const proxyAddress = await proxy.getAddress();

    await proxy.connect(owner).updateRiskProfile(addr1.address, 75, 2, [], false);
    const implementationBefore = await readImplementationAddress(ethers.provider, proxyAddress);

    const v1Impl = await plainDeployV1Impl();
    await proxy.connect(owner).proposeUpgrade(v1Impl);
    await advancePastTimelock();
    await proxy.connect(owner).upgradeToAndCall(v1Impl, '0x');

    const implementationAfter = await readImplementationAddress(ethers.provider, proxyAddress);
    expect(implementationAfter).to.equal(v1Impl);
    expect(implementationAfter).to.not.equal(implementationBefore);

    expect((await proxy.getProfile(addr1.address)).riskScore).to.equal(75);
    expect(await proxy.totalProfiles()).to.equal(1);
    expect(await proxy.storageLayoutVersion()).to.equal(1);
  });

  it('treats a constant-less (legacy) implementation as incompatible', async function () {
    const proxy = await deployProxy();
    const proxyAddress = await proxy.getAddress();

    await proxy.connect(owner).updateRiskProfile(addr1.address, 75, 2, [], false);
    const implementationBefore = await readImplementationAddress(ethers.provider, proxyAddress);

    const legacyImpl = await deployLegacyImpl();
    const legacyAddress = await legacyImpl.getAddress();

    // 前置事实：legacy 实现确实没有声明 STORAGE_LAYOUT_VERSION（只有老的 state var getter），
    // 所以链上门禁读不到目标侧的布局标记 → actual = 0 → 与 expected(1) 不等 → 拒绝升级。
    expect(legacyImpl.interface.getFunction('STORAGE_LAYOUT_VERSION()')).to.equal(null);
    expect(legacyImpl.interface.getFunction('storageLayoutVersion()')).to.not.equal(null);
    expect((await ethers.provider.getCode(legacyAddress)).length).to.be.gt(2);

    await proxy.connect(owner).proposeUpgrade(legacyAddress);
    await advancePastTimelock();

    await expectStorageLayoutMismatch(
      proxy.connect(owner).upgradeToAndCall(legacyAddress, '0x'),
      1n,
      0n,
    );

    expect(await readImplementationAddress(ethers.provider, proxyAddress)).to.equal(implementationBefore);
    expect((await proxy.getProfile(addr1.address)).riskScore).to.equal(75);
  });

  it('protects a proxy that already runs the gated implementation', async function () {
    const proxy = await deployProxy();
    const proxyAddress = await proxy.getAddress();

    // 先升级到带门禁的新 V1
    const v1Impl = await deployV1Impl();
    await proxy.connect(owner).proposeUpgrade(v1Impl);
    await advancePastTimelock();
    await proxy.connect(owner).upgradeToAndCall(v1Impl, '0x');
    expect(await readImplementationAddress(ethers.provider, proxyAddress)).to.equal(v1Impl);

    // 从此以后布局不兼容的目标被链上拒绝
    const v2Impl = await deployV2Impl();
    await proxy.connect(owner).proposeUpgrade(v2Impl);
    await advancePastTimelock();

    await expectStorageLayoutMismatch(
      proxy.connect(owner).upgradeToAndCall(v2Impl, '0x'),
      1n,
      0n,
    );
    expect(await readImplementationAddress(ethers.provider, proxyAddress)).to.equal(v1Impl);
  });

  it('does not retroactively protect a proxy that still runs the pre-gate implementation', async function () {
    const proxy = await deployProxy();
    const proxyAddress = await proxy.getAddress();

    // 把 EIP-1967 实现槽指向加门禁之前的 V1 实现，模拟「已上线、仍在跑旧代码的代理」。
    // 旧代码的 _authorizeUpgrade 里没有布局门禁，因此旧代理不受追溯保护。
    const legacyImpl = await deployLegacyImpl();
    const legacyAddress = await legacyImpl.getAddress();
    await ethers.provider.send('hardhat_setStorageAt', [
      proxyAddress,
      IMPLEMENTATION_SLOT,
      ethers.toBeHex(legacyAddress, 32),
    ]);
    expect(await readImplementationAddress(ethers.provider, proxyAddress)).to.equal(legacyAddress);

    // 旧代码没有门禁 → 升级到新 V1（布局相同）可以成功
    const v1Impl = await deployV1Impl();
    await proxy.connect(owner).proposeUpgrade(v1Impl);
    await advancePastTimelock();
    await proxy.connect(owner).upgradeToAndCall(v1Impl, '0x');
    expect(await readImplementationAddress(ethers.provider, proxyAddress)).to.equal(v1Impl);

    // 升级到带门禁的实现之后，代理才持续受保护
    const v2Impl = await deployV2Impl();
    await proxy.connect(owner).proposeUpgrade(v2Impl);
    await advancePastTimelock();

    await expectStorageLayoutMismatch(
      proxy.connect(owner).upgradeToAndCall(v2Impl, '0x'),
      1n,
      0n,
    );
    expect(await readImplementationAddress(ethers.provider, proxyAddress)).to.equal(v1Impl);
  });

  it('keeps the proposal intact when the layout gate rejects the target', async function () {
    const proxy = await deployProxy();
    const v2Impl = await deployV2Impl();

    const tx = await proxy.connect(owner).proposeUpgrade(v2Impl);
    const receipt = await tx.wait();
    const event = receipt.logs.find((l) => l.fragment && l.fragment.name === 'UpgradeProposed');
    const proposalId = event.args[0];

    await advancePastTimelock();
    await expectStorageLayoutMismatch(
      proxy.connect(owner).upgradeToAndCall(v2Impl, '0x'),
      1n,
      0n,
    );

    // 被拒绝的升级不消费提案：管理员之后仍然可以升级到兼容的实现
    expect(await proxy.upgradeProposals(proposalId)).to.be.gt(0);
    expect(await proxy.implementationToProposal(v2Impl)).to.equal(proposalId);

    const v1Impl = await deployV1Impl();
    await proxy.connect(owner).proposeUpgrade(v1Impl);
    await advancePastTimelock();
    await proxy.connect(owner).upgradeToAndCall(v1Impl, '0x');
    expect(await readImplementationAddress(ethers.provider, await proxy.getAddress())).to.equal(v1Impl);
  });
});
