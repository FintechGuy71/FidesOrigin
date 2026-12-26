import { issuerSummary, matchesEvidence, membership } from './issuer-proofs.mjs';
export { issuerRegistry, issuerSummary, snapshotLifetime } from './issuer-proofs.mjs';
export const intelligenceEndpoint = '/api/v1/public/intelligence';
export type IssuerSummary = NonNullable<ReturnType<typeof issuerSummary>>;

interface IssuerLabel {
  asset: 'USDT' | 'USDC';
  block: number;
  state_block: number;
  idx: number;
  tx: string;
  address: string;
  proof: string[];
  code: 'ISSUER_RESTRICTED';
  action: 'REVIEW';
}

type Observation = Pick<IssuerLabel, 'asset' | 'address' | 'block'> & {
  at: string;
  chain?: string;
};
type State = Observation & { restricted: boolean };
type Event = Observation & Pick<IssuerLabel, 'idx' | 'tx'> & { kind: string };

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !value.endsWith('Z')) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) &&
    new Date(time).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z')
    ? time
    : NaN;
}

// Membership proofs cover positive hits. Never treat a dropped proof, an
// orphan event or a contradictory release as an empty result.
function consistentStates(
  address: string,
  states: State[],
  events: Event[],
  labels: IssuerLabel[],
  summary: IssuerSummary,
  head: number
) {
  const valid = (row: State | Event) =>
    row.address === address &&
    (row.chain === undefined || row.chain === 'eip155:1') &&
    (row.asset === 'USDT' || row.asset === 'USDC') &&
    Number.isSafeInteger(row.block) &&
    row.block > 0 &&
    row.block <= summary.block;
  if (states.length > 2 || new Set(states.map((s) => s.asset)).size !== states.length) return false;
  const decisions = new Map<string, Event>();
  for (const e of events) {
    const state = states.find((s) => s.asset === e.asset);
    if (
      !valid(e) ||
      !state ||
      e.block > state.block ||
      !(timestamp(e.at) <= timestamp(state.at)) ||
      !Number.isSafeInteger(e.idx) ||
      e.idx < 0 ||
      e.idx > 0xffffffff ||
      typeof e.tx !== 'string' ||
      !/^0x[a-f0-9]{64}$/.test(e.tx)
    )
      return false;
    if (e.kind === 'destroyed' && e.asset === 'USDT') continue;
    if (e.kind !== 'restricted' && e.kind !== 'released') return false;
    const last = decisions.get(e.asset);
    if (last && last.block === e.block && last.idx === e.idx) return false;
    if (!last || last.block < e.block || (last.block === e.block && last.idx < e.idx))
      decisions.set(e.asset, e);
  }
  return states.every(
    (s) =>
      valid(s) &&
      timestamp(s.at) <= head &&
      Date.parse(summary.expiry) <= timestamp(s.at) + 27 * 3600000 &&
      events.some((e) => e.asset === s.asset) &&
      s.restricted === labels.some((row) => row.asset === s.asset) &&
      s.restricted === (decisions.get(s.asset)?.kind === 'restricted')
  );
}

export async function checkIssuer(address: string, signal: AbortSignal) {
  const params = new URLSearchParams({ chain: 'eip155:1', address });
  const response = await fetch(intelligenceEndpoint + '?' + params, {
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal,
  });
  if (!response.ok) throw Error('Issuer evidence unavailable');
  return verifyIssuerEvidence(address, await response.json());
}

export async function verifyIssuerEvidence(address: string, data: Record<string, unknown>) {
  const coverage = data?.coverage as { end?: number; latest?: string } | undefined;
  const head = timestamp(coverage?.latest);
  const summary = issuerSummary(data?.issuer_labels, data?.generated, coverage?.end);
  const labels = data?.labels as IssuerLabel[];
  if (
    !summary ||
    data.chain !== 'eip155:1' ||
    data.address !== address ||
    typeof data.generated !== 'string' ||
    !(head <= timestamp(data.generated) && timestamp(data.generated) <= Date.now()) ||
    Date.parse(summary.expiry) > head + 3 * 3600000 ||
    data.transaction_authorized !== false ||
    data.stale !== false ||
    !Array.isArray(labels) ||
    labels.length > 2 ||
    new Set(labels.map((row) => row.asset)).size !== labels.length ||
    !Array.isArray(data.events) ||
    !Array.isArray(data.statuses)
  )
    throw Error('Unconfirmed issuer version');

  if (
    !consistentStates(address, data.statuses, data.events, labels, summary, head) ||
    !matchesEvidence(labels, data.events, data.statuses, summary)
  )
    throw Error('Inconsistent issuer evidence');
  for (const label of labels) {
    if (
      label.address !== address ||
      label.code !== 'ISSUER_RESTRICTED' ||
      label.action !== 'REVIEW' ||
      !(await membership(label, summary.root))
    )
      throw Error('Invalid issuer proof');
  }
  if (Date.now() >= Date.parse(summary.expiresAt)) throw Error('Expired issuer proof');
  return { summary, labels, address };
}
