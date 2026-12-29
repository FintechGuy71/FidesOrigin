'use client';

/**
 * Configure GitHub Packages as described in ../README.md, then install:
 * npm install @fintechguy71/fidesorigin-sdk@0.6.1 react@19 react-dom@19 --save-exact
 *
 * Render <ExampleApp /> with a same-origin proxy. Authorize requests server-side,
 * forward GET /api/v1/address/<address>/risk with its query string and add the
 * read key. For POST /api/v1/address/batch-check, add the key and sign the body.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { FidesOriginClient, isValidAddress, type AddressRisk, type Chain } from '@fintechguy71/fidesorigin-sdk';
import { useRiskCheck, useBatchRiskCheck, useRiskDisplay } from '@fintechguy71/fidesorigin-sdk/react';

const FidesOriginContext = createContext<FidesOriginClient | null>(null);

export function FidesOriginProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<FidesOriginClient | null>(null);
  useEffect(() => {
    setClient(new FidesOriginClient({ baseUrl: window.location.origin }));
  }, []);
  if (!client) return <span>Loading screening client…</span>;
  return <FidesOriginContext.Provider value={client}>{children}</FidesOriginContext.Provider>;
}

export function useFidesOrigin() {
  const client = useContext(FidesOriginContext);
  if (!client) throw new Error('Wrap this component in FidesOriginProvider');
  return { client };
}

function RiskSummary({ row, showDetails }: { row: AddressRisk; showDetails?: boolean }) {
  const { getLabel } = useRiskDisplay();
  const unavailable = row.errorCode || row.evaluationStatus === 'invalid'
    || row.evaluationStatus === 'unavailable' || row.risk.level === 'unknown';
  const confidence = row.risk.confidence;
  return (
    <div>
      <strong>{row.address}</strong> ({row.chain})
      <div>Screening recommendation — {row.screening?.action ?? 'review'}</div>
      {row.issuerScreening && <div>Issuer status — {row.issuerScreening.status}</div>}
      <div>
        {unavailable ? 'Score unavailable' : `${getLabel(row.risk.level)} (${row.risk.score}/100)`}
        {row.recordScope && ` · ${row.recordScope}`}
        {row.evaluationStatus && ` · ${row.evaluationStatus}`}
        {row.errorCode && ` · ${row.errorCode}`}
      </div>
      {showDetails && (
        <>
          <div>Confidence — {confidence === null ? 'unavailable' : `${(confidence * 100).toFixed(1)}%`}</div>
          {row.flags.length > 0 && <div>Flags — {row.flags.join(', ')}</div>}
        </>
      )}
    </div>
  );
}

export function RiskBadge({ address, showDetails }: { address: string; showDetails?: boolean }) {
  const { client } = useFidesOrigin();
  const { data, loading, error, refetch } = useRiskCheck(address, {
    client, chain: 'sepolia', operation: 'screen', pollInterval: 30000,
  });

  if (!address) return null;
  if (loading) return <span>Checking address…</span>;
  return (
    <div>
      {error && <span role="alert">Screening unavailable ({error.code})</span>}
      {data && <RiskSummary row={data} showDetails={showDetails} />}
      <button type="button" onClick={() => void refetch()}>{error ? 'Retry' : 'Refresh'}</button>
    </div>
  );
}

export function RiskList({ addresses, chain = 'sepolia' }: { addresses: string[]; chain?: Chain }) {
  const { client } = useFidesOrigin();
  const { data, loading, error, refetch } = useBatchRiskCheck(addresses, { client, chain, operation: 'screen' });

  if (addresses.length === 0) return <p>No addresses to check.</p>;
  if (error) return (
    <div role="alert">
      Batch screening unavailable ({error.code})
      <button type="button" onClick={() => void refetch()}>Retry</button>
    </div>
  );
  if (loading || !data) return <p>Checking addresses…</p>;

  return (
    <>
      <p>{data.summary.total} requests, {data.failed.length} failed</p>
      <ol>
        {data.results.map((row, index) => (
          <li key={row.index ?? index}><RiskSummary row={row} /></li>
        ))}
      </ol>
    </>
  );
}

// A transfer screen requires a chain and asset. It cannot authorize a transfer.
export function TransferScreen({ toAddress }: { toAddress: string }) {
  const { client } = useFidesOrigin();
  const valid = isValidAddress(toAddress);
  const { data, loading, error } = useRiskCheck(toAddress, {
    client, enabled: valid, chain: 'sepolia', asset: 'native', operation: 'transfer',
  });

  if (!valid) return <p>Enter a valid destination address.</p>;
  if (error) return <p role="alert">Transfer screening unavailable ({error.code})</p>;
  if (loading || !data) return <p>Checking destination…</p>;
  return <RiskSummary row={data} showDetails />;
}

export function ExampleApp() {
  const [addresses, setAddresses] = useState([
    '0x1111111111111111111111111111111111111111',
    '0x2222222222222222222222222222222222222222',
  ]);
  const [newAddress, setNewAddress] = useState('');

  return (
    <FidesOriginProvider>
      <h1>Sepolia address screening</h1>
      <p>The server may record screening requests. An allow recommendation grants no transaction permission.</p>
      <h2>Single address</h2>
      <RiskBadge address={addresses[0]} showDetails />
      <h2>Batch check</h2>
      <label>Address <input value={newAddress} onChange={event => setNewAddress(event.target.value.trim())} /></label>
      <button
        type="button"
        disabled={!isValidAddress(newAddress)}
        onClick={() => {
          setAddresses([...addresses, newAddress]);
          setNewAddress('');
        }}
      >
        Add address
      </button>
      <RiskList addresses={addresses} />
      <h2>Native transfer screening</h2>
      <TransferScreen toAddress={addresses[0]} />
    </FidesOriginProvider>
  );
}
