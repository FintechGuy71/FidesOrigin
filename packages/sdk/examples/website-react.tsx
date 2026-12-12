import { useRiskCheck } from '../src/react/index';

type RiskBadgeLabels = {
  checking: string;
  error: string;
  refresh: string;
};

/**
 * Website badge driven by the PUBLISHED React entry.
 *
 * The published entry is `src/react/index.ts` (built to dist/react/index.*),
 * and `useRiskCheck(address, options)` is the documented signature.
 *
 * Browser usage must not carry an API key: the client refuses secrets in a
 * browser, so point `baseUrl` at a proxy that injects X-API-Key server-side.
 */
export function RiskBadge({ address, labels }: { address: string; labels: RiskBadgeLabels }) {
  const { data, loading, error, refetch } = useRiskCheck(address, {
    options: { baseUrl: 'https://fidesorigin.com' },
    pollInterval: 30000,
  });

  if (loading) return <span>{labels.checking}</span>;
  if (error) return <span>{labels.error}: {error.message}</span>;
  if (!data) return null;

  return (
    <span className={`risk-${data.risk.level}`}>
      {data.risk.level.toUpperCase()} ({data.risk.score})
      <button type="button" onClick={() => void refetch()}>{labels.refresh}</button>
    </span>
  );
}
