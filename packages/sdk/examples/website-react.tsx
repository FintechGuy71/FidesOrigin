import { useEffect } from 'react';
import { useRiskCheck } from '../src/react';

type RiskBadgeLabels = {
  checking: string;
  error: string;
  refresh: string;
};

export function RiskBadge({ address, labels }: { address: string; labels: RiskBadgeLabels }) {
  const { data, loading, error, check, refetch } = useRiskCheck({
    baseUrl: 'https://fidesorigin.com',
    apiKey: 'pk_...'
  });

  useEffect(() => {
    // Trigger the query explicitly; refetch reuses the last address and chain.
    void check(address, 'sepolia');
  }, [address, check]);

  if (loading) return <span>{labels.checking}</span>;
  if (error) return <span>{labels.error}: {error.message}</span>;
  if (!data) return null;

  return (
    <span className={`risk-${data.risk_level}`}>
      {data.risk_level.toUpperCase()} ({data.risk_score})
      <button type="button" onClick={() => void refetch()}>{labels.refresh}</button>
    </span>
  );
}
