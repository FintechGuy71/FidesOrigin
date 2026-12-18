import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPublicRisk } from './risk-check';

const address = '0x0000000000000000000000000000000000000001';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('public address screening', () => {
  it('preserves an unknown result and requests the language of the page', async () => {
    const response = { address, risk_level: 'UNKNOWN', risk_score: 0, known_address: false };
    const request = vi.fn().mockResolvedValue(Response.json(response));
    vi.stubGlobal('fetch', request);
    expect(await fetchPublicRisk(address, 'jp')).toMatchObject(response);
    const query = new URL(request.mock.calls[0][0], 'https://fidesorigin.com').searchParams;
    expect(Object.fromEntries(query)).toMatchObject({ address, chainId: '11155111', lang: 'jp' });
  });

  it.each([
    { risk_level: 'HIGH' },
    { risk_level: 'LOW', risk_score: 5, chain: 'ethereum' },
    { risk_level: 'LOW', risk_score: 90, chain: 'sepolia' },
    { risk_level: 'LOW', risk_score: 0, known_address: false },
    { risk_level: 'LOW', risk_score: -1 },
    { risk_level: 'LOW', risk_score: 101 },
    { risk_level: 'LOW', risk_score: 1, address: '0x0000000000000000000000000000000000000002' },
  ])('rejects incomplete or unrelated evidence %j', async (body) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
    expect(await fetchPublicRisk(address, 'en')).toBeNull();
  });
});

const screening = {
  chain: 'sepolia',
  operation: 'screen',
  asset: null,
  list_status: 'unknown',
  quality: 'stale',
  action: 'review',
  sources: ['test-list'],
  reason_codes: ['expired'],
  data_version: 'release-1',
  policy_version: 'policy-2',
  transaction_authorized: false,
  evidence_at: '2026-12-15T01:00:00Z',
  read_at: '2026-12-17T01:00:00Z',
};
const low = { address, chain: 'sepolia', known_address: true, risk_level: 'LOW', risk_score: 1 };

it.each([undefined, screening, { ...screening, list_status: 'match', action: 'block' }])(
  'never shows a green verdict without confirmed scoped evidence',
  async (value) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...low, screening: value })));
    expect((await fetchPublicRisk(address, 'cn'))?.risk_level).toBe('UNKNOWN');
  }
);
it('keeps the evidence timestamp distinct from the retrieval timestamp', async () => {
  const current = {
    ...screening,
    list_status: 'no_match',
    action: 'allow',
    community_listed: false,
    quality: 'valid',
    sources: [],
    covered_sources: ['ofac', 'hmt', 'opensanctions'],
    reason_codes: [],
    evidence_at: new Date(Date.now() - 60000).toISOString(),
    expires_at: new Date(Date.now() + 60000).toISOString(),
    read_at: new Date().toISOString(),
    degraded: false,
  };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...low, screening: current })));
  expect(await fetchPublicRisk(address, 'cn')).toMatchObject({ ...low, screening: current });
  for (const community_listed of [true, null, undefined, 'false']) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      ...low, screening: { ...current, community_listed },
    })));
    expect(await fetchPublicRisk(address, 'cn')).toBeNull();
  }
});
it.each([
  { reason_codes: ['registry_risk_signal'] },
  { reason_codes: ['database_tag_fallback'] },
  { reason_codes: ['ofac_coverage_unavailable'] },
  { risk_factors: [{ name: 'registry_risk_signal' }] },
  { risk_factors: [{ type: 'database_risk_signal' }] },
  { tags: ['database_risk_signal'] },
])('rejects a passing verdict contradicted by %j', async ({ reason_codes, ...signals }) => {
  const decision = {
    ...screening,
    list_status: 'no_match',
    action: 'allow',
    community_listed: false,
    quality: 'valid',
    sources: [],
    covered_sources: ['ofac', 'hmt', 'openSanctions'],
    reason_codes: reason_codes ?? [],
    evidence_at: new Date(Date.now() - 60000).toISOString(),
    expires_at: new Date(Date.now() + 60000).toISOString(),
    read_at: new Date().toISOString(),
    degraded: false,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ ...low, ...signals, screening: decision }))
  );
  expect(await fetchPublicRisk(address, 'cn')).toBeNull();
});
it.each([
  { chain: 'ethereum' },
  { asset: 'native' },
  { operation: 'transfer' },
  { transaction_authorized: true },
  { action: 'allow' },
  { sources: [false] },
  { evidence_at: 'yesterday' },
])('rejects mismatched or malformed screening scope %j', async (fields) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ ...low, screening: { ...screening, ...fields } }))
  );
  expect(await fetchPublicRisk(address, 'cn')).toBeNull();
});
