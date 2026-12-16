'use strict';

const {
  getAddress,
  Interface,
  ZeroAddress,
  ZeroHash,
  isHexString,
  keccak256,
  Transaction,
  VoidSigner,
} = require('ethers');
const { normalizeTarget, tagToBytes32 } = require('./chainProfileSync');
const { SOURCE_AUTHORITY, TAG_BY_STRING } = require('./riskGrading');

const REPO = 'FintechGuy71/FidesOrigin';
const MAIN = 'refs/heads/main';
const CHAIN = 11155111;
const OWNER = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
const RISK = '0x953f985f38f94d6159c0600d1f15D543895cE896';
const MERKLE = '0x31A034efbe22eDc1a78ceb37F52BA869D869c33B';

function requirePolicy(condition, reason) {
  if (!condition) {
    const error = new Error('Sepolia daily sync refused: ' + reason);
    error.code = 'SEPOLIA_POLICY';
    throw error;
  }
}

function checkContext(env, config, address) {
  requirePolicy(
    env.GITHUB_REPOSITORY === REPO &&
      env.GITHUB_REF === MAIN &&
      env.GITHUB_WORKFLOW_REF === REPO + '/.github/workflows/daily-sanctions-sync.yml@' + MAIN &&
      ['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) &&
      env.GITHUB_RUN_ATTEMPT === '1',
    'unexpected workflow, branch or rerun'
  );
  requirePolicy(config.chainId === CHAIN && getAddress(address) === OWNER, 'chain or operator');
  requirePolicy(
    getAddress(config.riskRegistryAddress) === RISK &&
      getAddress(config.merkleRegistryAddress) === MERKLE,
    'deployment'
  );
}

const abi = new Interface([
  'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
  'function updateRiskProfile(address,uint8,uint8,bytes32[],bool)',
  'function updateMerkleRootFromOracle(bytes32)',
]);

function profileData(accounts, targets) {
  return abi.encodeFunctionData('batchUpdateRiskProfiles', [
    accounts,
    targets.map(t => t.riskScore),
    targets.map(t => t.tier),
    targets.map(t => t.sanctioned),
    targets.map(t => t.tags.map(tagToBytes32)),
  ]);
}

function checkSources(sources) {
  for (const name of ['ofac', 'hmt', 'openSanctions']) {
    const source = sources[name];
    requirePolicy(
      source?.consistencyOk === true && source.accepted > 0,
      'source consistency: ' + name
    );
  }
}

// Rebuild the entire payload from the normalized input, not just a selector.
function makePlan(entries, root, initialProfiles) {
  requirePolicy(
    entries.length > 0 && isHexString(root, 32) && root.toLowerCase() !== ZeroHash,
    'empty plan'
  );
  const profiles = new Map(
    entries.map((entry) => {
      const sources =
        Array.isArray(entry.sources) && entry.sources.length ? entry.sources : [entry.source];
      requirePolicy(
        sources.every(
          (source) =>
            typeof source === 'string' &&
            Object.hasOwn(SOURCE_AUTHORITY, source) &&
            TAG_BY_STRING[source]?.category === 'sanction'
        ),
        'unknown sanction source'
      );
      return [getAddress(entry.address), normalizeTarget(entry, { initialProfiles })];
    })
  );
  requirePolicy(
    !profiles.has(ZeroAddress) && profiles.size === entries.length,
    'invalid profile set'
  );
  const publish = abi.encodeFunctionData('updateMerkleRootFromOracle', [root]);
  const removals = new Set();
  return {
    allowRemoval(address) {
      const account = getAddress(address);
      requirePolicy(
        account !== ZeroAddress && !profiles.has(account),
        'cannot remove an active profile'
      );
      removals.add(abi.encodeFunctionData('updateRiskProfile', [account, 0, 0, [], false]));
    },
    check(tx) {
      requirePolicy(
        Object.keys(tx).every((k) => ['to', 'data', 'value', 'gasLimit'].includes(k)) &&
          BigInt(tx.value ?? 0) === 0n &&
          isHexString(tx.data),
        'transaction envelope'
      );
      const to = getAddress(tx.to);
      if (to === MERKLE && tx.data === publish) return 'merkle';
      requirePolicy(to === RISK, 'unapproved contract or root');
      if (removals.has(tx.data)) return 'delist';
      requirePolicy(
        tx.data.startsWith(abi.getFunction('batchUpdateRiskProfiles').selector),
        'unapproved method'
      );
      const [accounts] = abi.decodeFunctionData('batchUpdateRiskProfiles', tx.data);
      requirePolicy(
        accounts.length > 0 && accounts.length <= 50 && new Set(accounts).size === accounts.length,
        'invalid batch'
      );
      const targets = accounts.map((a) => profiles.get(a));
      requirePolicy(
        targets.every((t) => t && t.riskScore >= 0 && t.riskScore <= 100 && t.tier <= 4),
        'unknown profile'
      );
      const expected = profileData(accounts, targets);
      requirePolicy(tx.data === expected, 'profile data changed');
      return 'profiles';
    },
  };
}

const SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const IMPL = '0x3F2856D2C0Ed2FeBf6ae20AFfD488F2588bea817';

async function checkContracts(provider) {
  const [network, proxy, slot, impl, merkle] = await Promise.all([
    provider.getNetwork(),
    provider.getCode(RISK),
    provider.getStorage(RISK, SLOT),
    provider.getCode(IMPL),
    provider.getCode(MERKLE),
  ]);
  requirePolicy(
    network.chainId === BigInt(CHAIN) &&
      BigInt(slot) === BigInt(IMPL) &&
      keccak256(proxy) === '0x864cc9ad53b338b82da1f7cab85ab0b3d5c8861acb422b6fec63cf36234f36a6' &&
      keccak256(impl) === '0xbe57da64766a07cd6fdf39dd9be6fc19c877670a43a4eb4a58b992b328b74350' &&
      keccak256(merkle) === '0x1cda936c402184593d21a9ca804e4e799f917232102911e103946803c7b91688',
    'contract code or implementation changed'
  );
}

const GWEI = 1000000000n;
const BUDGET = 50000000n * GWEI; // 0.05 Sepolia ETH across all maximum fees in this run.
const gasCeiling = kind => kind === 'profiles' ? 16000000n : 1000000n;

// Price the complete delta before any signature. Keep the per-transaction
// simulation and cumulative budget checks as fees or state can still change.
async function estimatePlan(provider, manifest, currentRoot, entries, initialProfiles, batchSize) {
  requirePolicy(Number.isInteger(batchSize) && batchSize > 0 && batchSize <= 50, 'invalid batch size');
  const changes = new Set(manifest.changed);
  const changed = entries.filter(row => changes.has(row.address));
  requirePolicy(changed.length === changes.size, 'missing changed profile');
  // RiskRegistry emits a skip and still returns success on a recent update.
  // Gas estimation cannot reveal this, so inspect every batch before staging.
  if (changed.length) {
    const now = (await provider.getBlock('latest'))?.timestamp;
    requirePolicy(Number.isSafeInteger(now) && now > 0, 'missing chain timestamp');
    for (const { address } of changed) {
      const profile = initialProfiles?.get(address.toLowerCase());
      const updated = profile?.lastUpdated;
      requirePolicy(Number.isSafeInteger(updated) && updated >= 0 && profile.exists === (updated > 0),
        'missing profile timestamp');
      requirePolicy(!profile.exists || now - updated >= 3600, 'changed profile in cooldown');
    }
  }
  const calls = [];
  for (let i = 0; i < changed.length; i += batchSize) {
    const rows = changed.slice(i, i + batchSize);
    calls.push({
      kind: 'profiles', to: RISK,
      data: profileData(rows.map(row => row.address), rows.map(row => normalizeTarget(row, { initialProfiles }))),
    });
  }
  if (currentRoot.toLowerCase() !== manifest.root.toLowerCase()) {
    calls.push({ kind: 'merkle', to: MERKLE,
      data: abi.encodeFunctionData('updateMerkleRootFromOracle', [manifest.root]) });
  }
  for (const address of manifest.removed) {
    if (!manifest.repair.includes(address)) {
      calls.push({ kind: 'delist', to: RISK,
        data: abi.encodeFunctionData('updateRiskProfile', [address, 0, 0, [], false]) });
    }
  }
  if (!calls.length) return [];
  const [fees, start, pending] = await Promise.all([
    provider.getFeeData(), provider.getTransactionCount(OWNER, 'latest'),
    provider.getTransactionCount(OWNER, 'pending'),
  ]);
  requirePolicy(Number.isSafeInteger(start) && start >= 0 && start === pending, 'pending transaction');
  requirePolicy(fees.maxFeePerGas > 0n && fees.maxFeePerGas <= GWEI &&
    fees.maxPriorityFeePerGas >= 0n && fees.maxPriorityFeePerGas <= fees.maxFeePerGas, 'gas price');
  let total = 0n;
  const estimates = [];
  for (const { kind, to, data } of calls) {
    const estimate = await provider.estimateGas({ from: OWNER, to, data, value: 0n });
    const limit = kind === 'delist' ? estimate : estimate * 12n / 10n;
    requirePolicy(limit > 0n && limit <= gasCeiling(kind), 'gas limit');
    const maximum = limit * fees.maxFeePerGas;
    total += maximum;
    requirePolicy(total <= BUDGET, 'run fee budget');
    estimates.push({
      kind, dataHash: keccak256(data), nonce: start + estimates.length, estimatedMaximumWei: String(maximum),
    });
  }
  return estimates;
}

// Only the runner is passed to ethers.Contract. No raw signing interface or
// user-provided calldata is exposed by the workflow.
async function createDailyRunner(signer, env, config, record, assertHeld) {
  checkContext(env, config, await signer.getAddress());
  requirePolicy(typeof assertHeld === 'function', 'missing chain write lock');
  const provider = signer.provider;
  const runner = new VoidSigner(OWNER, provider);
  const reserved = new Set();
  let plan,
    calls,
    stopped = false,
    busy = false,
    remaining = BUDGET;

  runner.sendTransaction = async (request) => {
    requirePolicy(!stopped && !busy, 'run stopped or another transaction in progress');
    requirePolicy(plan, 'no plan');
    const kind = plan.check(request);
    const { to, data, gasLimit } = request;
    const dataHash = keccak256(data);
    const expectedCall = calls?.[reserved.size];
    requirePolicy(!calls || (expectedCall?.kind === kind && expectedCall.dataHash === dataHash),
      'unexpected planned call');
    requirePolicy(!reserved.has(dataHash), 'duplicate submission');
    busy = true;
    try {
      const tx = await runner.populateTransaction({
        type: 2,
        chainId: BigInt(CHAIN),
        to,
        data,
        gasLimit,
        value: 0n,
      });
      const confirmed = await provider.getTransactionCount(OWNER, 'latest');
      requirePolicy(!calls || expectedCall.nonce === tx.nonce, 'unexpected planned nonce');
      requirePolicy(tx.nonce === confirmed, 'pending transaction');
      requirePolicy(
        tx.gasLimit > 0n &&
          tx.gasLimit <= gasCeiling(kind) &&
          tx.maxPriorityFeePerGas >= 0n &&
          tx.maxPriorityFeePerGas <= tx.maxFeePerGas &&
          tx.maxFeePerGas > 0n &&
          tx.maxFeePerGas <= GWEI,
        'gas limit or price'
      );
      const maximum = tx.gasLimit * tx.maxFeePerGas;
      requirePolicy(maximum <= remaining, 'run fee budget');
      await provider.call({ from: OWNER, to, data, value: 0n, gasLimit: tx.gasLimit });
      try {
        await assertHeld();
      } catch {
        stopped = true;
        requirePolicy(false, 'chain write lock lost');
      }
      // The journal must survive a lost RPC response. Never persist signed bytes.
      const intent = {
        kind,
        dataHash,
        nonce: tx.nonce,
        maximumWei: String(maximum),
        attemptedAt: new Date().toISOString(),
      };
      remaining -= maximum;
      reserved.add(dataHash);
      let raw, hash;
      try {
        await record({ phase: 'intent', ...intent });
        const { from, ...unsigned } = tx;
        requirePolicy(getAddress(from) === OWNER, 'operator');
        const expected = Transaction.from(unsigned).unsignedHash;
        await assertHeld();
        raw = await signer.signTransaction(unsigned);
        const signed = Transaction.from(raw);
        requirePolicy(signed.from === OWNER && signed.unsignedHash === expected, 'signed call');
        hash = signed.hash;
        requirePolicy(isHexString(hash, 32) && hash !== ZeroHash, 'transaction hash');
        await record({ phase: 'signed', ...intent, hash });
        await assertHeld();
      } catch {
        stopped = true;
        requirePolicy(false, 'signing, journal or chain write lock failed before broadcast');
      }
      try {
        const sent = await provider.broadcastTransaction(raw);
        requirePolicy(sent.hash === hash, 'broadcast hash mismatch');
        await record({ phase: 'submitted', ...intent, hash });
        return sent;
      } catch {
        stopped = true;
        requirePolicy(
          false,
          'broadcast outcome unknown, reconcile the original account before retrying'
        );
      }
    } finally {
      busy = false;
    }
  };
  return {
    runner,
    setPlan(entries, root, initialProfiles, plannedCalls) {
      requirePolicy(!plan, 'plan already set');
      plan = makePlan(entries, root, initialProfiles);
      calls = plannedCalls;
    },
    allowRemoval(address) {
      plan.allowRemoval(address);
    },
  };
}

module.exports = {
  checkContext,
  checkSources,
  makePlan,
  checkContracts,
  createDailyRunner,
  estimatePlan,
  OWNER,
  RISK,
  MERKLE,
};
