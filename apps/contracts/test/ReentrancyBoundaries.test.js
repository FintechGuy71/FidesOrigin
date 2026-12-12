require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');

async function deployOracleHarness(registry) {
  const Library = await ethers.getContractFactory('RiskOracleResponse');
  const library = await Library.deploy();
  await library.waitForDeployment();
  const Harness = await ethers.getContractFactory('ReentrancyOracleHarness', {
    libraries: { RiskOracleResponse: await library.getAddress() },
  });
  return Harness.deploy(registry);
}

describe('External-call reentrancy boundaries', function () {
  it('allows a malicious recipient only one batch release and one balance update', async function () {
    const [owner] = await ethers.getSigners();
    const Vault = await ethers.getContractFactory('QuarantineVault');
    const vault = await Vault.deploy();
    const Receiver = await ethers.getContractFactory('ReentrancyReleaseReceiver');
    const receiver = await Receiver.deploy(vault.target);
    const Token = await ethers.getContractFactory('ReentrantERC20');
    const token = await Token.deploy();
    const amount = ethers.parseEther('10');

    await vault.grantRole(await vault.RELEASE_ROLE(), owner.address);
    await vault.grantRole(await vault.RELEASE_ROLE(), receiver.target);
    await token.mint(owner.address, amount);
    await token.approve(vault.target, amount);
    await vault.quarantineFunds(receiver.target, token.target, amount, 'malicious recipient');
    const recordId = await vault.recordIdList(0);
    await token.setCallback(
      receiver.target,
      vault.interface.encodeFunctionData('batchReleaseFunds', [[recordId]]),
    );

    await vault.batchReleaseFunds([recordId]);
    expect(await receiver.callbackAttempts()).to.equal(1);
    expect(await token.balanceOf(receiver.target)).to.equal(amount);
    expect(await vault.totalReleased()).to.equal(1);
    expect(await vault.totalReleasedAmount()).to.equal(amount);
    expect(await vault.totalQuarantinedAmount()).to.equal(0);
    expect((await vault.getRecord(recordId)).released).to.equal(true);

    await vault.batchReleaseFunds([recordId]);
    expect(await receiver.callbackAttempts()).to.equal(1);
    expect(await vault.totalReleased()).to.equal(1);
    expect(await token.balanceOf(receiver.target)).to.equal(amount);
  });

  it('blocks a callback token from re-entering the deposit path', async function () {
    const [, victim] = await ethers.getSigners();
    const Vault = await ethers.getContractFactory('QuarantineVault');
    const vault = await Vault.deploy();
    const Attacker = await ethers.getContractFactory('ReentrancyAttacker');
    const attacker = await Attacker.deploy(vault.target);
    const token = await ethers.getContractAt('ReentrantERC20', await attacker.token());
    const amount = ethers.parseEther('10');

    // 内层 deposit 由 token 合约发起，因此 token 自身必须持有 QUARANTINE_ROLE，
    // 否则会被角色检查先拦下，测不到 nonReentrant。
    await vault.grantRole(await vault.QUARANTINE_ROLE(), attacker.target);
    await vault.grantRole(await vault.QUARANTINE_ROLE(), token.target);

    await attacker.attack(victim.address, amount);

    // 回调确实发生过一次，且被 nonReentrant 拒绝
    expect(await attacker.attackCount()).to.equal(1);
    expect(await token.lastCallbackSuccess()).to.equal(false);
    // 外层只产生一条记录，金额与余额都只记一次
    expect(await vault.totalQuarantined()).to.equal(1);
    expect(await vault.totalQuarantinedAmount()).to.equal(amount);
    expect(await token.balanceOf(vault.target)).to.equal(amount);
    const record = await vault.getRecord(await attacker.lastRecordId());
    expect(record.originalOwner).to.equal(victim.address);
    expect(record.amount).to.equal(amount);
    expect(record.released).to.equal(false);
  });

  it('blocks a registry from re-entering oracle response submission', async function () {
    const [owner, account] = await ethers.getSigners();
    const Registry = await ethers.getContractFactory('ReentrancyOracleRegistry');
    const registry = await Registry.deploy();
    const oracle = await deployOracleHarness(registry.target);
    await registry.setOracle(oracle.target);
    await oracle.addAuthorizedOracle(registry.target);
    await registry.stakeOracle({ value: ethers.parseEther('1') });
    await oracle.stake({ value: ethers.parseEther('1') });
    await ethers.provider.send('evm_increaseTime', [86401]);
    await ethers.provider.send('evm_mine');
    const deadline = (await ethers.provider.getBlock('latest')).timestamp + 3600;
    await registry.setDeadline(deadline);

    await oracle.submitOracleResponse(account.address, 75, 2, false, deadline);
    expect(await registry.attempts()).to.equal(1);
    expect(await registry.lastError()).to.equal('ReentrancyGuard: reentrant call');
    expect(await oracle.confirmedUpdates(account.address)).to.equal(true);
    expect(await oracle.lastUpdateTime(account.address)).to.be.greaterThan(0);
  });

  it('consumes each queued risk update once when the registry calls back', async function () {
    const [, account] = await ethers.getSigners();
    const Registry = await ethers.getContractFactory('ReentrancyOracleRegistry');
    const registry = await Registry.deploy();
    const oracle = await deployOracleHarness(registry.target);
    await registry.setOracle(oracle.target);
    await oracle.grantRole(await oracle.OPERATOR_ROLE(), registry.target);
    await oracle.seed(account.address);
    expect((await oracle.rawQueueState()).map(value => value.toString()))
      .to.deep.equal(['0', '1', '100', '10']);

    await oracle.processPendingQueue();
    expect(await registry.attempts()).to.equal(1);
    expect(await registry.lastError()).to.equal('ReentrancyGuard: reentrant call');
    expect(await oracle.queueHead()).to.equal(1);
    expect(await oracle.queueCount()).to.equal(0);
  });
});
