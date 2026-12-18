'use strict';

const { StandardMerkleTree } = require('@openzeppelin/merkle-tree');
const { id, TypedDataEncoder, AbiCoder, keccak256 } = require('ethers');
const assert = require('node:assert/strict');
const fields = (definition) =>
  definition.split(',').map((field) => {
    const [type, name] = field.split(' ');
    return { name, type };
  });
const releaseTypes = {
  Release: fields(
    'uint64 dataVersion,uint64 policyVersion,bytes32 root,bytes32 manifestHash,' +
      'uint256 profileUpdatedAt,uint256 profileCount,uint256 rootIndex,uint64 validAfter,uint64 validUntil,uint64 round'
  ),
};
const intentTypes = {
  Intent: fields(
    'address from,address to,address executor,uint256 amount,bytes4 selector,' +
      'uint64 dataVersion,uint64 policyVersion,uint64 validAfter,uint64 deadline,uint256 nonce,' +
      'address issuer,uint64 issuerEpoch'
  ),
};
const permitTypes = { Permit: fields('bytes32 intentHash,uint64 fromRevision,uint64 toRevision') };

// This fixture accepts no addresses, URLs, deployment records or private keys.
async function deployPilot({ ethers, upgrades, network }) {
  if (
    network.name !== 'hardhat' ||
    network.type !== 'edr-simulated' ||
    network.forking?.enabled ||
    (await ethers.provider.getNetwork()).chainId !== 31337n
  ) {
    throw new Error('Pilot requires an unforked Hardhat EDR chain (31337)');
  }
  const [governor, payer, receiver, issuer, verifier, pauser, executor, ...others] =
    await ethers.getSigners();
  const witnesses = others.slice(0, 3);
  async function deploy(name, ...args) {
    const contract = await ethers.deployContract(name, args, governor);
    return contract.waitForDeployment();
  }
  async function proxy(name, ...args) {
    const factory = await ethers.getContractFactory(name, governor);
    const contract = await upgrades.deployProxy(factory, args, {
      initializer: 'initialize',
      unsafeAllow: ['constructor'],
    });
    return contract.waitForDeployment();
  }
  const registry = await proxy('RiskRegistry', governor.address);
  const policy = await proxy('PolicyEngine', governor.address, registry.target);
  const facets = {};
  const cuts = [];
  const seen = new Set();
  for (const name of [
    'DiamondCutFacet',
    'DiamondLoupeFacet',
    'ComplianceCoreFacet',
    'AssetComplianceFacet',
    'WalletComplianceFacet',
    'AdminFacet',
  ]) {
    const facet = await deploy(name);
    facets[name] = facet.target;
    const functionSelectors = [];
    for (const fragment of facet.interface.fragments) {
      if (
        fragment.type !== 'function' ||
        fragment.name === 'initialize' ||
        seen.has(fragment.selector)
      )
        continue;
      seen.add(fragment.selector);
      functionSelectors.push(fragment.selector);
    }
    cuts.push({ facetAddress: facet.target, action: 0, functionSelectors });
  }
  const adminFacet = await ethers.getContractAt('AdminFacet', facets.AdminFacet);
  const diamond = await deploy(
    'DiamondComplianceEngine',
    governor.address,
    cuts,
    adminFacet.target,
    adminFacet.interface.encodeFunctionData('initialize', [
      registry.target,
      policy.target,
      governor.address,
    ])
  );
  const admin = adminFacet.attach(diamond.target);
  const hook = await ethers.getContractAt('AssetComplianceFacet', diamond.target);
  await (await admin.setBlockUnknownProfiles(true)).wait();
  await (await policy.setComplianceEngine(diamond.target)).wait();
  const compliance = await proxy('FidesCompliance', diamond.target, registry.target, policy.target);
  const guard = await deploy('PreTransactionGuard', registry.target);
  const vault = await deploy('QuarantineVault');
  await (await compliance.enableGuard(guard.target)).wait();
  await (
    await admin.grantRoleWithReason(id('OPERATOR_ROLE'), compliance.target, 'isolated comparison')
  ).wait();

  const roots = await deploy('MerkleRiskRegistry', ethers.id('frozen-synthetic-genesis'));
  const eligibility = await deploy('PilotEligibility', verifier.address);
  const asset = await deploy(
    'PilotAsset',
    diamond.target,
    roots.target,
    eligibility.target,
    payer.address,
    issuer.address,
    pauser.address,
    witnesses.map((w) => w.address)
  );
  const domain = {
    name: 'FidesOrigin Pilot',
    version: '1',
    chainId: 31337,
    verifyingContract: asset.target,
  };
  return {
    domain,
    governor,
    payer,
    receiver,
    issuer,
    verifier,
    pauser,
    executor,
    witnesses,
    registry,
    policy,
    facets,
    compliance,
    guard,
    vault,
    diamond,
    admin,
    hook,
    roots,
    eligibility,
    asset,
  };
}

async function publishProfiles({ asset, payer, receiver, registry, roots }) {
  const rows = [
    [payer.address, 15, 1],
    [receiver.address, 10, 1],
  ];
  const tree = StandardMerkleTree.of(rows, ['address', 'uint256', 'uint8']);
  const requireFrozen = async () => {
    if (!(await asset.frozen())) throw new Error('Pilot must be frozen before writes');
  };
  for (const [address, score, tier] of rows) {
    await requireFrozen();
    await (await registry.updateRiskProfile(address, score, tier, [], false)).wait();
  }
  await requireFrozen();
  await (await roots.updateMerkleRootFromOracle(tree.root)).wait();
  for (const [index, row] of tree.entries()) {
    const [score, tier, sanctioned, exists] = await registry.getProfileLight(row[0]);
    if (
      !exists ||
      sanctioned ||
      score !== BigInt(row[1]) ||
      tier !== BigInt(row[2]) ||
      !(await roots.verifyAddress(...row, tree.getProof(index)))
    ) {
      throw new Error('Synthetic profile and root did not reconcile');
    }
  }
  return tree;
}

async function signRelease(
  { asset, domain, governor, registry, roots, witnesses },
  overrides = {}
) {
  const now = (await governor.provider.getBlock('latest')).timestamp;
  const release = {
    dataVersion: 1,
    policyVersion: 1,
    root: await roots.merkleRoot(),
    profileUpdatedAt: await registry.lastGlobalUpdate(),
    profileCount: await registry.totalProfiles(),
    rootIndex: await roots.historyIndex(),
    validAfter: now,
    validUntil: now + 86400,
    round: await asset.round(),
    ...overrides,
  };
  release.manifestHash = keccak256(
    AbiCoder.defaultAbiCoder().encode(
      [
        'string',
        'address',
        'uint64',
        'uint64',
        'bytes32',
        'uint256',
        'uint256',
        'uint256',
        'uint256',
        'uint256',
      ],
      [
        'fidesorigin-synthetic-v1',
        asset.target,
        release.dataVersion,
        release.policyVersion,
        release.root,
        release.rootIndex,
        release.profileUpdatedAt,
        release.profileCount,
        await asset.DAILY_LIMIT(),
        await asset.COOLDOWN(),
      ]
    )
  );
  const approvals = witnesses.slice(0, 2);
  return [
    release,
    approvals.map((w) => w.address),
    await Promise.all(approvals.map((w) => w.signTypedData(domain, releaseTypes, release))),
  ];
}

async function preparePilot(pilot) {
  const { asset, eligibility, verifier, payer, receiver, governor } = pilot;
  await publishProfiles(pilot);
  const now = (await governor.provider.getBlock('latest')).timestamp;
  for (const party of [payer, receiver]) {
    await (
      await eligibility.connect(verifier).setValidity(asset.target, party.address, now + 86400)
    ).wait();
  }
  const approvals = await signRelease(pilot);
  await (await asset.activate(...approvals)).wait();
  return approvals;
}

async function signTransfer(pilot, overrides = {}) {
  const { asset, domain, payer, receiver, executor, issuer, eligibility, governor } = pilot;
  const now = (await governor.provider.getBlock('latest')).timestamp;
  const { dataVersion, policyVersion } = await asset.active();
  const intent = {
    from: payer.address,
    to: receiver.address,
    executor: executor.address,
    amount: 100n,
    selector: asset.interface.getFunction('executeTransfer').selector,
    dataVersion,
    policyVersion,
    validAfter: now,
    deadline: now + 240,
    nonce: 1n,
    issuer: issuer.address,
    issuerEpoch: await asset.issuerEpoch(),
    ...overrides,
  };
  const permit = {
    intentHash: TypedDataEncoder.hash(domain, intentTypes, intent),
    fromRevision: await eligibility.qualification(asset.target, intent.from),
    toRevision: await eligibility.qualification(asset.target, intent.to),
  };
  return [
    intent,
    await payer.signTypedData(domain, intentTypes, intent),
    await issuer.signTypedData(domain, permitTypes, permit),
  ];
}

async function rehearsePilot(pilot) {
  const { asset, domain, executor, governor, eligibility, hook } = pilot;
  const [release, witnesses, approvals] = await preparePilot(pilot);
  const args = await signTransfer(pilot);
  const [intent, payerSignature, issuerSignature] = args;
  const intentHash = TypedDataEncoder.hash(domain, intentTypes, intent);
  const read = async (blockTag) => ({
    payer: await asset.balanceOf(intent.from, { blockTag }),
    receiver: await asset.balanceOf(intent.to, { blockTag }),
    remaining: await asset.remaining(intent.from, { blockTag }),
    used: await asset.nonceUsed(intent.from, intent.nonce, { blockTag }),
    hookSpent: await hook.getDailySpent(intent.from, asset.target, { blockTag }),
  });
  const submit = asset.connect(executor).executeTransfer;
  await submit.staticCall(...args);
  const tx = await submit(...args);
  const receipt = await tx.wait();
  const block = await governor.provider.getBlock(receipt.blockNumber);
  // This local EDR fixture automines one transaction per block. No external finality is implied.
  assert.deepEqual(block.transactions, [tx.hash]);
  assert.equal(block.hash, receipt.blockHash);
  assert.equal(receipt.status, 1);
  assert.equal(receipt.to, asset.target);
  assert.equal(receipt.from, intent.executor);
  assert.equal(receipt.logs.length, 2);
  const [movement, consumed] = receipt.logs.map((log) => {
    assert.equal(log.address, asset.target);
    return asset.interface.parseLog(log);
  });
  assert.equal(movement.name, 'Transfer');
  assert.deepEqual([...movement.args], [intent.from, intent.to, intent.amount]);
  assert.equal(consumed.name, 'IntentConsumed');
  const before = await read(block.number - 1);
  const after = await read(block.number);
  assert.deepEqual([...consumed.args], [intentHash, intent.from, intent.nonce, after.remaining]);
  assert.equal(before.payer - after.payer, intent.amount);
  assert.equal(after.receiver - before.receiver, intent.amount);
  assert.equal(before.remaining - after.remaining, intent.amount);
  assert.equal(before.hookSpent, after.hookSpent);
  assert.equal(before.used, false);
  assert.equal(after.used, true);
  return {
    chainId: domain.chainId,
    finality: 'local-only',
    domain,
    release,
    witnesses,
    approvals,
    intent,
    intentHash,
    payerSignature,
    issuerSignature,
    fromRevision: await eligibility.qualification(asset.target, intent.from),
    toRevision: await eligibility.qualification(asset.target, intent.to),
    calldata: tx.data,
    blockTime: block.timestamp,
    before,
    after,
    receipt: receipt.toJSON(),
  };
}

module.exports = {
  rehearsePilot,
  deployPilot,
  publishProfiles,
  signRelease,
  preparePilot,
  signTransfer,
  intentTypes,
  releaseTypes,
};
