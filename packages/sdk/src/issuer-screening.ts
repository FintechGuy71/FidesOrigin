import { concat, sha256, toBeHex, toUtf8Bytes, ZeroHash } from 'ethers';
import type { IssuerAsset, IssuerEvidence, IssuerScreening, Screening } from './types';

const HOUR = 3600000;
const hash = (s: unknown) => typeof s === 'string' && /^0x[0-9a-f]{64}$/.test(s) && s !== ZeroHash;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

const issuerContracts = {
  USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7',
};

function validIssuerProof(label: IssuerEvidence['labels'][number], root: string): boolean {
  const { address, asset, tx, idx, proof } = label;
  if (!hash(tx) || !/^0x[a-f0-9]{40}$/.test(address) || !Number.isSafeInteger(idx) || idx < 0 ||
      idx > 0xffffffff || !Array.isArray(proof) || proof.length > 32 || !proof.every(hash)) return false;
  try {
    let node = sha256(concat([
      '0x00', toUtf8Bytes('FidesOrigin:issuer:v1:eip155:1:' + asset), address, tx, toBeHex(idx, 4),
    ]));
    for (const sibling of proof) {
      node = sha256(concat(['0x01', ...[node, sibling.toLowerCase()].sort()]));
    }
    return node === root;
  } catch {
    return false;
  }
}

function utc(value: string): number {
  if (typeof value !== 'string' || !value.endsWith('Z')) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z')
    ? time : NaN;
}

function currentRelease(data: IssuerEvidence): boolean {
  const { coverage, issuer_labels: summary } = data;
  if (summary?.schema !== 1 || summary.chain !== data.chain || summary.anchor?.chain !== 'eip155:11155111' ||
      summary.anchor.contract !== '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7' ||
      !positive(coverage?.end) || summary.as_of_block !== coverage.end || !positive(summary.anchor.block) ||
      !positive(summary.anchor.source_block) || summary.anchor.source_block > coverage.end ||
      !/^[a-f0-9]{64}$/.test(data.sha256)) return false;
  const { active, usdc, usdt, addresses, root } = summary;
  if (![active, usdc, usdt, addresses].every(n => Number.isSafeInteger(n) && n >= 0) ||
      active !== usdc + usdt || addresses < Math.max(usdc, usdt) || addresses > active ||
      (active === 0 ? root !== ZeroHash : !hash(root))) return false;
  const now = Date.now();
  const latest = utc(coverage.latest);
  const generated = utc(data.generated);
  const expiry = utc(summary.expires_at);
  return latest <= generated && generated <= now && now < expiry && expiry <= latest + 3 * HOUR &&
    now < utc(summary.anchor.valid_until);
}

// Each asset with any history needs one recent state. A later release wins
// even when the older restriction still has a valid membership proof.
function consistentHistory(data: IssuerEvidence): boolean {
  const { statuses, events, labels, issuer_labels: summary } = data;
  if (statuses.length > 2 || labels.length > statuses.length || labels.length > summary.active) return false;
  const states = new Map(statuses.map(row => [row.asset, row]));
  if (states.size !== statuses.length || labels.some(label => !states.has(label.asset))) return false;
  const latest = new Map<IssuerAsset, IssuerEvidence['events'][number]>();
  const positions = new Set<string>();
  const receipts = new Set<string>();
  for (const row of events) {
    const state = states.get(row.asset);
    const position = row.block + ':' + row.idx;
    const receipt = row.tx + ':' + row.idx;
    if (!state || row.block > state.block || !(utc(row.at) <= utc(state.at)) || !hash(row.block_hash) ||
        !hash(row.tx) || !Number.isSafeInteger(row.idx) || row.idx < 0 || row.idx > 0xffffffff ||
        positions.has(position) || receipts.has(receipt)) return false;
    positions.add(position);
    receipts.add(receipt);
    if (row.asset === 'USDT' && row.kind === 'destroyed') continue;
    if (row.kind !== 'restricted' && row.kind !== 'released') return false;
    const last = latest.get(row.asset);
    if (!last || row.block > last.block || (row.block === last.block && row.idx > last.idx)) latest.set(row.asset, row);
  }
  return statuses.every(state => {
    const at = utc(state.at);
    if (!hash(state.hash) || !events.some(event => event.asset === state.asset) ||
        !(at <= utc(data.coverage.latest) && utc(summary.expires_at) <= at + 27 * HOUR)) return false;
    const decision = latest.get(state.asset);
    const label = labels.find(row => row.asset === state.asset);
    if (decision?.kind !== 'restricted') return state.restricted === false && !label;
    return state.restricted === true && label?.state_block === state.block && label.block <= summary.anchor.source_block &&
      label.block === decision.block && label.idx === decision.idx && label.tx === decision.tx;
  });
}

// Bind the HTTP evidence to its scope and checksummed decision. On-chain membership
// verification requires the registry's current root, independent of this response.
export function consistentIssuer(value: Screening, result?: IssuerScreening): boolean {
  const issuer = value.issuer;
  const flagged = value.reason_codes.includes('issuer_restricted');
  if (value.asset !== null && typeof value.asset !== 'string') return false;
  const asset = value.asset?.toLowerCase();
  const applicable = value.chain === 'ethereum' &&
    (asset === undefined || Object.values(issuerContracts).includes(asset));
  if (!applicable) return result === undefined && !issuer && !flagged;
  if (!result || result.transaction_authorized !== false || !value.address) return false;
  if (result.status === 'unavailable') {
    return !issuer && !flagged && value.action !== 'allow' && result.evidence === null &&
      result.action === null && result.risk_score === null;
  }
  const data = result.evidence;
  const summary = data?.issuer_labels;
  if (data?.chain !== 'eip155:1' || data.address !== value.address.toLowerCase() ||
      data.stale !== false || data.transaction_authorized !== false || !currentRelease(data)) return false;
  for (const rows of [data.events, data.statuses, data.labels]) {
    if (!Array.isArray(rows) || !rows.every(row => row?.address === data.address &&
      (row.chain === undefined || row.chain === data.chain) && positive(row.block) && row.block <= data.coverage.end &&
      (row.asset === 'USDT' || row.asset === 'USDC') && (!asset || issuerContracts[row.asset] === asset))) return false;
  }
  if (!consistentHistory(data)) return false;
  if (result.status === 'no_match') {
    return !issuer && !flagged && !data.labels.length && result.action === null && result.risk_score === null;
  }
  return result.status === 'match' && result.action === 'review' && result.risk_score === 75 &&
    flagged && !!issuer && issuer.policy_version === 'issuer-review-75.v1' &&
    value.action === (issuer.base_action === 'block' ? 'block' : 'review') &&
    Number(value.risk_score) === Math.max(75, Number(issuer.base_risk_score)) &&
    issuer.base_decision_id === value.decision_id && /^[0-9a-f]{64}$/.test(issuer.base_decision_digest) &&
    issuer.root === summary.root && issuer.sha256 === data.sha256 && issuer.expires_at === summary.expires_at &&
    issuer.valid_until === summary.anchor.valid_until && data.labels.length > 0 &&
    Array.isArray(issuer.assets) && data.labels.length === issuer.assets.length &&
    new Set(issuer.assets).size === issuer.assets.length &&
    data.labels.every((row, i) => row.asset === issuer.assets[i] && row.code === 'ISSUER_RESTRICTED' &&
      row.action === 'REVIEW' && validIssuerProof(row, summary.root));
}
