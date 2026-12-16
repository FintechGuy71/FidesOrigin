import {
  AbiCoder,
  concat,
  getAddress,
  isHexString,
  keccak256,
  ZeroHash,
  type Contract,
  type Provider,
} from 'ethers';

/** Legacy leaf encoding. The numbers do not encode provenance. */
export const OFAC_RISK_SCORE = 100;
export const OFAC_RISK_TIER = 4;

export type MerkleProofProvider = (
  address: string,
  merkleRoot: string
) => Promise<string[] | null> | string[] | null;

export type SanctionStatus = 'sanctioned' | 'clear' | 'unknown';

export interface SanctionCheckOptions {
  /** Contract-compatible path for the historical 100/4 leaf. */
  proof?: string[];
  /** Refuse proof material for a different root. */
  expectedRoot?: string;
  /** Supply only a complete data-sync snapshot, including entries of every risk tier. */
  completeSet?: CompleteSet;
}

export interface CompleteSet {
  chainId: number;
  registry: string;
  root: string;
  entries: ReadonlyArray<{ address: string; riskScore: number; tier: number }>;
}

export interface SanctionCheck {
  address: string;
  chainId: number;
  riskRegistry: string;
  merkleRiskRegistry: string | null;
  blockNumber: number | null;
  blockHash: string | null;
  /** Unix seconds. The block timestamp is not the time the source list was compiled. */
  blockTimestamp: number | null;
  evidenceAt: number | null;
  evaluatedAt: number;
  readAt: number;
  profileExists: boolean | null;
  profileRiskScore: number | null;
  profileTier: number | null;
  sourceConfidence: number | null;
  profileUpdatedAt: number | null;
  registrySanctioned: boolean | null;
  merkleVerified: boolean | null;
  merkleRoot: string | null;
  merkleRiskScore: number | null;
  /** A hit applies only to the stated registry or root, never to a specific upstream authority. */
  scope: 'risk-registry' | 'merkle-root' | null;
  status: SanctionStatus;
  sanctioned: boolean | null;
  quality: 'valid' | 'unavailable' | 'conflict' | 'stale';
  reason: string;
  reasonCode: string;
  transactionAuthorized: false;
}

interface Reader {
  chainId: number;
  provider: Provider;
  registry: Contract;
  merkle: Contract | null;
  proofProvider?: MerkleProofProvider;
}

const now = () => Math.floor(Date.now() / 1000);

function leaf(address: string, score: number, tier: number): string {
  const encoded = AbiCoder.defaultAbiCoder().encode(
    ['address', 'uint256', 'uint8'],
    [address, score, tier]
  );
  return keccak256(keccak256(encoded));
}

function pair(left: string, right: string): string {
  return keccak256(concat(left < right ? [left, right] : [right, left]));
}

/** Validate the historical leaf and sorted path locally. False never proves non-membership. */
export function verifyMerkleMembership(address: string, root: string, proof: string[]): boolean {
  if (!isHexString(root, 32) || root === ZeroHash || !Array.isArray(proof)) return false;
  let hash = leaf(address, OFAC_RISK_SCORE, OFAC_RISK_TIER);
  for (const sibling of proof) {
    if (!isHexString(sibling, 32)) return false;
    hash = pair(hash, sibling.toLowerCase());
  }
  return hash === root.toLowerCase();
}

/** Rebuild data-sync's sorted address tree. No caller-supplied absence flag is trusted. */
function checkCompleteSet(check: SanctionCheck, set: CompleteSet): SanctionCheck {
  const conflict: SanctionCheck = {
    ...check,
    quality: 'conflict',
    reasonCode: 'set_conflict',
    reason: '完整集合与指定网络、注册表或当前根不一致',
  };
  try {
    if (
      set.chainId !== check.chainId ||
      getAddress(set.registry) !== check.merkleRiskRegistry ||
      set.root.toLowerCase() !== check.merkleRoot ||
      !Array.isArray(set.entries) ||
      !set.entries.length
    )
      return conflict;
    const entries = Array.from(set.entries, ({ address, riskScore, tier }) => ({
      address: getAddress(address).toLowerCase(),
      riskScore,
      tier,
    })).sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
    let level: string[] = [];
    for (const [i, entry] of entries.entries()) {
      const { address, riskScore, tier } = entry;
      if (
        address === entries[i - 1]?.address ||
        !Number.isInteger(riskScore) ||
        riskScore < 0 ||
        riskScore > 100 ||
        !Number.isInteger(tier) ||
        tier < 0 ||
        tier > 4
      )
        return conflict;
      level.push(leaf(address, riskScore, tier));
    }
    while (level.length > 1) {
      const parents: string[] = [];
      for (let i = 0; i < level.length; i += 2) {
        parents.push(pair(level[i], level[i + 1] ?? level[i]));
      }
      level = parents;
    }
    if (level[0] !== check.merkleRoot) return conflict;
    const member = entries.find((row) => row.address === check.address.toLowerCase());
    if (!member) {
      return {
        ...check,
        status: 'clear',
        sanctioned: false,
        scope: 'merkle-root',
        quality: 'valid',
        reasonCode: 'complete_set_absent',
        reason: '仅在已复算的当前根完整集合中未命中',
      };
    }
    const flagged = member.riskScore === OFAC_RISK_SCORE && member.tier === OFAC_RISK_TIER;
    return {
      ...check,
      scope: 'merkle-root',
      quality: 'valid',
      merkleVerified: true,
      status: flagged ? 'sanctioned' : 'unknown',
      sanctioned: flagged ? true : null,
      reasonCode: flagged ? 'merkle_member' : 'other_leaf',
      reason: '当前根完整集合中存在该地址的叶子，无法据此归属到特定来源',
    };
  } catch {
    return conflict;
  }
}

/** Read a single chain snapshot. The registry flag is exactly exists && sanctioned (RiskRegistry.sol). */
export async function readSanctionStatus(
  reader: Reader,
  input: string,
  options: SanctionCheckOptions
): Promise<SanctionCheck> {
  const address = getAddress(input);
  const { chainId, provider, registry, merkle } = reader;
  const unavailable: SanctionCheck = {
    address,
    chainId,
    riskRegistry: getAddress(String(registry.target)),
    merkleRiskRegistry: merkle ? getAddress(String(merkle.target)) : null,
    blockNumber: null,
    blockHash: null,
    blockTimestamp: null,
    evidenceAt: null,
    evaluatedAt: now(),
    readAt: now(),
    profileExists: null,
    profileRiskScore: null,
    profileTier: null,
    sourceConfidence: null,
    profileUpdatedAt: null,
    registrySanctioned: null,
    merkleVerified: null,
    merkleRoot: null,
    merkleRiskScore: null,
    status: 'unknown',
    sanctioned: null,
    scope: null,
    quality: 'unavailable',
    transactionAuthorized: false,
    reason: 'RPC 无法提供可复核的区块或注册表状态',
    reasonCode: 'rpc_unavailable',
  };
  try {
    const snapshot = await provider.getBlock('latest');
    if (!snapshot?.hash) return unavailable;
    const at = { blockTag: snapshot.number };
    const profile = await registry.getProfile(address, at);
    const registrySanctioned = profile.exists && profile.sanctioned;
    const profileUpdatedAt =
      profile.exists && profile.lastUpdated > 0n ? Number(profile.lastUpdated) : null;
    const check: SanctionCheck = {
      ...unavailable,
      blockNumber: snapshot.number,
      blockHash: snapshot.hash,
      blockTimestamp: snapshot.timestamp,
      evidenceAt: registrySanctioned ? profileUpdatedAt : null,
      profileExists: profile.exists,
      profileRiskScore: profile.exists ? Number(profile.riskScore) : null,
      profileTier: profile.exists ? Number(profile.riskTier) : null,
      sourceConfidence: profile.exists ? Number(profile.sourceConfidence) : null,
      profileUpdatedAt,
      registrySanctioned,
      reason: '未配置 merkleRiskRegistry，无法确认集合成员资格',
      reasonCode: 'registry_missing',
    };
    const result = await evaluateSnapshot(reader, check, at, options);
    const evaluatedAt = now();
    const block = await provider.getBlock(snapshot.number);
    if (block?.hash !== snapshot.hash) {
      return {
        ...unavailable,
        quality: 'conflict',
        reasonCode: 'block_changed',
        reason: '区块哈希发生变化，原读取结果已失效',
        evaluatedAt,
        readAt: now(),
      };
    }
    return { ...result, evaluatedAt, readAt: now() };
  } catch {
    return { ...unavailable, evaluatedAt: now(), readAt: now() };
  }
}

async function evaluateSnapshot(
  { merkle, proofProvider }: Reader,
  check: SanctionCheck,
  at: { blockTag: number },
  options: SanctionCheckOptions
): Promise<SanctionCheck> {
  const { address, registrySanctioned } = check;
  if (registrySanctioned) {
    return {
      ...check,
      status: 'sanctioned',
      sanctioned: true,
      scope: 'risk-registry',
      quality: 'valid',
      reasonCode: 'registry_flag',
      reason: 'RiskRegistry 档案被标记为 sanctioned',
    };
  }
  if (!merkle) return check;
  const root: string = await merkle.getMerkleRoot(at);
  check.merkleRoot = root;
  if (options.expectedRoot !== undefined && options.expectedRoot.toLowerCase() !== root) {
    return {
      ...check,
      quality: 'conflict',
      reasonCode: 'root_changed',
      reason: '实际根与调用方指定的证明版本不一致',
    };
  }
  if (root === ZeroHash) {
    return {
      ...check,
      reasonCode: 'root_missing',
      reason: 'Merkle root 为空，无法确认集合成员资格',
    };
  }
  check.merkleRiskScore = Number(await merkle.getAddressRiskScore(address, at));
  if (options.completeSet !== undefined) return checkCompleteSet(check, options.completeSet);
  let proof = options.proof;
  if (!proof && proofProvider) {
    try {
      proof = (await proofProvider(address, root)) ?? undefined;
    } catch {
      return { ...check, reasonCode: 'proof_unavailable', reason: 'Merkle 证明服务不可用' };
    }
  }
  if (!proof) {
    return {
      ...check,
      reasonCode: 'proof_missing',
      reason:
        check.merkleRiskScore >= 100
          ? '高风险单址评分，缺少 Merkle 成员证明，不能确认列名'
          : '缺少 Merkle 成员证明，无法确认该地址是否在当前集合内',
    };
  }
  const path = Array.isArray(proof) ? [...proof] : null;
  const verified =
    path &&
    path.every((item) => isHexString(item, 32)) &&
    (await merkle.verifyAddress(address, OFAC_RISK_SCORE, OFAC_RISK_TIER, path, at));
  if (!verified) {
    return {
      ...check,
      merkleVerified: false,
      reasonCode: 'proof_invalid',
      reason: 'Merkle 成员证明核验未通过，无法确认该地址是否在当前集合内',
    };
  }
  if (!verifyMerkleMembership(address, root, path)) {
    return {
      ...check,
      merkleVerified: false,
      quality: 'conflict',
      reasonCode: 'proof_conflict',
      reason: 'RPC 与本地成员证明校验结果不一致',
    };
  }
  return {
    ...check,
    status: 'sanctioned',
    sanctioned: true,
    scope: 'merkle-root',
    merkleVerified: true,
    quality: 'valid',
    reasonCode: 'merkle_member',
    reason: '当前 Merkle 根中存在该地址的高风险叶子，无法据此归属到特定来源',
  };
}
