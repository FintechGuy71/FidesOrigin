'use strict';

const { StandardMerkleTree } = require('@openzeppelin/merkle-tree');
const { id, TypedDataEncoder } = require('ethers');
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
  const adminFacet = await deploy('AdminFacet');
  const assetFacet = await deploy('AssetComplianceFacet');
  const route = (facet, methods) => ({
    facetAddress: facet.target,
    action: 0,
    functionSelectors: methods.map((name) => facet.interface.getFunction(name).selector),
  });
  const diamond = await deploy(
    'DiamondComplianceEngine',
    governor.address,
    [
      route(adminFacet, ['paused', 'pause', 'unpause', 'riskRegistry', 'setBlockUnknownProfiles']),
      route(assetFacet, ['preTransferHook', 'getAddressRisk', 'getDailySpent']),
    ],
    adminFacet.target,
    adminFacet.interface.encodeFunctionData('initialize', [
      registry.target,
      policy.target,
      governor.address,
    ])
  );
  const admin = adminFacet.attach(diamond.target);
  const hook = assetFacet.attach(diamond.target);
  await (await admin.setBlockUnknownProfiles(true)).wait();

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
    manifestHash: id('synthetic-v1:single-transfer:120-per-day'),
    profileUpdatedAt: await registry.lastGlobalUpdate(),
    profileCount: await registry.totalProfiles(),
    rootIndex: await roots.historyIndex(),
    validAfter: now,
    validUntil: now + 86400,
    round: await asset.round(),
    ...overrides,
  };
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
  await (await asset.activate(...(await signRelease(pilot)))).wait();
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

module.exports = {
  deployPilot,
  publishProfiles,
  signRelease,
  preparePilot,
  signTransfer,
  intentTypes,
};
