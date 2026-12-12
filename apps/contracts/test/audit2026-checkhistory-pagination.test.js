require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');

// [AUDIT 2026-12-07 §5.2] getCheckHistoryPaginated 分页边界专项。
//
// 背景：findings/01 的 P1 指出 ComplianceEngine 的 public 数组 getter 与
// IComplianceHistory.checkHistory(uint256) 的返回编码不一致，导致分页对任何非空页
// 都 revert。该缺陷已修（改为 internal 存储 + 显式 struct getter），但 SUMMARY §5.2
// 要求补一条真正调用分页边界的测试来确认，且 ComplianceEngine.sol 里描述旧行为的
// 注释一直没有任何测试覆盖。
//
// 本文件覆盖三类边界：
//   A. 真实 ComplianceEngine —— 空历史 / offset 越界 / limit 截断 / limit == 0 /
//      limit == type(uint256).max；
//   B. ComplianceViews 环形缓冲分支（history.length >= 10000），用 MockCheckHistory
//      桩实现低成本构造，断言 oldest = totalChecks % 10000 的映射与回绕；
//   C. getQuarantineListPaginated 的同类边界。

describe('getCheckHistoryPaginated boundary behaviour', function () {
  describe('ComplianceEngine (real deployment)', function () {
    let complianceEngine, owner, operator;

    beforeEach(async function () {
      const fixture = await deployFidesOriginFixture();
      complianceEngine = fixture.complianceEngine;
      owner = fixture.owner;
      operator = fixture.operator;
    });

    async function recordChecks(addrs) {
      for (const addr of addrs) {
        await complianceEngine.checkAddressCompliance(addr);
      }
    }

    it('returns an empty page without reverting when the history is empty', async function () {
      expect(await complianceEngine.getCheckHistoryLength()).to.equal(0);
      const page = await complianceEngine.getCheckHistoryPaginated(0, 10);
      expect(page.length).to.equal(0);
    });

    it('returns records in insertion order for a full page', async function () {
      await recordChecks([owner.address, operator.address, owner.address]);
      const page = await complianceEngine.getCheckHistoryPaginated(0, 3);
      expect(page.length).to.equal(3);
      expect(page[0].addr).to.equal(owner.address);
      expect(page[1].addr).to.equal(operator.address);
      expect(page[2].addr).to.equal(owner.address);
      // 显式确认返回的是 struct tuple，而不是扁平多返回值（原始缺陷的形态）
      expect(page[0].isCompliant).to.be.a('boolean');
      expect(page[0].checkType).to.be.a('string');
    });

    it('does not revert when offset is at or beyond the end of the history', async function () {
      await recordChecks([owner.address, operator.address]);
      expect((await complianceEngine.getCheckHistoryPaginated(2, 10)).length).to.equal(0);
      expect((await complianceEngine.getCheckHistoryPaginated(3, 10)).length).to.equal(0);
      expect((await complianceEngine.getCheckHistoryPaginated(ethers.MaxUint256, 10)).length).to.equal(0);
    });

    it('clamps limit at the end of the history', async function () {
      await recordChecks([owner.address, operator.address, owner.address]);
      const page = await complianceEngine.getCheckHistoryPaginated(1, 100);
      expect(page.length).to.equal(2);
      expect(page[0].addr).to.equal(operator.address);
      expect(page[1].addr).to.equal(owner.address);
    });

    it('returns an empty page for limit == 0', async function () {
      await recordChecks([owner.address]);
      expect((await complianceEngine.getCheckHistoryPaginated(0, 0)).length).to.equal(0);
    });

    it('accepts limit == type(uint256).max instead of overflowing', async function () {
      // [AUDIT 2026-12-07] 原实现用 end = offset + limit 计算页尾；当 offset > 0 且
      // limit 接近 2^256 时该加法在 Solidity 0.8 下 panic(0x11)。用
      // limit = type(uint256).max 表示「取剩余全部」是常见调用习惯，语义上完全合法，
      // 不应该 revert。
      await recordChecks([owner.address, operator.address, owner.address]);
      const page = await complianceEngine.getCheckHistoryPaginated(1, ethers.MaxUint256);
      expect(page.length).to.equal(2);
      expect(page[0].addr).to.equal(operator.address);
    });

    it('returns an empty quarantine page for limit == type(uint256).max', async function () {
      const page = await complianceEngine.getQuarantineListPaginated(0, ethers.MaxUint256);
      expect(page.length).to.equal(0);
    });
  });

  describe('ComplianceViews ring buffer (history.length >= MAX_HISTORY_SIZE)', function () {
    const MAX = 10000n;
    let views, mock, mockAddress;

    beforeEach(async function () {
      const Views = await ethers.getContractFactory('ComplianceViews');
      views = await Views.deploy();
      const Mock = await ethers.getContractFactory('MockCheckHistory');
      mock = await Mock.deploy();
      mockAddress = await mock.getAddress();
      await mock.setHistoryLength(MAX);
    });

    it('maps logical offset 0 onto storage index totalChecks % 10000', async function () {
      // 写入端：第 k 条（1-based）记录落在 (totalChecks - 1) % 10000。
      // totalChecks = 10001 → 环形缓冲已回绕一次，最旧存活记录的 storage 下标是 1。
      const page = await views.getCheckHistoryPaginated(mockAddress, 10001n, 0, 3);
      expect(page.length).to.equal(3);
      expect(page.map((r) => r.riskScore)).to.deep.equal([1n, 2n, 3n]);
    });

    it('wraps around the end of the ring buffer', async function () {
      const page = await views.getCheckHistoryPaginated(mockAddress, 10001n, 9998, 5);
      // limit 被截断到 total - offset = 2
      expect(page.length).to.equal(2);
      expect(page.map((r) => r.riskScore)).to.deep.equal([9999n, 0n]);
    });

    it('is identical to linear ordering when the buffer is exactly full but never wrapped', async function () {
      // totalChecks = 10000 → oldest = 0，环形分支与线性分支结果一致
      const page = await views.getCheckHistoryPaginated(mockAddress, 10000n, 0, 3);
      expect(page.map((r) => r.riskScore)).to.deep.equal([0n, 1n, 2n]);
    });

    it('accepts limit == type(uint256).max in the ring buffer branch', async function () {
      const page = await views.getCheckHistoryPaginated(mockAddress, 10001n, 9999, ethers.MaxUint256);
      expect(page.length).to.equal(1);
      expect(page[0].riskScore).to.equal(0n);
    });
  });
});
