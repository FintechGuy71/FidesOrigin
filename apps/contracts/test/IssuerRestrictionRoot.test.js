require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');

describe('IssuerRestrictionRoot', function () {
  const publisher = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
  const firstRoot = ethers.sha256(ethers.toUtf8Bytes('first snapshot'));
  let signer, outsider, saved, factory, expires;

  beforeEach(async function () {
    if (
      network.type !== 'edr-simulated' ||
      network.name !== 'hardhat' ||
      network.forking?.enabled ||
      (await ethers.provider.getNetwork()).chainId !== 31337n
    )
      throw new Error('Isolated EDR required');
    saved = await ethers.provider.send('evm_snapshot', []);
    await ethers.provider.send('hardhat_setBalance', [publisher, '0xde0b6b3a7640000']);
    signer = await ethers.getImpersonatedSigner(publisher);
    [outsider] = await ethers.getSigners();
    factory = await ethers.getContractFactory('IssuerRestrictionRoot', signer);
    expires = (await time.latest()) + 3600;
  });

  afterEach(async function () {
    if (signer) await ethers.provider.send('hardhat_stopImpersonatingAccount', [publisher]);
    if (saved) await ethers.provider.send('evm_revert', [saved]);
  });

  it('uses the same fixed publisher for deployment and subsequent snapshots', async function () {
    await expect(
      factory.connect(outsider).deploy(firstRoot, 100, expires, 2)
    ).to.be.revertedWithCustomError(factory, 'Unauthorized');
    const registry = await factory.deploy(firstRoot, 100, expires, 2);
    expect(await registry.PUBLISHER()).to.equal(publisher);
    await expect(
      registry.connect(outsider).publish(ethers.ZeroHash, 101, expires, 0)
    ).to.be.revertedWithCustomError(registry, 'Unauthorized');
    expect(await registry.snapshot()).to.deep.equal([firstRoot, 100n, BigInt(expires), 2n]);
  });

  it('refuses stale or replayed blocks, inconsistent empty sets, and invalid lifetimes', async function () {
    await expect(factory.deploy(firstRoot, 0, expires, 1)).to.be.revertedWithCustomError(
      factory,
      'InvalidSnapshot'
    );
    const registry = await factory.deploy(firstRoot, 100, expires, 2);
    for (const args of [
      [firstRoot, 99, expires, 2],
      [firstRoot, 100, expires, 2],
      [ethers.ZeroHash, 101, expires, 1],
      [firstRoot, 101, expires, 0],
      [firstRoot, 101, await time.latest(), 2],
      [firstRoot, 101, expires + 36 * 3600, 2],
    ]) {
      await expect(registry.publish(...args)).to.be.revertedWithCustomError(
        registry,
        'InvalidSnapshot'
      );
    }
    const next = (await time.latest()) + 10;
    const limit = next + 36 * 3600;
    await time.setNextBlockTimestamp(next);
    await expect(registry.publish(firstRoot, 101, limit, 2))
      .to.emit(registry, 'Published')
      .withArgs(firstRoot, 101, limit, 2);
    expect(await registry.snapshot()).to.deep.equal([firstRoot, 101n, BigInt(limit), 2n]);
  });

  // Fixed SHA-256 cross-language vectors. Leaves A and B use USDC, C uses USDT.
  // The third leaf moves up without a sibling before meeting the AB branch.
  const usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
  const usdt = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const account = '0x' + '01'.repeat(20);
  const tx = '0x' + '11'.repeat(32);
  const [leafA, leafB, leafC, branchAB, root] = [
    '424ef9208d9a5a6116eaf7c85f0cd987ed93c98323f676a835820f57b4c6b83c',
    'aac4d02d27928e005f3f1fbeb864b4cb27206afc3bde152441d77afcc8691b95',
    'a62726a10adc6b507940af63870eda059e0f21455349112060aec391e6f65dca',
    'c7c2a1a07f0f0440781a2e8cc78df16e107e3b1ed222a6e3ebdd8e6673bdeca1',
    '376bfd0af7caba86211b1810a6f5288ebac6e63ebca32b280efc382921cc1f64',
  ].map((hex) => '0x' + hex);

  it('verifies an asset, address and log against the active root, including promoted odd leaves', async function () {
    const registry = await factory.deploy(root, 100, expires, 3);
    expect(await registry.verify(usdc, account, tx, 1, [leafB, leafC])).to.equal(true);
    expect(
      await registry.verify(usdt, '0x' + '03'.repeat(20), '0x' + '33'.repeat(32), 0x10203040, [
        branchAB,
      ])
    ).to.equal(true);
    for (const args of [
      [usdt, account, tx, 1, [leafB, leafC]],
      [publisher, account, tx, 1, [leafB, leafC]],
      [usdc, publisher, tx, 1, [leafB, leafC]],
      [usdc, account, ethers.ZeroHash, 1, [leafB, leafC]],
      [usdc, account, tx, 2, [leafB, leafC]],
      [usdc, account, tx, 1, [leafC, leafB]],
      [usdc, account, tx, 1, [leafB, leafC, ethers.ZeroHash]],
      [usdc, account, tx, 1, []],
    ]) {
      expect(await registry.verify(...args)).to.equal(false);
    }
    await registry.publish(leafA, 101, expires, 1);
    expect(await registry.verify(usdc, account, tx, 1, [leafB, leafC])).to.equal(false);
    expect(await registry.verify(usdc, account, tx, 1, [])).to.equal(true);
    await registry.publish(ethers.ZeroHash, 102, expires, 0);
    expect(await registry.verify(usdc, account, tx, 1, [])).to.equal(false);
  });

  it('expires at the exact deadline and leaves the last snapshot available for auditing', async function () {
    const registry = await factory.deploy(leafA, 100, expires, 1);
    await time.increaseTo(expires - 1);
    expect(await registry.verify(usdc, account, tx, 1, [])).to.equal(true);
    await time.increaseTo(expires);
    expect(await registry.verify(usdc, account, tx, 1, [])).to.equal(false);
    expect(await registry.snapshot()).to.deep.equal([leafA, 100n, BigInt(expires), 1n]);
    await registry.publish(leafA, 101, expires + 3600, 1);
    expect(await registry.verify(usdc, account, tx, 1, [])).to.equal(true);
  });

  it('rejects payments and exposes no arbitrary call path', async function () {
    const registry = await factory.deploy(leafA, 100, expires, 1);
    await expect(outsider.sendTransaction({ to: registry.target, value: 1n })).to.revert(ethers);
    await expect(signer.sendTransaction({ to: registry.target, data: '0x12345678' })).to.revert(
      ethers
    );
    await expect(registry.publish(leafA, 101, expires, 1, { value: 1n })).to.revert(ethers);
  });
});
