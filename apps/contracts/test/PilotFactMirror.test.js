require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');
const { StandardMerkleTree } = require('@openzeppelin/merkle-tree');

describe('PilotFactMirror / local read-only comparison', function () {
  let governor, guardian, finalizer, reviewer, witnesses, sender, relay, outsider;
  let mirror, channel, policy, domain, tree, snapshot;
  const channelId = (c) =>
    ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(
        ['uint256', 'uint256', 'address', 'address', 'bytes32'],
        [c.sourceChain, c.targetChain, c.sourceSender, c.targetRegistry, c.dataDomain]
      )
    );
  const register = (c, keys = witnesses.map((w) => w.address)) =>
    mirror.configure(c, finalizer.address, reviewer.address, keys, policy);

  before(async function () {
    if (
      network.type !== 'edr-simulated' ||
      network.name !== 'hardhat' ||
      network.forking?.enabled ||
      (await ethers.provider.getNetwork()).chainId !== 31337n
    )
      throw new Error('Isolated EDR required');
    const signers = await ethers.getSigners();
    [governor, guardian, finalizer, reviewer, sender, relay, outsider] = signers;
    witnesses = signers.slice(7, 10);
    mirror = await ethers.deployContract('PilotFactMirror', [guardian.address], governor);
    await mirror.waitForDeployment();
    policy = ethers.id('approved local comparison policy v1');
    channel = {
      sourceChain: 11155111,
      targetChain: 31337,
      sourceSender: sender.address,
      targetRegistry: mirror.target,
      dataDomain: ethers.id('synthetic-risk-v1'),
    };
    domain = {
      name: 'FidesOrigin Fact Mirror',
      version: '1',
      chainId: 31337,
      verifyingContract: mirror.target,
    };
    tree = StandardMerkleTree.of(
      [
        [sender.address, 17, 1],
        [relay.address, 81, 3],
      ],
      ['address', 'uint256', 'uint8']
    );
  });
  beforeEach(async function () {
    snapshot = await ethers.provider.send('evm_snapshot', []);
  });
  afterEach(async function () {
    await ethers.provider.send('evm_revert', [snapshot]);
  });

  it('binds the five channel coordinates, requires role separation and never touches asset contracts', async function () {
    const id = channelId(channel);
    await expect(register(channel)).to.emit(mirror, 'ChannelConfigured').withArgs(id, 1n, policy);
    expect(await mirror.epoch(id)).to.equal(1n);
    await expect(mirror.current(id)).to.be.revertedWithCustomError(mirror, 'Unavailable');
    await expect(register({ ...channel, targetChain: 1 })).to.be.revertedWithCustomError(
      mirror,
      'InvalidChannel'
    );
    await expect(
      register({ ...channel, targetRegistry: relay.address })
    ).to.be.revertedWithCustomError(mirror, 'InvalidChannel');
    await expect(register({ ...channel, sourceChain: 31337 })).to.be.revertedWithCustomError(
      mirror,
      'InvalidChannel'
    );
    const other = { ...channel, dataDomain: ethers.id('separate') };
    await expect(
      register(other, [finalizer.address, witnesses[0].address, witnesses[1].address])
    ).to.be.revertedWithCustomError(mirror, 'InvalidAuthorities');
    await expect(
      mirror.connect(outsider).configure(
        other,
        finalizer.address,
        reviewer.address,
        witnesses.map((w) => w.address),
        policy
      )
    ).to.be.revertedWithCustomError(mirror, 'Unauthorized');
    await register(other);
    expect(await mirror.epoch(channelId(other))).to.equal(1n);
    for (const method of [
      'transfer',
      'mint',
      'withdraw',
      'release',
      'updateMerkleRoot',
      'execute',
      'approve',
    ]) {
      expect(mirror.interface.hasFunction(method)).to.equal(false);
    }
    await expect(relay.sendTransaction({ to: mirror.target, value: 1n })).to.revert(ethers);
  });

  const fields = (input) =>
    input.split(',').map((field) => {
      const [type, name] = field.split(' ');
      return { name, type };
    });
  const facts = {
    Fact: fields(
      'bytes32 channelId,uint64 epoch,uint64 nonce,uint64 version,uint64 sourceBlock,' +
        'bytes32 sourceBlockHash,bytes32 root,bytes32 manifestHash,uint64 observedAt,uint64 expiresAt'
    ),
  };
  const finality = { Finality: fields('bytes32 factHash,uint64 finalizedAt') };
  const local = { LocalReview: fields('bytes32 factHash,bytes32 policyHash') };

  async function envelope(overrides = {}, auth = {}) {
    const now = await time.latest();
    const fact = {
      channelId: channelId(channel),
      epoch: 1,
      nonce: 1,
      version: 1,
      sourceBlock: 100,
      sourceBlockHash: ethers.id('synthetic block 100'),
      root: tree.root,
      manifestHash: ethers.id('synthetic evidence 1'),
      observedAt: now - 15,
      expiresAt: now + 600,
      ...overrides,
    };
    const scope = auth.domain ?? domain;
    const factHash = ethers.TypedDataEncoder.hash(scope, facts, fact);
    const finalizedAt = auth.finalizedAt ?? now;
    return [
      fact,
      {
        finalizedAt,
        finalitySignature: await (auth.finalizer ?? finalizer).signTypedData(scope, finality, {
          factHash,
          finalizedAt,
        }),
        reviewSignature: await (auth.reviewer ?? reviewer).signTypedData(scope, local, {
          factHash,
          policyHash: auth.policy ?? policy,
        }),
        signatures: await Promise.all(
          (auth.witnesses ?? witnesses.slice(0, 2)).map((w) => w.signTypedData(scope, facts, fact))
        ),
      },
    ];
  }

  it('accepts only two distinct witnesses, an independent source checkpoint and scoped local review', async function () {
    const id = channelId(channel);
    await register(channel);
    const submit = mirror.connect(relay).submit;
    for (const [auth, reason] of [
      [{ witnesses: [witnesses[0], witnesses[0]] }, 'InvalidQuorum'],
      [{ witnesses: [witnesses[0], outsider] }, 'InvalidQuorum'],
      [{ finalizer: outsider }, 'InvalidFinality'],
      [{ reviewer: finalizer }, 'InvalidReview'],
      [{ policy: ethers.id('unapproved') }, 'InvalidReview'],
      [{ domain: { ...domain, chainId: 1 } }, 'InvalidFinality'],
      [{ domain: { ...domain, verifyingContract: sender.address } }, 'InvalidFinality'],
      [{ finalizedAt: (await time.latest()) + 300 }, 'InvalidFinality'],
    ])
      await expect(submit(...(await envelope({}, auth)))).to.be.revertedWithCustomError(
        mirror,
        reason
      );
    const [fact, proof] = await envelope();
    await expect(
      submit({ ...fact, sourceBlockHash: ethers.id('different') }, proof)
    ).to.be.revertedWithCustomError(mirror, 'InvalidFinality');
    await expect(submit(fact, proof))
      .to.emit(mirror, 'FactRecorded')
      .withArgs(id, 1n, 1n, tree.root, true);
    expect((await mirror.current(id)).root).to.equal(tree.root);
    expect(await mirror.verify(id, tree.leafHash(tree.at(0)), tree.getProof(0))).to.equal(true);
    expect(await mirror.verify(id, ethers.id('unproven'), tree.getProof(0))).to.equal(false);
  });

  it('fails on gaps, rejects conflicting history, advances once and never permits a version rollback', async function () {
    const id = channelId(channel);
    await register(channel);
    const first = await envelope();
    const second = await envelope({
      nonce: 2,
      version: 2,
      sourceBlock: 101,
      sourceBlockHash: ethers.id('block 101'),
    });
    await expect(mirror.submit(...second))
      .to.be.revertedWithCustomError(mirror, 'SequenceGap')
      .withArgs(1, 2);
    await mirror.submit(...first);
    await mirror.submit(...second);
    expect(await mirror.submit.staticCall(...first)).to.equal(false);
    expect((await (await mirror.submit(...second)).wait()).logs).to.be.empty;
    await expect(
      mirror.submit(...(await envelope({ root: ethers.id('orphan') })))
    ).to.be.revertedWithCustomError(mirror, 'ConflictingReplay');
    for (const change of [
      { nonce: 3, version: 1, sourceBlock: 102 },
      { nonce: 3, version: 3, sourceBlock: 100 },
    ])
      await expect(mirror.submit(...(await envelope(change)))).to.be.revertedWithCustomError(
        mirror,
        'InvalidFact'
      );
    expect((await mirror.current(id)).nonce).to.equal(2n);
  });

  it('recovers an expired missing record strictly as history and requires a fresh fact before use', async function () {
    const id = channelId(channel);
    await register(channel);
    const expired = await envelope();
    await expect(mirror.recoverExpired(...expired)).to.be.revertedWithCustomError(
      mirror,
      'InvalidFact'
    );
    await time.increaseTo(expired[0].expiresAt);
    await expect(mirror.submit(...expired)).to.be.revertedWithCustomError(mirror, 'InvalidFact');
    const next = await envelope({
      nonce: 2,
      version: 2,
      sourceBlock: 101,
      sourceBlockHash: ethers.id('block 101'),
    });
    await expect(mirror.submit(...next)).to.be.revertedWithCustomError(mirror, 'SequenceGap');
    await expect(mirror.recoverExpired(...expired))
      .to.emit(mirror, 'FactRecorded')
      .withArgs(id, 1n, 1n, tree.root, false);
    await expect(mirror.current(id)).to.be.revertedWithCustomError(mirror, 'Unavailable');
    await mirror.submit(...next);
    expect((await mirror.current(id)).version).to.equal(2n);
    await time.increaseTo(next[0].expiresAt);
    await expect(
      mirror.verify(id, tree.leafHash(tree.at(0)), tree.getProof(0))
    ).to.be.revertedWithCustomError(mirror, 'Unavailable');
  });

  it('isolates chains, senders and data domains and never re-enables an old fact after pause and rotation', async function () {
    const id = channelId(channel);
    await register(channel);
    const first = await envelope();
    await mirror.submit(...first);
    const siblings = [
      { ...channel, sourceChain: 2222 },
      { ...channel, sourceSender: outsider.address },
      { ...channel, dataDomain: ethers.id('second-domain') },
    ];
    for (const other of siblings) {
      await register(other);
      const otherId = channelId(other);
      await expect(
        mirror.submit({ ...first[0], channelId: otherId }, first[1])
      ).to.be.revertedWithCustomError(mirror, 'InvalidFinality');
      await mirror.submit(...(await envelope({ channelId: otherId })));
    }
    const next = {
      nonce: 2,
      version: 2,
      sourceBlock: 101,
      sourceBlockHash: ethers.id('block 101'),
    };
    const pending = await envelope(next);
    await expect(register(channel)).to.be.revertedWithCustomError(mirror, 'InvalidChannel');
    await expect(mirror.connect(outsider).pause(id)).to.be.revertedWithCustomError(
      mirror,
      'Unauthorized'
    );
    await mirror.connect(guardian).pause(id);
    await expect(mirror.submit(...pending)).to.be.revertedWithCustomError(mirror, 'Unavailable');
    await expect(mirror.current(id)).to.be.revertedWithCustomError(mirror, 'Unavailable');
    for (const other of siblings)
      expect((await mirror.current(channelId(other))).nonce).to.equal(1n);
    await expect(
      mirror.connect(guardian).configure(
        channel,
        finalizer.address,
        reviewer.address,
        witnesses.map((w) => w.address),
        policy
      )
    ).to.be.revertedWithCustomError(mirror, 'Unauthorized');
    await register(channel, [outsider.address, witnesses[1].address, witnesses[2].address]);
    expect(await mirror.epoch(id)).to.equal(2n);
    expect((await mirror.authority(id)).witnesses[0]).to.equal(outsider.address);
    expect(await mirror.lastNonce(id)).to.equal(1n);
    await expect(mirror.current(id)).to.be.revertedWithCustomError(mirror, 'Unavailable');
    await expect(mirror.submit(...pending)).to.be.revertedWithCustomError(mirror, 'InvalidChannel');
    await expect(
      mirror.submit(...(await envelope({ ...next, epoch: 2 })))
    ).to.be.revertedWithCustomError(mirror, 'InvalidQuorum');
    await mirror.submit(
      ...(await envelope({ ...next, epoch: 2 }, { witnesses: [outsider, witnesses[1]] }))
    );
    expect((await mirror.current(id)).nonce).to.equal(2n);
  });

  it('rejects impossible checkpoint changes and invalid freshness windows without consuming a nonce', async function () {
    await register(channel);
    await mirror.submit(...(await envelope()));
    const now = await time.latest();
    const next = {
      nonce: 2,
      version: 2,
      sourceBlock: 101,
      sourceBlockHash: ethers.id('block 101'),
    };
    for (const changes of [
      { sourceBlockHash: ethers.id('synthetic block 100') },
      { sourceBlockHash: ethers.ZeroHash },
      { root: ethers.ZeroHash },
      { observedAt: now + 600 },
      { expiresAt: now + 26 * 3600 + 30 },
    ])
      await expect(
        mirror.submit(...(await envelope({ ...next, ...changes })))
      ).to.be.revertedWithCustomError(mirror, 'InvalidFact');
    const [fact, proof] = await envelope(next);
    await expect(
      mirror.submit(fact, { ...proof, signatures: ['0x', proof.signatures[1]] })
    ).to.be.revertedWithCustomError(mirror, 'InvalidQuorum');
    expect(await mirror.lastNonce(channelId(channel))).to.equal(1n);
  });
});
