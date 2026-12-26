require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');
const { history, previous, current } = require('./fixtures/issuer-lifecycle.json');

// Offline public evidence. The only signing account is impersonated inside isolated EDR.
const publisher = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
const usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const hex = (s) => '0x' + s;
const hour = 3600;
const check = (registry, event, proof) =>
  registry.verify(usdc, event.address, hex(event.tx), event.idx, proof.map(hex));

describe('IssuerRestrictionRoot public evidence replay', function () {
  let saved, signer, factory;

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
    factory = await ethers.getContractFactory('IssuerRestrictionRoot', signer);
  });

  afterEach(async function () {
    if (signer) await ethers.provider.send('hardhat_stopImpersonatingAccount', [publisher]);
    if (saved) await ethers.provider.send('evm_revert', [saved]);
  });

  it('adds and removes a historical USDC restriction while preserving the other member', async function () {
    // Two real mainnet accounts at historical heights, replayed as a closed cohort.
    // These three cohort roots were never published to the public registry.
    const { before, restricted, released } = history;
    expect(history.add.address).to.equal(history.remove.address);
    expect(history.add.block).to.equal(restricted.block);
    expect(history.remove.block).to.equal(released.block);
    expect([before.restricted, restricted.restricted, released.restricted]).to.deep.equal([
      false,
      true,
      false,
    ]);
    const until = (await time.latest()) + 35 * hour;
    const registry = await factory.deploy(hex(before.root), before.block, until, 1);
    const joined = () => check(registry, history.add, [before.root]);
    expect(await joined()).to.equal(false);
    await registry.publish(hex(restricted.root), restricted.block, until, 2);
    expect(await joined()).to.equal(true);
    expect(await check(registry, history.keeper, [history.leaf])).to.equal(true);
    expect(await check(registry, history.remove, [before.root])).to.equal(false);
    await registry.publish(hex(released.root), released.block, until, 1);
    expect(await joined()).to.equal(false);
    expect(await check(registry, history.keeper, [])).to.equal(true);
    await expect(
      registry.publish(hex(restricted.root), restricted.block, until, 2)
    ).to.be.revertedWithCustomError(registry, 'InvalidSnapshot');
  });

  it('rotates the 3,391-member production root and rejects old proofs after 69 additions', async function () {
    // Each fixture records the archive digest and Sepolia height for snapshot().
    // Backfilled historical events may predate the previous source block.
    expect([previous.count, current.count]).to.deep.equal([3391, 3460]);
    expect(current.add.block).to.be.lessThan(previous.block);
    const until = (await time.latest()) + 35 * hour;
    const registry = await factory.deploy(
      hex(previous.root),
      previous.block,
      until,
      previous.count
    );
    expect(await check(registry, history.keeper, previous.proof)).to.equal(true);
    expect(await check(registry, current.add, current.addProof)).to.equal(false);
    await expect(registry.publish(hex(current.root), current.block, until, current.count))
      .to.emit(registry, 'Published')
      .withArgs(hex(current.root), current.block, until, current.count);
    expect(await check(registry, current.add, current.addProof)).to.equal(true);
    expect(await check(registry, history.keeper, previous.proof)).to.equal(false);
    expect(await check(registry, history.keeper, current.proof)).to.equal(true);
    await expect(
      registry.publish(hex(previous.root), previous.block, until, previous.count)
    ).to.be.revertedWithCustomError(registry, 'InvalidSnapshot');
  });

  it('renews the same root only with a newer observation and enforces the extended expiry', async function () {
    const { add, addProof, count, nextBlock } = current;
    expect(nextBlock).to.be.greaterThan(current.block);
    const root = hex(current.root);
    const start = await time.latest();
    const expiry = start + 35 * hour;
    const registry = await factory.deploy(root, current.block, expiry, count);
    const verify = () => check(registry, add, addProof);
    // Advance isolated EDR to the writer's renewal threshold (12h left).
    await time.increaseTo(expiry - 12 * hour);
    const renewed = (await time.latest()) + 35 * hour;
    await expect(
      registry.publish(root, current.block, renewed, count)
    ).to.be.revertedWithCustomError(registry, 'InvalidSnapshot');
    await expect(registry.publish(root, nextBlock, renewed, count))
      .to.emit(registry, 'Published')
      .withArgs(root, nextBlock, renewed, count);
    expect(await registry.snapshot()).to.deep.equal([
      root,
      BigInt(nextBlock),
      BigInt(renewed),
      BigInt(count),
    ]);
    await time.increaseTo(expiry);
    expect(await verify()).to.equal(true);
    await time.increaseTo(renewed);
    expect(await verify()).to.equal(false);
    await expect(
      registry.publish(root, nextBlock, renewed + hour, count)
    ).to.be.revertedWithCustomError(registry, 'InvalidSnapshot');
  });
});
