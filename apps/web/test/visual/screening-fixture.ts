import type { Route } from '@playwright/test';

/** The legacy LOW flag alone never supports a green risk badge. */
export function confirmedLow(route: Route, score = 0) {
  const address = new URL(route.request().url()).searchParams.get('address');
  const now = Date.now();
  return {
    address,
    chain: 'sepolia',
    risk_score: score,
    risk_level: 'low',
    known_address: true,
    tags: [],
    risk_factors: [],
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
