'use strict';

const { ethers } = require('ethers');

const digest = (types, values) =>
  ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(types, values));
const result = (status, fields = {}) => ({ status, ...fields, transactionAuthorized: false });

// Direct calls to the two local contracts only. A successful replay has no FactRecorded.
async function eventAt(contract, hash, name) {
  const provider = contract.runner;
  const receipt = await provider.getTransactionReceipt(hash);
  if (receipt?.status !== 1 || receipt.hash !== hash || receipt.to !== contract.target) return null;
  const block = await provider.getBlock(receipt.blockNumber);
  if (!block || block.hash !== receipt.blockHash) return null;
  const topic = contract.interface.getEvent(name).topicHash;
  const events = receipt.logs.filter(
    (log) => log.address === contract.target && log.topics[0] === topic
  );
  if (events.length !== 1 || events[0].removed) return null;
  const log = events[0];
  return { block, index: log.index, args: contract.interface.parseLog(log).args };
}

function isolated(network, runner, chainId) {
  const config = network?.networkConfig;
  return (
    config?.type === 'edr-simulated' &&
    !config.forking?.enabled &&
    config.chainId === chainId &&
    network.ethers.provider === runner
  );
}

// Local pilot only. Call with provider-connected contracts and independent channel/policy pins.
async function reconcile({
  sourceNetwork,
  targetNetwork,
  registry,
  mirror,
  channel,
  policyHash,
  sourceTx,
  targetTx,
  targetBlockHash,
  at,
}) {
  try {
    const source = registry.runner;
    const target = mirror.runner;
    if (
      !isolated(sourceNetwork, source, 31338) ||
      !isolated(targetNetwork, target, 31337) ||
      channel.sourceChain !== 31338 ||
      channel.targetChain !== 31337 ||
      channel.sourceSender !== registry.target ||
      channel.targetRegistry !== mirror.target ||
      (await source.getNetwork()).chainId !== 31338n ||
      (await target.getNetwork()).chainId !== 31337n
    )
      return result('channel-mismatch');
    const id = digest([mirror.interface.getFunction('configure').inputs[0]], [channel]);
    const sourceHead = await source.getBlock('latest');
    const targetHead = await target.getBlock('latest');
    if (
      !Number.isSafeInteger(at) ||
      [sourceHead, targetHead].some((head) => at < head.timestamp || at - head.timestamp > 120)
    )
      return result('stale-head');
    const read = { blockTag: targetHead.number };
    const latest = { blockTag: sourceHead.number };
    if (await registry.paused(latest)) return result('source-paused');
    if ((await mirror.authority(id, read)).policyHash !== policyHash)
      return result('policy-mismatch');
    if (await mirror.paused(id, read)) return result('mirror-paused');
    const fact = await mirror.current(id, read);
    if (BigInt(at) >= fact.expiresAt) return result('unavailable');
    const checkpoint = await source.getBlock(fact.sourceBlock);
    if (!checkpoint) return result('unavailable');
    if (checkpoint.hash !== fact.sourceBlockHash) return result('source-reorg');
    if (sourceHead.number < checkpoint.number + 2) return result('insufficient-depth');
    const update = await eventAt(registry, sourceTx, 'MerkleRootUpdated');
    if (
      !update ||
      update.block.hash !== fact.sourceBlockHash ||
      BigInt(update.block.number) !== fact.sourceBlock ||
      update.args.newRoot !== fact.root ||
      update.args.timestamp !== fact.observedAt ||
      update.args.timestamp !== BigInt(update.block.timestamp) ||
      // historyIndex is an end-of-block counter. Require exactly one update
      // so an earlier log cannot borrow a later version after A -> B -> A.
      (await registry.historyIndex({ blockTag: update.block.number - 1 })) + 1n !== fact.version ||
      (await registry.historyIndex({ blockTag: update.block.number })) !== fact.version ||
      digest(
        ['bytes32', 'bytes32', 'bytes32', 'uint256'],
        [id, update.block.hash, sourceTx, update.index]
      ) !== fact.manifestHash
    )
      return result('source-evidence-mismatch');
    if (
      (await registry.historyIndex(latest)) !== fact.version ||
      (await registry.merkleRoot(latest)) !== fact.root
    )
      return result('source-ahead');
    const recorded = await eventAt(mirror, targetTx, 'FactRecorded');
    if (
      !recorded ||
      recorded.block.hash !== targetBlockHash ||
      !recorded.args.active ||
      recorded.args.channelId !== id ||
      recorded.args.version !== fact.version ||
      recorded.args.root !== fact.root ||
      recorded.args.nonce !== fact.nonce
    )
      return result('target-evidence-mismatch');
    const tx = await target.getTransaction(targetTx);
    if (!tx || tx.blockHash !== targetBlockHash || tx.to !== mirror.target)
      return result('target-evidence-mismatch');
    const [, proof] = mirror.interface.decodeFunctionData('submit', tx.data);
    const confirmed = await source.getBlock(checkpoint.number + 2);
    if (proof.finalizedAt < BigInt(confirmed.timestamp)) return result('premature-finality');
    const types = {
      Fact: mirror.interface
        .getFunction('current')
        .outputs[0].components.map(({ type, name }) => ({ type, name })),
    };
    const domain = {
      name: 'FidesOrigin Fact Mirror',
      version: '1',
      chainId: 31337,
      verifyingContract: mirror.target,
    };
    if (
      fact.channelId !== id ||
      (await mirror.acceptedDigest(id, fact.nonce, read)) !==
        ethers.TypedDataEncoder.hash(domain, types, fact)
    )
      return result('digest-mismatch');
    const [sourceEnd, targetEnd] = await Promise.all([
      source.getBlock('latest'),
      target.getBlock('latest'),
    ]);
    if (sourceEnd.hash !== sourceHead.hash || targetEnd.hash !== targetHead.hash)
      return result('heads-changed');
    return result('consistent', {
      sourceBlock: update.block.number,
      targetBlock: recorded.block.number,
      root: fact.root,
    });
  } catch {
    return result('unavailable');
  }
}

module.exports = { reconcile };
