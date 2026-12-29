import { useRiskCheck } from '@fintechguy71/fidesorigin-sdk/react';

type RiskBadgeLabels = {
  checking: string;
  error: string;
  refresh: string;
};

// Point this at your own server. It adds the read key after authorizing the request.
export function RiskBadge({ address, labels }: { address: string; labels: RiskBadgeLabels }) {
  const { data, loading, error, refetch } = useRiskCheck(address, {
    options: { baseUrl: 'https://your-app.example' },
    chain: 'sepolia',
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
