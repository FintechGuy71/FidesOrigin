require('../hardhat-v3.cjs');
const { expect } = require("chai");
const { ethers } = require("hardhat");

// [AUDIT 2026-12-07 05-P2] 本文件的 4 个用例针对 RiskRegistryV3 / PolicyEngineV2，而这两个
// 合约在自身源码头部即标注 "[L-10 FIX] DEPRECATED — 非权威版本，仅保留供历史部署参考"
// （layer3/RiskRegistryV3.sol:4-6、layer3/PolicyEngineV2.sol:4-6），DEPLOYED.md 亦将其列为
// 遗留/弃用。它们仍会被默认运行并计入通过总数，因此在 describe 标题里显式标注：
// 这 4 个用例**不得计入上线覆盖率**。保留运行是为了在弃用合约被误部署时能发现其行为漂移。
describe("RiskRegistryV3 [DEPRECATED — 非权威合约，不计入上线覆盖率]", function () {
  let registry;
  let admin, operator, user;

  beforeEach(async () => {
    [admin, operator, user] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("RiskRegistryV3");
    registry = await Factory.deploy();
    await registry.waitForDeployment();
    await registry.initialize(admin.address);
    await registry.grantRole(await registry.OPERATOR_ROLE(), operator.address);
  });

  it("should set and get hot profile", async () => {
    await registry.connect(operator).setHotProfile(user.address, 85, 3, false);
    expect(await registry.getRiskScore(user.address)).to.equal(85);
    expect(await registry.isSanctioned(user.address)).to.equal(false);
  });

  it("should track daily volume", async () => {
    await registry.connect(operator).recordVolume(user.address, 1000);
    expect(await registry.dailyVolume(user.address)).to.equal(1000);
  });
});

describe("PolicyEngineV2 [DEPRECATED — 非权威合约，不计入上线覆盖率]", function () {
  let engine;
  let admin;

  beforeEach(async () => {
    [admin] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("PolicyEngineV2");
    engine = await Factory.deploy();
    await engine.waitForDeployment();
    await engine.initialize(admin.address);
  });

  it("should add and evaluate rule", async () => {
    const [addr] = await ethers.getSigners();
    await engine.addRule(ethers.keccak256("0x01"), 80, 100, 1); // BLOCK
    const [action, reason] = await engine.evaluate(addr.address, 90);
    expect(action).to.equal(1); // BLOCK
    expect(reason).to.equal("Rule matched");
  });

  it("should ALLOW low risk", async () => {
    const [addr] = await ethers.getSigners();
    await engine.addRule(ethers.keccak256("0x01"), 80, 100, 1);
    const [action] = await engine.evaluate(addr.address, 30);
    expect(action).to.equal(0); // ALLOW
  });
});
