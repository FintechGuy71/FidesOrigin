'use strict';

const assert = require('node:assert/strict');
const { ethers } = require('ethers');
const { StandardMerkleTree } = require('@openzeppelin/merkle-tree');
const { reconcile } = require('../scripts/lib/fact-mirror-reconciliation.cjs');

const encode = (types, values) =>
  ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(types, values));
const fields = (input) =>
  input.split(',').map((field) => {
    const [type, name] = field.split(' ');
    return { type, name };
  });
const factTypes = {
  Fact: fields(
    'bytes32 channelId,uint64 epoch,uint64 nonce,uint64 version,uint64 sourceBlock,' +
      'bytes32 sourceBlockHash,bytes32 root,bytes32 manifestHash,uint64 observedAt,uint64 expiresAt'
  ),
};
const tree = (...ids) =>
  StandardMerkleTree.of(
    ids.map((id) => [ethers.toBeHex(id, 20), 80, 3]),
    ['address', 'uint256', 'uint8']
  );
const mined = async (tx) => (await tx).wait();

describe('PilotFactMirror / isolated 31338 → 31337 receipt reconciliation', function () {
  let source, target, registry, mirror, guardian, finalizer, reviewer, witnesses, relay;
  const policyHash = ethers.id('local comparison only');
  let lane, hre;
  before(async function () {
    // Build the fixture without importing the project deployment config or selecting an RPC.
    const { createHardhatRuntimeEnvironment } = await import('hardhat/hre');
    const { default: ethersPlugin } = await import('@nomicfoundation/hardhat-ethers');
    hre = await createHardhatRuntimeEnvironment({
      plugins: [ethersPlugin],
      networks: {
        origin: { type: 'edr-simulated', chainId: 31338 },
        destination: { type: 'edr-simulated', chainId: 31337 },
      },
    });
  });
  beforeEach(async function () {
    source = await hre.network.create('origin');
    target = await hre.network.create('destination');
    for (const [chain, id] of [
      [source, 31338n],
      [target, 31337n],
    ]) {
      assert.equal(chain.networkConfig.type, 'edr-simulated');
      assert.ok(!chain.networkConfig.forking?.enabled);
      assert.equal((await chain.ethers.provider.getNetwork()).chainId, id);
    }
    const publisher = (await source.ethers.getSigners())[10];
    let governor;
    [governor, guardian, finalizer, reviewer, relay, ...witnesses] =
      await target.ethers.getSigners();
    witnesses = witnesses.slice(0, 3);
    registry = await source.ethers.deployContract('MerkleRiskRegistry', [tree(1).root], publisher);
    mirror = await target.ethers.deployContract('PilotFactMirror', [guardian.address], governor);
    await registry.waitForDeployment();
    await mirror.waitForDeployment();
    lane = await configure('registry');
  });
  afterEach(async function () {
    try {
      await target?.close();
    } finally {
      await source?.close();
    }
  });

  async function configure(label) {
    const channel = {
      sourceChain: 31338,
      targetChain: 31337,
      sourceSender: registry.target,
      targetRegistry: mirror.target,
      dataDomain: ethers.id(label),
    };
    const id = encode(
      ['uint256', 'uint256', 'address', 'address', 'bytes32'],
      Object.values(channel)
    );
    await mined(
      mirror.configure(
        channel,
        finalizer.address,
        reviewer.address,
        witnesses.map((w) => w.address),
        policyHash
      )
    );
    return { channel, id };
  }

  async function publish(members, depth = 2) {
    const receipt = await mined(registry.updateMerkleRoot(members.root));
    const block = await source.ethers.provider.getBlock(receipt.blockNumber);
    const version = await registry.historyIndex();
    if (depth) await source.ethers.provider.send('hardhat_mine', [ethers.toQuantity(depth)]);
    return { receipt, block, version, members };
  }

  async function attest(publication, nonce, route = lane, overrides = {}) {
    const { receipt, block, version, members } = publication;
    const finalizedAt = (await source.ethers.provider.getBlock('latest')).timestamp;
    const destinationTime = (await target.ethers.provider.getBlock('latest')).timestamp;
    if (destinationTime < finalizedAt) {
      await target.ethers.provider.send('evm_mine', [finalizedAt]);
    }
    const fact = {
      channelId: route.id,
      epoch: await mirror.epoch(route.id),
      nonce,
      version,
      sourceBlock: block.number,
      sourceBlockHash: block.hash,
      root: members.root,
      manifestHash: encode(
        ['bytes32', 'bytes32', 'bytes32', 'uint256'],
        [route.id, block.hash, receipt.hash, receipt.logs[0].index]
      ),
      observedAt: block.timestamp,
      expiresAt: block.timestamp + 600,
      ...overrides,
    };
    const domain = {
      name: 'FidesOrigin Fact Mirror',
      version: '1',
      chainId: 31337,
      verifyingContract: mirror.target,
    };
    const factHash = ethers.TypedDataEncoder.hash(domain, factTypes, fact);
    const proof = {
      finalizedAt,
      finalitySignature: await finalizer.signTypedData(
        domain,
        { Finality: fields('bytes32 factHash,uint64 finalizedAt') },
        { factHash, finalizedAt }
      ),
      reviewSignature: await reviewer.signTypedData(
        domain,
        { LocalReview: fields('bytes32 factHash,bytes32 policyHash') },
        { factHash, policyHash }
      ),
      signatures: await Promise.all(
        witnesses.slice(0, 2).map((w) => w.signTypedData(domain, factTypes, fact))
      ),
    };
    return [fact, proof];
  }

  const submit = (envelope) => mined(mirror.connect(relay).submit(...envelope));

  async function inspect(publication, receipt, route = lane, overrides = {}) {
    const at =
      overrides.at ??
      Math.max(
        ...(await Promise.all(
          [source, target].map(
            async (chain) => (await chain.ethers.provider.getBlock('latest')).timestamp
          )
        ))
      );
    const result = await reconcile({
      sourceNetwork: source,
      targetNetwork: target,
      registry: registry.connect(source.ethers.provider),
      mirror: mirror.connect(target.ethers.provider),
      channel: route.channel,
      policyHash,
      sourceTx: publication.receipt.hash,
      targetTx: receipt.hash,
      targetBlockHash: receipt.blockHash,
      at,
      ...overrides,
    });
    assert.equal(result.transactionAuthorized, false);
    return result;
  }

  it('checks both canonical receipts, policy and source version without writing either chain', async function () {
    const publication = await publish(tree(1, 2));
    const receipt = await submit(await attest(publication, 1));
    const heights = async () =>
      Promise.all([source, target].map((chain) => chain.ethers.provider.getBlockNumber()));
    const before = await heights();
    const result = await inspect(publication, receipt);
    assert.equal(result.status, 'consistent');
    assert.equal(result.sourceBlock, publication.block.number);
    assert.equal(result.targetBlock, receipt.blockNumber);
    assert.equal(result.root, publication.members.root);
    assert.equal(
      (await inspect(publication, receipt, lane, { policyHash: ethers.id('different') })).status,
      'policy-mismatch'
    );
    assert.deepEqual(await heights(), before);
  });

  async function publishTogether(members, extraTransactions) {
    const provider = source.ethers.provider;
    const before = await registry.historyIndex();
    const nonce = await provider.getTransactionCount(registry.runner.address);
    const hashes = [];
    const first = (options) => registry.updateMerkleRoot(members.root, options);
    await provider.send('evm_setAutomine', [false]);
    try {
      for (const send of [first, ...extraTransactions]) {
        const tx = await send({ nonce: nonce + hashes.length, gasLimit: 500000n });
        hashes.push(tx.hash);
      }
      await provider.send('evm_mine', []);
    } finally {
      await provider.send('evm_setAutomine', [true]);
    }
    const block = await provider.getBlock('latest');
    assert.deepEqual([...block.transactions], hashes);
    const version = await registry.historyIndex();
    assert.equal(await registry.merkleRoot(), members.root);
    await provider.send('hardhat_mine', ['0x2']);
    const receipt = await provider.getTransactionReceipt(hashes[0]);
    return { receipt, block, version, members, before };
  }

  it('rejects the first of three updates attributed to the final version in the same block', async function () {
    const members = tree(2, 3);
    const misattributed = await publishTogether(members, [
      (options) => registry.updateMerkleRoot(tree(3, 4).root, options),
      (options) => registry.updateMerkleRoot(members.root, options),
    ]);
    assert.equal(misattributed.version, misattributed.before + 3n);
    const accepted = await submit(await attest(misattributed, 1));
    assert.equal((await inspect(misattributed, accepted)).status, 'source-evidence-mismatch');
  });

  it('permits unrelated transactions alongside a single source update', async function () {
    const publication = await publishTogether(tree(2, 3), [
      (options) =>
        registry.runner.sendTransaction({ ...options, to: registry.runner.address, value: 0n }),
    ]);
    assert.equal(publication.version, publication.before + 1n);
    const accepted = await submit(await attest(publication, 1));
    assert.equal((await inspect(publication, accepted)).status, 'consistent');
  });

  it('rejects gaps, accepts a replay once and refuses stale membership until removal propagates', async function () {
    const before = await publish(tree(1, 2));
    const first = await attest(before, 1);
    const after = await publish(tree(2, 3));
    const second = await attest(after, 2);
    await assert.rejects(submit(second), /SequenceGap/);
    assert.equal(await mirror.lastNonce(lane.id), 0n);
    const original = await submit(first);
    const duplicate = await submit(first);
    assert.equal(duplicate.status, 1);
    assert.equal(duplicate.logs.length, 0);
    assert.equal(await mirror.lastNonce(lane.id), 1n);
    const evidence = [
      lane.id,
      before.members.leafHash(before.members.at(0)),
      before.members.getProof(0),
    ];
    assert.equal(await mirror.verify(...evidence), true);
    assert.equal((await inspect(before, original)).status, 'source-ahead');
    const applied = await submit(second);
    assert.equal(await mirror.verify(...evidence), false);
    assert.equal((await inspect(after, applied)).status, 'consistent');
    assert.equal((await inspect(after, await submit(second))).status, 'target-evidence-mismatch');
    assert.equal((await inspect(before, applied)).status, 'source-evidence-mismatch');
    assert.equal((await inspect(after, original)).status, 'target-evidence-mismatch');
    const resumed = await publish(before.members);
    const removedAgain = await publish(after.members);
    assert.equal(await registry.merkleRoot(), after.members.root);
    assert.equal((await inspect(after, applied)).status, 'source-ahead');
    await submit(await attest(resumed, 3));
    const current = await submit(await attest(removedAgain, 4));
    assert.equal((await inspect(removedAgain, current)).status, 'consistent');
  });

  it('detects an orphaned source block and isolates pause and recovery by channel', async function () {
    const sibling = await configure('independent');
    const base = await publish(tree(1, 2));
    await submit(await attest(base, 1));
    await submit(await attest(base, 1, sibling));
    const snapshot = await source.ethers.provider.send('evm_snapshot', []);
    const orphan = await publish(tree(2, 3));
    const accepted = await submit(await attest(orphan, 2));
    assert.equal((await inspect(orphan, accepted)).status, 'consistent');
    assert.ok(await source.ethers.provider.send('evm_revert', [snapshot]));
    const replacement = await publish(tree(2, 4));
    assert.equal(orphan.block.number, replacement.block.number);
    assert.notEqual(orphan.block.hash, replacement.block.hash);
    assert.equal(await source.ethers.provider.getTransactionReceipt(orphan.receipt.hash), null);
    assert.equal((await mirror.current(lane.id)).root, orphan.members.root);
    assert.equal((await inspect(orphan, accepted)).status, 'source-reorg');
    await assert.rejects(submit(await attest(replacement, 2)), /ConflictingReplay/);
    await assert.rejects(submit(await attest(replacement, 3)), /InvalidFact/);
    const unaffected = await submit(await attest(replacement, 2, sibling));
    await mined(mirror.connect(guardian).pause(lane.id));
    assert.equal((await inspect(orphan, accepted)).status, 'mirror-paused');
    assert.equal((await inspect(replacement, unaffected, sibling)).status, 'consistent');
    assert.equal(
      (await inspect(replacement, accepted, sibling)).status,
      'target-evidence-mismatch'
    );
    const fresh = await publish(tree(2, 5));
    const oldEpoch = await attest(fresh, 3);
    await configure('registry');
    assert.equal(await mirror.epoch(lane.id), 2n);
    assert.equal(await mirror.lastNonce(lane.id), 2n);
    await assert.rejects(submit(oldEpoch), /InvalidChannel/);
    await assert.rejects(mirror.current(lane.id), /Unavailable/);
    const recovered = await submit(await attest(fresh, 3));
    assert.equal((await inspect(fresh, recovered)).status, 'consistent');
    assert.equal(await mirror.epoch(sibling.id), 1n);
    assert.equal(
      (await inspect(fresh, await submit(await attest(fresh, 3, sibling)), sibling)).status,
      'consistent'
    );
  });

  it('stops on a paused or stalled source and fills an expired gap only as history', async function () {
    const first = await publish(tree(1, 2));
    const live = await submit(await attest(first, 1));
    await mined(registry.pause());
    assert.equal((await inspect(first, live)).status, 'source-paused');
    await mined(registry.unpause());
    const head = (await source.ethers.provider.getBlock('latest')).timestamp;
    await target.ethers.provider.send('evm_mine', [head + 121]);
    assert.equal((await mirror.current(lane.id)).nonce, 1n);
    assert.equal((await inspect(first, live)).status, 'stale-head');
    await source.ethers.provider.send('evm_mine', [head + 121]);
    assert.equal((await inspect(first, live)).status, 'consistent');
    const missed = await publish(tree(2, 3));
    const delayed = await attest(missed, 2);
    const until = delayed[0].expiresAt;
    for (const chain of [source, target]) await chain.ethers.provider.send('evm_mine', [until]);
    assert.equal((await inspect(first, live)).status, 'unavailable');
    await assert.rejects(submit(delayed), /InvalidFact/);
    const latest = await publish(tree(2, 4));
    const fresh = await attest(latest, 3);
    await assert.rejects(submit(fresh), /SequenceGap/);
    const historical = await mined(mirror.connect(relay).recoverExpired(...delayed));
    assert.equal(mirror.interface.parseLog(historical.logs[0]).args.active, false);
    assert.equal(await mirror.lastNonce(lane.id), 2n);
    assert.equal((await inspect(missed, historical)).status, 'unavailable');
    await assert.rejects(mirror.current(lane.id), /Unavailable/);
    assert.equal((await inspect(latest, await submit(fresh))).status, 'consistent');
  });

  it('demands new evidence if the same transaction is mined again after a target reorg', async function () {
    const first = await publish(tree(2, 3));
    const envelope = await attest(first, 1);
    const snapshot = await target.ethers.provider.send('evm_snapshot', []);
    const send = () =>
      mined(
        mirror.connect(relay).submit(...envelope, {
          type: 0,
          gasPrice: 10000000000n,
          gasLimit: 800000,
        })
      );
    const original = await send();
    assert.equal((await inspect(first, original)).status, 'consistent');
    assert.ok(await target.ethers.provider.send('evm_revert', [snapshot]));
    assert.equal((await inspect(first, original)).status, 'unavailable');
    await target.ethers.provider.send('evm_mine', []);
    const replayed = await send();
    assert.equal(original.hash, replayed.hash);
    assert.notEqual(original.blockHash, replayed.blockHash);
    assert.equal((await inspect(first, original)).status, 'target-evidence-mismatch');
    assert.equal((await inspect(first, replayed)).status, 'consistent');
  });

  it('refuses premature finality or a different manifest even after valid quorum signatures', async function () {
    const premature = await publish(tree(2, 3), 0);
    const tooSoon = await submit(await attest(premature, 1));
    assert.equal((await inspect(premature, tooSoon)).status, 'insufficient-depth');
    await source.ethers.provider.send('hardhat_mine', ['0x2']);
    assert.equal((await inspect(premature, tooSoon)).status, 'premature-finality');
    const altered = await publish(tree(3, 4));
    const signed = await submit(
      await attest(altered, 2, lane, { manifestHash: ethers.id('unrelated') })
    );
    assert.equal((await inspect(altered, signed)).status, 'source-evidence-mismatch');
    const repaired = await publish(tree(4, 5));
    const live = await submit(await attest(repaired, 3));
    assert.equal((await inspect(repaired, live)).status, 'consistent');
  });

  it('refuses unpinned EDR connections, signer-backed readers, swapped chains or an absent clock', async function () {
    const publication = await publish(tree(1, 2));
    const receipt = await submit(await attest(publication, 1));
    for (const overrides of [
      { sourceNetwork: target },
      { targetNetwork: undefined },
      { registry },
      { mirror },
      { channel: { ...lane.channel, sourceChain: 31337 } },
      { channel: { ...lane.channel, sourceSender: ethers.ZeroAddress } },
    ])
      assert.equal(
        (await inspect(publication, receipt, lane, overrides)).status,
        'channel-mismatch'
      );
    assert.equal(
      (await inspect(publication, receipt, lane, { at: undefined })).status,
      'stale-head'
    );
    assert.equal((await inspect(publication, receipt, lane, { at: 0 })).status, 'stale-head');
    assert.equal(
      (await inspect(publication, receipt, lane, { targetBlockHash: undefined })).status,
      'target-evidence-mismatch'
    );
  });

  it('refuses a live-looking mirror when both heads stall or the origin has disconnected', async function () {
    const publication = await publish(tree(1, 2));
    const receipt = await submit(await attest(publication, 1));
    const at = (await target.ethers.provider.getBlock('latest')).timestamp;
    assert.equal(
      (await inspect(publication, receipt, lane, { at: at + 121 })).status,
      'stale-head'
    );
    await source.close();
    try {
      assert.equal((await mirror.current(lane.id)).nonce, 1n);
      assert.equal((await inspect(publication, receipt, lane, { at })).status, 'unavailable');
    } finally {
      source = undefined;
    }
  });
});
