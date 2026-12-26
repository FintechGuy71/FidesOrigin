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
  const data = await response.json();
  const summary = issuerSummary(data?.issuer_labels, data?.generated, data?.coverage?.end);
  const labels: IssuerLabel[] = data?.labels;
  if (
    !summary ||
    data.chain !== 'eip155:1' ||
    data.address !== address ||
    typeof data.generated !== 'string' ||
    Date.parse(data.generated) > Date.now() + 300000 ||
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
    !matchesEvidence(labels, data.events, data.statuses, summary) ||
    data.statuses.some(
      (state: { asset: string; restricted: boolean }) =>
        state.restricted && !labels.some((row) => row.asset === state.asset)
    )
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
  return { summary, labels, address };
}
