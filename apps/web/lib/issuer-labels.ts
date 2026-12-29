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

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !value.endsWith('Z')) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) &&
    new Date(time).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z')
    ? time
    : NaN;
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
    data.statuses.some((row) => row?.address !== address) ||
    data.events.some((row) => row?.address !== address) ||
    !matchesEvidence(labels, data.events, data.statuses, summary, head)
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
