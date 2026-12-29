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

/** Check the transport contract for a public risk observation, before parsing its evidence. */
export function hasReadOnlyObservationHeaders(headers: { get(name: string): string | null }): boolean {
  if (headers.get('x-fidesorigin-read-only') !== 'true') return false;
  const directives = headers.get('cache-control') ?? '';
  // Commas inside a quoted field list do not delimit directives.
  const fields = directives.replace(/"(?:[^"\\]|\\.)*"/g, 'quoted');
  if (fields.includes('"')) return false;
  return fields.split(',').some((part) => part.trim().toLowerCase() === 'no-store');
}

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

interface Settlement {
  settled: Snapshot;
  rotating?: Snapshot;
}

function unpack([root, source, until, count]: readonly unknown[], height: number): Snapshot | null {
  const expires = Number(until) * 1000;
  if (
    !hash(root) ||
    !positive(Number(source)) ||
    !positive(Number(count)) ||
    !positive(expires) ||
    expires <= Date.now()
  )
    return null;
  return { root, source: Number(source), until: expires, count: Number(count), height };
}

function renewal(previous: Snapshot, next: Snapshot) {
  const generated = next.until - 35 * HOUR;
  return (
    previous.root === next.root &&
    previous.count === next.count &&
    previous.source < next.source &&
    previous.until < next.until &&
    generated <= Date.now() &&
    previous.until <= generated + 12 * HOUR
  );
}

function sameSnapshot(a: Snapshot, b: Snapshot) {
  return a.root === b.root && a.source === b.source && a.until === b.until && a.count === b.count;
}

// Transfer parties usually share the same historical block. Limit the cache to one precheck.
function historyReader(provider: Provider) {
  const reads = new Map<number, Promise<Snapshot | null>>();
  async function at(height: number) {
    const registry = new Contract(ISSUER_REGISTRY, ABI, provider);
    const [code, state] = await Promise.all([
      provider.getCode(ISSUER_REGISTRY, height),
      registry.snapshot({ blockTag: height }),
    ]);
    return sha256(code) === RUNTIME ? unpack(state, height) : null;
  }
  return async (claimed: Snapshot) => {
    const height = claimed.height;
    if (!reads.has(height))
      reads.set(
        height,
        at(height).catch(() => null)
      );
    const actual = await reads.get(height);
    return actual && sameSnapshot(claimed, actual);
  };
}

// Only the fixed contract and block numbers leave the SDK. User addresses and paths stay local.
async function readSnapshot(provider: Provider): Promise<Settlement | null> {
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
  const settled = unpack(finalized, block.number);
  const latest = unpack(current, block.number);
  if (again?.hash !== block.hash || !settled || !latest) return null;
  if (sameSnapshot(settled, latest) || renewal(settled, latest)) return { settled };
  if (latest.root !== settled.root && latest.source > settled.source)
    return { settled, rotating: latest };
  return null;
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

function priorSnapshot(input: Row, settled: Snapshot) {
  const info = input.issuer_labels;
  if (!row(info) || !row(info.anchor)) return;
  const { block, source_block, valid_until } = info.anchor;
  if (
    !positive(block) ||
    block >= settled.height ||
    !positive(source_block) ||
    !positive(info.active)
  )
    return;
  return unpack([info.root, source_block, timestamp(valid_until) / 1000, info.active], block);
}

function rotationExpiry(
  input: Row,
  asset: Asset,
  address: string,
  previous: Snapshot,
  next: Snapshot
) {
  const limit = verifiedExpiry(input, asset, address, previous);
  const change = input.issuer_transition;
  if (!limit || !row(change) || !row(input.coverage) || !positive(input.coverage.end)) return;
  const generated = timestamp(change.generated);
  const expiry = timestamp(change.expires_at);
  if (
    change.root !== next.root ||
    change.active !== next.count ||
    change.source_block !== next.source ||
    previous.root === next.root ||
    previous.source >= next.source ||
    input.coverage.end > next.source ||
    generated + 35 * HOUR !== next.until ||
    !(timestamp(input.generated) < generated && generated <= Date.now()) ||
    !(Date.now() < expiry && expiry <= generated + 3 * HOUR) ||
    !rows(change.proofs) ||
    change.proofs.length > 2 ||
    !change.proofs.every((p) => p.asset === 'USDC' || p.asset === 'USDT') ||
    new Set(change.proofs.map((p) => p.asset)).size !== change.proofs.length
  )
    return;
  // The replacement path supplies only siblings. Its preimage must be the same old leaf.
  const path = change.proofs.find((p) => p.asset === asset);
  const label = rows(input.labels) && input.labels.find((r) => r.asset === asset);
  if (!label || !path || !validPath({ ...label, proof: path.proof }, asset, address, next)) return;
  return new Date(Math.min(Date.parse(limit), expiry, next.until)).toISOString();
}

async function currentExpiry(
  input: unknown,
  asset: Asset,
  address: string,
  { settled, rotating }: Settlement,
  confirmed: ReturnType<typeof historyReader>
) {
  if (rotating) return row(input) && rotationExpiry(input, asset, address, settled, rotating);
  const expiry = verifiedExpiry(input, asset, address, settled);
  if (expiry || !row(input)) return expiry;
  const prior = priorSnapshot(input, settled);
  if (!prior) return;
  let limit: string | undefined;
  if (prior.root !== settled.root) {
    limit = rotationExpiry(input, asset, address, prior, settled);
  } else if (
    renewal(prior, settled) &&
    row(input.coverage) &&
    input.coverage.end === settled.source &&
    timestamp(input.generated) + 35 * HOUR === settled.until
  ) {
    // Only the exact signing round can span this boundary. Never extend its own validity.
    limit = verifiedExpiry(input, asset, address, prior);
  }
  if (limit && (await confirmed(prior))) return limit;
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
      (riskScore !== undefined && (!Number.isFinite(riskScore) || riskScore < 0 || riskScore > 100))
    ) {
      throw new FidesOriginError('Invalid issuer account or score', 'INVALID_ISSUER_INPUT');
    }
    return { address: normalized, evidence, riskScore: riskScore ?? null };
  });
  const snapshot = await readSnapshot(provider).catch(() => null);
  const confirmed = historyReader(provider);
  const expiries = await Promise.all(
    inputs.map(
      ({ address, evidence }) =>
        snapshot && currentExpiry(evidence, asset, address, snapshot, confirmed)
    )
  );
  return inputs.map(({ address, riskScore }, index): IssuerRestriction => {
    const expiresAt = expiries[index];
    const shared = { chainId: 1, token, asset, address, transactionAuthorized: false } as const;
    if (!snapshot || !expiresAt || Date.parse(expiresAt) <= Date.now())
      return {
        ...shared,
        riskScore,
        expiresAt: null,
        root: null,
        code: null,
        reasonCode: snapshot && !snapshot.rotating ? 'unproven' : 'settlement_unavailable',
        status: 'unknown',
        action: 'UNKNOWN',
      };
    return {
      ...shared,
      riskScore: Math.max(75, riskScore ?? 0),
      expiresAt,
      root: snapshot.settled.root,
      code: 'ISSUER_RESTRICTED',
      reasonCode: 'verified',
      status: 'restricted',
      action: 'REVIEW',
    };
  });
}
