import {
  Contract,
  concat,
  getAddress,
  sha256,
  solidityPackedSha256,
  ZeroAddress,
  ZeroHash,
  type Provider,
} from 'ethers';
import { SEPOLIA_CHAIN_ID } from './abi';
import { ChainMismatchError, FidesOriginError } from './types';

export const ISSUER_REGISTRY = '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7';
export const ISSUER_TOKENS = Object.freeze({
  USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7',
});
const RUNTIME = '0x' + 'e79a4dfa12286661fd315065f79129a04bc1b86a2e253368b40a068d539bdaa4';
const ABI = ['function snapshot() view returns (bytes32,uint64,uint64,uint32)'];
const HOUR = 3600000;
type Asset = keyof typeof ISSUER_TOKENS;

export interface IssuerAccount {
  address: string;
  /** The existing mainnet score, when available. Never accept an implicit zero. */
  riskScore?: number;
  /** An explicit /v1/public/intelligence Ethereum address response. */
  evidence: unknown;
}
interface IssuerScope {
  chainId: 1;
  /** Ethereum mainnet token contract address. */
  token: string;
}
export type IssuerQuery = IssuerScope & IssuerAccount;
export interface IssuerTransfer extends IssuerScope {
  from: IssuerAccount;
  to: IssuerAccount;
}

export interface IssuerTransferPrecheck {
  from: IssuerRestriction;
  to: IssuerRestriction;
  riskScore: number | null;
  action: 'REVIEW' | 'UNKNOWN';
  transactionAuthorized: false;
}

export interface IssuerRestriction {
  chainId: 1;
  token: string;
  asset: Asset;
  address: string;
  riskScore: number | null;
  action: 'REVIEW' | 'UNKNOWN';
  status: 'restricted' | 'unknown';
  reasonCode: 'verified' | 'unproven' | 'settlement_unavailable';
  code: 'ISSUER_RESTRICTED' | null;
  root: string | null;
  expiresAt: string | null;
  transactionAuthorized: false;
}

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);
const rows = (v: unknown): v is Row[] => Array.isArray(v) && v.every(row);
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const hash = (v: unknown): v is string =>
  typeof v === 'string' && /^0x[\da-f]{64}$/.test(v) && v !== ZeroHash;
function timestamp(v: unknown) {
  if (typeof v !== 'string' || !v.endsWith('Z')) return NaN;
  const t = Date.parse(v);
  return Number.isFinite(t) &&
    new Date(t).toISOString().replace('.000Z', 'Z') === v.replace('.000Z', 'Z')
    ? t
    : NaN;
}

interface Snapshot {
  root: string;
  source: number;
  until: number;
  count: number;
  height: number;
}

// Only the fixed contract and block numbers leave the SDK. User addresses and paths stay local.
async function readSnapshot(provider: Provider): Promise<Snapshot | null> {
  const block = await provider.getBlock('finalized');
  if (!block?.hash || !positive(block.number) || !positive(block.timestamp)) return null;
  const age = Date.now() - block.timestamp * 1000;
  if (age < 0 || age > 2 * HOUR) return null;
  const registry = new Contract(ISSUER_REGISTRY, ABI, provider);
  const [code, finalized] = await Promise.all([
    provider.getCode(ISSUER_REGISTRY, block.number),
    registry.snapshot({ blockTag: block.number }),
  ]);
  if (sha256(code) !== RUNTIME) return null;
  const [current, again] = await Promise.all([
    registry.snapshot(),
    provider.getBlock(block.number),
  ]);
  if (again?.hash !== block.hash || finalized.some((v: unknown, i: number) => v !== current[i]))
    return null;
  const [root, source, until, count] = finalized;
  if (
    !hash(root) ||
    !positive(Number(source)) ||
    !positive(Number(count)) ||
    !positive(Number(until) * 1000) ||
    Number(until) * 1000 <= Date.now()
  )
    return null;
  return {
    root,
    source: Number(source),
    until: Number(until) * 1000,
    count: Number(count),
    height: block.number,
  };
}

function validPath(label: Row, asset: Asset, address: string, snapshot: Snapshot) {
  const { idx, tx, proof } = label;
  if (
    !hash(tx) ||
    typeof idx !== 'number' ||
    !Number.isSafeInteger(idx) ||
    idx < 0 ||
    idx > 0xffffffff ||
    !Array.isArray(proof) ||
    (snapshot.count === 1) !== (proof.length === 0) ||
    proof.length > 32 ||
    !proof.every(hash)
  )
    return false;
  let digest = solidityPackedSha256(
    ['bytes1', 'string', 'address', 'bytes32', 'uint32'],
    ['0x00', 'FidesOrigin:issuer:v1:eip155:1:' + asset, address, tx, idx]
  );
  for (const sibling of proof) {
    const pair = digest < sibling ? [digest, sibling] : [sibling, digest];
    digest = sha256(concat(['0x01', ...pair]));
  }
  return digest === snapshot.root;
}

function checkedWindow(input: Row, asset: Asset, snapshot: Snapshot) {
  const { coverage, issuer_labels: info } = input;
  if (
    !row(coverage) ||
    !row(info) ||
    !row(info.anchor) ||
    info.chain !== 'eip155:1' ||
    info.schema !== 1 ||
    !positive(coverage.end) ||
    info.as_of_block !== coverage.end ||
    snapshot.source > coverage.end ||
    info.active !== snapshot.count ||
    info.root !== snapshot.root
  )
    return;
  const { anchor, usdt, usdc, addresses } = info;
  if (
    typeof usdt !== 'number' ||
    typeof usdc !== 'number' ||
    !Number.isSafeInteger(usdt) ||
    !Number.isSafeInteger(usdc) ||
    usdt < 0 ||
    usdc < 0 ||
    usdt + usdc !== snapshot.count ||
    !positive(addresses) ||
    addresses < Math.max(usdc, usdt) ||
    addresses > snapshot.count ||
    (asset === 'USDC' ? usdc : usdt) === 0
  )
    return;
  if (
    anchor.chain !== 'eip155:11155111' ||
    anchor.contract !== ISSUER_REGISTRY ||
    !positive(anchor.block) ||
    anchor.block > snapshot.height ||
    anchor.source_block !== snapshot.source ||
    timestamp(anchor.valid_until) !== snapshot.until
  )
    return;
  const head = timestamp(coverage.latest),
    generated = timestamp(input.generated),
    expiry = timestamp(info.expires_at);
  if (
    !(
      head <= generated &&
      generated <= Date.now() &&
      expiry > generated &&
      expiry <= head + 3 * HOUR &&
      expiry > Date.now()
    )
  )
    return;
  return { head, expiry, end: coverage.end };
}

function verifiedExpiry(input: unknown, asset: Asset, address: string, snapshot: Snapshot) {
  if (
    !row(input) ||
    input.address !== address ||
    input.chain !== 'eip155:1' ||
    input.stale !== false ||
    input.transaction_authorized !== false
  )
    return;
  const window = checkedWindow(input, asset, snapshot);
  if (!window) return;
  const { head, expiry, end } = window;
  const { events, statuses, labels } = input;
  if (!rows(labels) || !rows(events) || !rows(statuses) || labels.length > 2 || statuses.length > 2)
    return;
  const scoped = (r: Row) =>
    r.address === address &&
    (r.asset === 'USDC' || r.asset === 'USDT') &&
    (r.chain === undefined || r.chain === 'eip155:1');
  if (
    !labels.every(scoped) ||
    !statuses.every(scoped) ||
    !events.every(scoped) ||
    labels.length > snapshot.count ||
    new Set(labels.map((l) => l.asset)).size !== labels.length ||
    new Set(statuses.map((s) => s.asset)).size !== statuses.length
  )
    return;
  const matches = labels.filter((l) => l.asset === asset);
  const states = statuses.filter((s) => s.asset === asset);
  if (matches.length !== 1 || states.length !== 1) return;
  const [label] = matches,
    [state] = states;
  const at = timestamp(state.at);
  if (
    label.action !== 'REVIEW' ||
    label.code !== 'ISSUER_RESTRICTED' ||
    !positive(label.block) ||
    label.block > snapshot.source ||
    !positive(state.block) ||
    state.block < label.block ||
    state.block > end ||
    state.block !== label.state_block ||
    state.restricted !== true ||
    !(at <= head && expiry <= at + 27 * HOUR) ||
    !matchesDecision(events, asset, label, state.block, at) ||
    !validPath(label, asset, address, snapshot)
  )
    return;
  return new Date(Math.min(snapshot.until, expiry)).toISOString();
}

function matchesDecision(events: Row[], asset: Asset, label: Row, stateBlock: number, at: number) {
  const history = events.filter((e) => e.asset === asset);
  if (
    !history.every(
      (e) =>
        positive(e.block) &&
        e.block <= stateBlock &&
        timestamp(e.at) <= at &&
        Number.isSafeInteger(e.idx) &&
        Number(e.idx) >= 0 &&
        Number(e.idx) <= 0xffffffff &&
        (e.kind === 'restricted' ||
          e.kind === 'released' ||
          (asset === 'USDT' && e.kind === 'destroyed'))
    )
  )
    return false;
  const decisions = history
    .filter((e) => e.kind !== 'destroyed')
    .sort((a, b) => Number(b.block) - Number(a.block) || Number(b.idx) - Number(a.idx));
  const latest = decisions[0];
  return (
    latest?.kind === 'restricted' &&
    latest.block === label.block &&
    latest.idx === label.idx &&
    latest.tx === label.tx &&
    !(decisions[1]?.block === latest.block && decisions[1]?.idx === latest.idx)
  );
}

export async function readIssuerRestrictions(
  provider: Provider,
  chainId: number,
  scope: IssuerScope,
  accounts: IssuerAccount[]
): Promise<IssuerRestriction[]> {
  if (chainId !== SEPOLIA_CHAIN_ID) throw new ChainMismatchError(chainId, SEPOLIA_CHAIN_ID);
  const token = getAddress(scope.token).toLowerCase();
  const asset =
    token === ISSUER_TOKENS.USDC ? 'USDC' : token === ISSUER_TOKENS.USDT ? 'USDT' : null;
  if (scope.chainId !== 1 || !asset)
    throw new FidesOriginError(
      'Expected an Ethereum USDC or USDT contract',
      'INVALID_ISSUER_SCOPE'
    );
  const inputs = accounts.map(({ address, evidence, riskScore }) => {
    const normalized = getAddress(address).toLowerCase();
    if (
      normalized === ZeroAddress ||
      (riskScore !== undefined &&
        (!Number.isFinite(riskScore) || riskScore < 0 || riskScore > 100))
    ) {
      throw new FidesOriginError('Invalid issuer account or score', 'INVALID_ISSUER_INPUT');
    }
    return { address: normalized, evidence, riskScore: riskScore ?? null };
  });
  const snapshot = await readSnapshot(provider).catch(() => null);
  return inputs.map(({ address, evidence, riskScore }): IssuerRestriction => {
    const expiresAt = snapshot && verifiedExpiry(evidence, asset, address, snapshot);
    const shared = { chainId: 1, token, asset, address, transactionAuthorized: false } as const;
    if (!snapshot || !expiresAt)
      return {
        ...shared,
        riskScore,
        expiresAt: null,
        root: null,
        code: null,
        reasonCode: snapshot ? 'unproven' : 'settlement_unavailable',
        status: 'unknown',
        action: 'UNKNOWN',
      };
    return {
      ...shared,
      riskScore: Math.max(75, riskScore ?? 0),
      expiresAt,
      root: snapshot.root,
      code: 'ISSUER_RESTRICTED',
      reasonCode: 'verified',
      status: 'restricted',
      action: 'REVIEW',
    };
  });
}
