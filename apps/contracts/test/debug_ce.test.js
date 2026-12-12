require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

// [AUDIT 2026-12-07 P1] 本文件原是一个遗留调试脚本：唯一的 it() 内没有任何 expect(...)，
// 所有可能抛错的调用都被 try/catch 吞掉，因此它永远不会失败，却仍然被计入 "passing"。
// 按审查建议改写为真实的部署接线冒烟测试（不删除文件，避免影响测试计数口径）：
// 断言 ComplianceEngine 确实接上了 RiskRegistry / PolicyEngine，且不是零地址。
describe('ComplianceEngine deployment wiring', function () {
  it('exposes the risk registry and policy engine it was initialized with', async function () {
    const fixture = await deployFidesOriginFixture();
    const ce = fixture.complianceEngine;

    expect(await ce.getAddress()).to.be.properAddress;

    // 上游组件地址必须与部署时传入的一致
    expect(await ce.riskRegistry()).to.equal(await fixture.riskRegistry.getAddress());
    expect(await ce.policyEngine()).to.equal(await fixture.policyEngine.getAddress());

    // 不能是零地址（否则所有风控查询都会落到"未配置"分支）
    expect(await ce.riskRegistry()).to.not.equal(ethers.ZeroAddress);
    expect(await ce.policyEngine()).to.not.equal(ethers.ZeroAddress);

    // ComplianceEngine 本身不持有 riskOracle —— 旧的调试脚本正是想确认这一点
    expect(ce.riskOracle).to.be.undefined;
  });
});
