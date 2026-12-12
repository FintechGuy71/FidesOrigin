require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

// [AUDIT 2026-12-07 01-P2-2] PolicyEngine 版本历史环形缓冲回归测试。
//
// 缺陷：initialize() 写入初始版本（version 1）时不递增 versionHistoryHead，
// 因此缓冲写满时 head == MAX_HISTORY_VERSIONS - 1，首次覆写命中 index MAX-1 ——
// 也就是刚写入的最新一条记录被下一版直接覆盖，最旧条目（index 0）反而多留一轮。
// 修复后索引按 (newVersion - 1) % MAX_HISTORY_VERSIONS 计算，与游标无关。
//
// 该缺陷此前无测试覆盖：现有用例只创建 1-2 个版本，从不触发 wrap。
describe('PolicyEngine version history ring buffer', function () {
  let policyEngine, owner;

  beforeEach(async function () {
    const fixture = await deployFidesOriginFixture();
    policyEngine = fixture.policyEngine;
    owner = fixture.owner;
  });

  it('overwrites the OLDEST entry once the buffer is full', async function () {
    const MAX = Number(await policyEngine.MAX_HISTORY_VERSIONS());
    expect(MAX).to.equal(50);

    // initialize() 写入 version 1；若夹具改变导致初值不同，本断言会指明原因。
    const startVersion = Number(await policyEngine.currentVersion());
    expect(startVersion).to.equal(1);

    // 再写 MAX 次 => version 2..51；最后一次（version 51）触发首次覆写。
    for (let i = 0; i < MAX; i++) {
      const v = startVersion + i + 1;
      await policyEngine.connect(owner).createPolicyVersion(
        ethers.keccak256(ethers.toUtf8Bytes('rules-v' + v)),
        'version ' + v
      );
    }

    const latest = startVersion + MAX; // 51
    expect(Number(await policyEngine.currentVersion())).to.equal(latest);

    // 修复后：最旧条目（version 1，位于 index 0）被最新的 version 51 取代。
    const oldestSlot = await policyEngine.versionHistory(0);
    expect(Number(oldestSlot.version)).to.equal(latest);

    // 修复前会被误伤的「上一条最新记录」（version 50，index 49）必须完好。
    const lastSlot = await policyEngine.versionHistory(MAX - 1);
    expect(Number(lastSlot.version)).to.equal(latest - 1);

    // 长度仍被限制在 MAX，不会增长到 51。
    // 长度仍被限制在 MAX，不会增长到 51（越界读取触发 panic 0x32）。
    // 不使用 .reverted 匹配器：它在 hardhat-ethers-chai-matchers v3 已被废弃。
    let outOfRange = false;
    try {
      await policyEngine.versionHistory(MAX);
    } catch (err) {
      outOfRange = true;
    }
    expect(outOfRange).to.equal(true);
  });
});
