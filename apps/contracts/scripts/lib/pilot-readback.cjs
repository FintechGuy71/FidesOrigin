'use strict';

// The evidence supplies a locator. Contracts, accounts and the read capability
// come from the independently retained deployment fixture. Never open a URL.
const { TypedDataEncoder } = require('ethers');
const { isDeepStrictEqual } = require('node:util');
const { releaseTypes } = require('./pilot.cjs');

function requireMatch(ok) {
  if (!ok) throw Error('Invalid local pilot evidence');
}

async function readPilotSnapshot(pilot, evidence) {
  const { asset, eligibility, registry, roots, admin, hook, domain, payer, receiver, executor } =
    pilot;
  const provider = pilot.governor.provider;
  const { intent, receipt } = evidence;
  requireMatch(
    domain.chainId === 31337 &&
      (await provider.getNetwork()).chainId === 31337n &&
      evidence.chainId === 31337 &&
      isDeepStrictEqual(evidence.domain, domain) &&
      asset.target === domain.verifyingContract &&
      intent.from === payer.address &&
      intent.to === receiver.address &&
      intent.executor === executor.address
  );
  requireMatch(Number.isSafeInteger(receipt.blockNumber) && receipt.blockNumber > 0);
  const block = await provider.getBlock(receipt.blockNumber);
  requireMatch(
    block &&
      block.timestamp === evidence.blockTime &&
      block.hash === receipt.blockHash &&
      block.transactions.length === 1 &&
      block.transactions[0] === receipt.hash
  );
  const parent = await provider.getBlock(block.number - 1);
  requireMatch(parent && parent.hash === block.parentHash);
  const [tx, mined] = await Promise.all([
    provider.getTransaction(receipt.hash),
    provider.getTransactionReceipt(receipt.hash),
  ]);
  requireMatch(
    tx &&
      tx.chainId === 31337n &&
      tx.to === asset.target &&
      tx.from === executor.address &&
      tx.data === evidence.calldata &&
      tx.value === 0n &&
      tx.blockHash === block.hash &&
      mined &&
      mined.status === 1 &&
      mined.index === 0 &&
      isDeepStrictEqual(JSON.parse(JSON.stringify(mined)), receipt)
  );

  // Automining is required above. The parent contains the exact pre-state.
  async function balances(blockTag) {
    const at = { blockTag };
    return {
      payer: String(await asset.balanceOf(payer.address, at)),
      receiver: String(await asset.balanceOf(receiver.address, at)),
      remaining: String(await asset.remaining(payer.address, at)),
      used: await asset.nonceUsed(payer.address, intent.nonce, at),
      hookSpent: String(await hook.getDailySpent(payer.address, asset.target, at)),
    };
  }
  requireMatch(
    isDeepStrictEqual(await balances(parent.number), evidence.before) &&
      isDeepStrictEqual(await balances(block.number), evidence.after)
  );
  const at = { blockTag: block.number };
  const active = await asset.active(at);
  const releaseDigest = TypedDataEncoder.hash(domain, releaseTypes, active.toObject());
  requireMatch(releaseDigest === TypedDataEncoder.hash(domain, releaseTypes, evidence.release));
  requireMatch(
    (await asset.ELIGIBILITY(at)) === eligibility.target &&
      (await asset.REGISTRY(at)) === registry.target &&
      (await asset.ROOTS(at)) === roots.target &&
      (await asset.DIAMOND(at)) === admin.target &&
      (await admin.riskRegistry(at)) === registry.target &&
      (await roots.merkleRoot(at)) === active.root &&
      (await roots.historyIndex(at)) === active.rootIndex &&
      (await registry.lastGlobalUpdate(at)) === active.profileUpdatedAt &&
      (await registry.totalProfiles(at)) === active.profileCount
  );
  const paused =
    (await asset.frozen(at)) ||
    (await admin.paused(at)) ||
    (await registry.paused(at)) ||
    (await roots.paused(at));
  const issuer = await asset.issuer(at);
  const issuerEpoch = String(await asset.issuerEpoch(at));
  const fromRevision = String(await eligibility.qualification(asset.target, payer.address, at));
  const toRevision = String(await eligibility.qualification(asset.target, receiver.address, at));
  const witnesses = [];
  for (const witness of pilot.witnesses) {
    if (await asset.isWitness(witness.address, at)) witnesses.push(witness.address);
  }
  requireMatch(
    !paused &&
      issuer === intent.issuer &&
      issuerEpoch === String(intent.issuerEpoch) &&
      fromRevision !== '0' &&
      toRevision !== '0' &&
      fromRevision === evidence.fromRevision &&
      toRevision === evidence.toRevision &&
      evidence.witnesses.length === 2 &&
      new Set(evidence.witnesses).size === 2 &&
      evidence.witnesses.every((w) => witnesses.includes(w))
  );
  // Refuse a height replacement even if only the most recent read changed.
  requireMatch(
    (await provider.getBlock(block.number))?.hash === block.hash &&
      (await provider.getBlock(parent.number))?.hash === parent.hash
  );
  return {
    chainId: domain.chainId,
    verifyingContract: asset.target,
    blockHash: block.hash,
    issuer,
    issuerEpoch,
    fromRevision,
    toRevision,
    witnesses,
    releaseDigest,
    paused,
  };
}

module.exports = { readPilotSnapshot };
