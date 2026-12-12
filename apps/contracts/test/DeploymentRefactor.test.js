require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployFidesOriginFixture } = require('./shared/fixtures');
const { getComplianceEngineFactory } = require('./shared/linkedFactories');
const { readImplementationAddress } = require('../scripts/lib/proxy.cjs');

describe('Linked deployment helpers', function () {
  it('preserves Merkle verification without mutable helper configuration', async function () {
    const { complianceEngine, owner } = await deployFidesOriginFixture();
    const ABI_CODER = ethers.AbiCoder.defaultAbiCoder();
    // 与 ComplianceViews.verifyMerkleRisk 的 leaf 规范一致：
    // keccak256(bytes.concat(keccak256(abi.encode(account, riskScore, riskTier))))
    const leafOf = (addr, score, tier) =>
      ethers.keccak256(ethers.keccak256(ABI_CODER.encode(['address', 'uint256', 'uint8'], [addr, score, tier])));
    // 与 OZ MerkleProof._hashPair 一致：按字典序排序后 keccak256(left ‖ right)。
    const pair = (x, y) => {
      const [a, b] = BigInt(x) <= BigInt(y) ? [x, y] : [y, x];
      return ethers.keccak256(ethers.concat([a, b]));
    };

    // [AUDIT 2026-12-07 05-P2] 原用例给 verifyMerkleRisk 传空 proof（`[]`），并把 leaf 本身
    // 当作 merkleRoot 传入。空 proof 下 MerkleProof.verify 直接返回 leaf，与该 "root" 恒等，
    // 因此该用例只验证了 leaf 哈希的确定性——从未验证任何兄弟路径，也从未验证篡改拒绝。
    // 改为构建真实的 4 叶树、传入真实 sibling path，并补一条篡改 leaf 的负例。
    const entries = [
      [owner.address, 20, 1],
      ['0x1234567890123456789012345678901234567890', 80, 1],
      ['0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B', 50, 2],
      ['0xdAC17F958D2ee523a2206206994597C13D831ec7', 95, 4],
    ];
    const leaves = entries.map(([a, s, t]) => leafOf(a, s, t));
    const layer1 = [pair(leaves[0], leaves[1]), pair(leaves[2], leaves[3])];
    const root = pair(layer1[0], layer1[1]);

    // index 0 的兄弟路径：layer0 的 leaves[1]，再上一层 layer1 的 layer1[1]。
    const [valid, compliant] = await complianceEngine.verifyMerkleRisk(
      owner.address, 20, 1, [leaves[1], layer1[1]], root
    );
    expect(valid).to.equal(true);
    expect(compliant).to.equal(true);

    // 同一棵树上 80 分的叶子：proof 仍然有效，但 isCompliant 要求 riskScore < 80。
    const [validHigh, compliantHigh] = await complianceEngine.verifyMerkleRisk(
      '0x1234567890123456789012345678901234567890', 80, 1, [leaves[0], layer1[1]], root
    );
    expect(validHigh).to.equal(true);
    expect(compliantHigh).to.equal(false);

    // 篡改：把分数改成 21，leaf 不再在树中，同一条 proof 必须失效。
    const [validTampered] = await complianceEngine.verifyMerkleRisk(
      owner.address, 21, 1, [leaves[1], layer1[1]], root
    );
    expect(validTampered).to.equal(false);
  });

  it('keeps view behavior and history through UUPS upgrades', async function () {
    const { complianceEngine, owner } = await deployFidesOriginFixture();
    await complianceEngine.checkAddressCompliance(owner.address);
    const before = await complianceEngine.getCheckHistoryLength();
    const Implementation = await getComplianceEngineFactory();
    const next = await Implementation.deploy();
    const proposal = await complianceEngine.proposeUpgrade(next.target);
    await proposal.wait();
    await ethers.provider.send('evm_increaseTime', [2 * 24 * 60 * 60 + 1]);
    await ethers.provider.send('evm_mine');
    await complianceEngine.upgradeToAndCall(next.target, '0x');
    expect(await complianceEngine.getCheckHistoryLength()).to.equal(before);
    // [AUDIT 2026-12-07 P1] getWalletPolicy 返回的是 struct，to.not.be.null 对任何非空对象都
    // 成立，即使每个字段都被清零也照样通过。现改为逐字段断言。
    const walletPolicy = await complianceEngine.getWalletPolicy(ethers.ZeroAddress);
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
    expect(await readImplementationAddress(ethers.provider, await complianceEngine.getAddress()))
      .to.equal(await next.getAddress());
  });

  it('preserves address-check counters, history and reasons through the library', async function () {
    const { complianceEngine, riskRegistry, owner, operator } = await deployFidesOriginFixture();
    const lowRisk = await complianceEngine.checkAddressCompliance.staticCall(owner.address);
    expect(lowRisk.isCompliant).to.equal(true);
    expect(lowRisk.reason).to.equal('Low risk');
    await expect(complianceEngine.checkAddressCompliance(owner.address))
      .to.emit(complianceEngine, 'ComplianceCheckPerformed');
    expect(await complianceEngine.totalChecks()).to.equal(1);
    expect(await complianceEngine.addressCheckCount(owner.address)).to.equal(1);
    expect((await complianceEngine.getCheckRecord(0)).reason).to.equal('Low risk');

    await riskRegistry.updateRiskProfile(operator.address, 95, 4, [], false);
    const highRisk = await complianceEngine.checkAddressCompliance.staticCall(operator.address);
    expect(highRisk.isCompliant).to.equal(false);
    expect(highRisk.reason).to.equal('Critical');
    await complianceEngine.checkAddressCompliance(operator.address);
    expect(await complianceEngine.totalChecks()).to.equal(2);
    expect(await complianceEngine.addressCheckCount(operator.address)).to.equal(1);
    expect((await complianceEngine.getCheckRecord(1)).reason).to.equal('Critical');
  });

  it('decodes responses without changing score caps or sanctioned addresses', async function () {
    const Handler = await ethers.getContractFactory('RiskOracleResponse');
    const handler = await Handler.deploy();
    const coder = ethers.AbiCoder.defaultAbiCoder();
    const processResponse = handler.getFunction('process(uint8,bytes)');
    const scoring = await processResponse(2, coder.encode(['uint256'], [1000]));
    expect(scoring.kind).to.equal(1);
    expect(scoring.score).to.equal(255);

    const transaction = await processResponse(3, coder.encode(['uint256', 'bool'], [80, true]));
    expect(transaction.kind).to.equal(3);
    expect(transaction.score).to.equal(80);
    expect(transaction.sanctioned).to.equal(true);

    const accounts = [ethers.Wallet.createRandom().address, ethers.Wallet.createRandom().address];
    const sanctions = await processResponse(1, coder.encode(['address[]'], [accounts]));
    expect(sanctions.kind).to.equal(2);
    expect(sanctions.accounts).to.deep.equal(accounts);
    expect((await processResponse(1, '0x')).kind).to.equal(0);

    const truncated = coder.encode(['address[]'], [accounts]).slice(0, -64);
    expect((await processResponse(1, truncated)).kind).to.equal(0);
    const invalidHighBits = coder.encode(['uint256', 'uint256', 'uint256'], [32, 1, 2n ** 160n]);
    expect((await processResponse(1, invalidHighBits)).kind).to.equal(0);
    const excessiveLength = coder.encode(['uint256', 'uint256'], [32, 10001]);
    expect((await processResponse(1, excessiveLength)).kind).to.equal(0);
    const invalidOffset = coder.encode(['uint256', 'uint256'], [64, 0]);
    expect((await processResponse(1, invalidOffset)).kind).to.equal(0);
    expect((await processResponse(2, '0x')).kind).to.equal(0);
    expect((await processResponse(3, coder.encode(['uint256'], [1]))).kind).to.equal(0);
    expect((await processResponse(255, '0x')).kind).to.equal(0);
  });

  it('retains the original empty request ledger interface', async function () {
    const { riskOracle } = await deployFidesOriginFixture();
    expect(await riskOracle.requestCount()).to.equal(0);
    expect(await riskOracle.deferredCount()).to.equal(0);
    expect(await riskOracle.getAllRequestIdsLength()).to.equal(0);
    expect(await riskOracle.lastRequestId()).to.equal(ethers.ZeroHash);
  });
});
