import type { Route } from '@playwright/test';

/** The legacy LOW flag alone never supports a green risk badge. */
export function confirmedLow(route: Route, score = 0) {
  const address = new URL(route.request().url()).searchParams.get('address');
  const now = Date.now();
  const generated = new Date(now - 60000).toISOString();
  const expires = new Date(now + 3600000).toISOString();
  return {
    address,
    chain: 'sepolia',
    risk_score: score,
    risk_level: 'low',
    known_address: true,
    tags: [],
    risk_factors: [],
    issuer_screening: {
      status: 'no_match',
      risk_score: null,
      action: null,
      transaction_authorized: false,
      evidence: {
        chain: 'eip155:1',
        address: address?.toLowerCase(),
        generated,
        stale: false,
        transaction_authorized: false,
        sha256: 'a1'.repeat(32),
        coverage: { end: 200, latest: generated },
        issuer_labels: {
          schema: 1,
          chain: 'eip155:1',
          active: 1,
          addresses: 1,
          usdt: 1,
          usdc: 0,
          root: '0x' + '42'.repeat(32),
          as_of_block: 200,
          expires_at: expires,
          anchor: {
            chain: 'eip155:11155111',
            contract: '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7',
            block: 300,
            source_block: 190,
            valid_until: expires,
          },
        },
        labels: [],
        events: [],
        statuses: [],
      },
    },
    screening: {
      address,
      chain: 'sepolia',
      asset: null,
      operation: 'screen',
      transaction_authorized: false,
      list_status: 'no_match',
      quality: 'valid',
      action: 'allow',
      data_version: 'fixture-data',
      policy_version: 'fixture-policy',
      sources: [],
      covered_sources: ['ofac', 'hmt', 'openSanctions'],
      reason_codes: [],
      degraded: false,
      registry_flag: false,
      community_scope: 'historical_only',
      community_listed: false,
      block_number: 100,
      block_hash: '0x' + '1'.repeat(64),
      root: '0x' + '2'.repeat(64),
      evidence_at: new Date(now - 60_000).toISOString(),
      read_at: new Date(now).toISOString(),
      expires_at: new Date(now + 600_000).toISOString(),
    },
  };
}
