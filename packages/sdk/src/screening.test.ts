import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FidesOriginClient, isSafe, verifyScreeningDigest } from './index';

const address = '0x1111111111111111111111111111111111111111';
const asset = '0x2222222222222222222222222222222222222222';
const intent = { chain: 'sepolia', asset, operation: 'transfer' } as const;
const screening = {
  ...intent,
  list_status: 'unknown',
  quality: 'stale',
  action: 'review',
  policy_version: 'policy-1',
  data_version: 'data-2',
  sources: ['registry'],
  reason_codes: ['stale_evidence'],
  evidence_at: '2026-01-01T00:00:00Z',
  evaluated_at: '2026-01-03T00:00:00Z',
  read_at: '2026-01-03T00:01:00Z',
  transaction_authorized: false,
  block_number: 52,
  block_hash: '0x' + '33'.repeat(32),
  root: '0x' + '44'.repeat(32),
  decision_id: '0136d490-9282-4738-a337-9d01392d19ba',
};
const result = {
  address,
  chain: 'sepolia',
  known_address: true,
  confidence: 0.9,
  risk_score: 20,
  risk_level: 'LOW',
  risk_factors: [],
  screening,
};

const noMatch = {
  ...screening,
  address,
  schema_version: 'screening.v1',
  operation: 'screen',
  asset: null,
  list_status: 'no_match',
  quality: 'valid',
  action: 'allow',
  covered_sources: ['hmt', 'ofac', 'openSanctions'],
  sources: [],
  reason_codes: [],
  degraded: false,
  registry_flag: false,
  evidence_at: '2026-01-02T01:00:00Z',
  expires_at: '2026-01-03T01:00:00Z',
};

// Recompute a wire digest independently, including for deliberately invalid field combinations.
function decision(change: Record<string, unknown> = {}) {
  const payload = JSON.parse(JSON.stringify({
    ...noMatch, risk_score: '20.0', known_address: true, community_listed: false,
    triggered_rule_ids: [], registry_read_at: noMatch.evaluated_at, ...change,
  }));
  const canonical = JSON.stringify(payload, (_key, value) =>
    !value || typeof value !== 'object' || Array.isArray(value) ? value :
      Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])));
  return { ...payload, decision_digest: createHash('sha256').update(canonical).digest('hex') };
}

describe('screening evidence', () => {
  const client = new FidesOriginClient({ baseUrl: 'https://example.test' });
  const fetch = vi.fn();
  beforeEach(() => {
    fetch.mockReset();
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the covered no-match separate from a community-listed profile', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const data = decision({
      community_listed: true, action: 'review',
      reason_codes: ['risk_signals'], extra_metadata: { source: 'example' },
    });
    fetch.mockResolvedValueOnce(Response.json({ ...result, known_address: undefined, screening: data }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(response.screening).toEqual(data);
    expect(response.knownAddress).toBe(true);
    expect(isSafe(response)).toBe(false);
  });

  it('checks the Python screening.v1 digest offline before using the decision', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const original = {
      ...noMatch,
      decision_digest: 'd839acf90f674e6262def6aea94de301c87f63ad0f0dd20cc0be0f0704596b03',
    };
    expect(verifyScreeningDigest(original)).toBe(true);
    const tampered = { ...original, data_version: 'data-3' };
    expect(verifyScreeningDigest(tampered)).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: tampered }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(response.errorCode).toBe('digest_mismatch');
    expect(isSafe(response)).toBe(false);
  });

  it('uses source coverage for no_match and never renews it at read time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const complete = decision();
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: complete }));
    const current = await client.checkAddress(address, { chain: 'sepolia', operation: 'screen' });
    expect(current.screening).toEqual(complete);
    expect(isSafe(current)).toBe(true);
    vi.setSystemTime(new Date(noMatch.expires_at));
    expect(isSafe(current)).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: complete }));
    const expired = await client.checkAddress(address, { chain: 'sepolia', operation: 'screen' });
    expect(expired.screening).toMatchObject({
      list_status: 'unknown', quality: 'stale', action: 'review',
    });
    expect(isSafe(expired)).toBe(false);
  });

  it('downgrades an allow missing its digest even when the profile is low risk', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    for (const data of [noMatch, { ...decision(), decision_digest: undefined }]) {
      fetch.mockResolvedValueOnce(Response.json({ ...result, screening: data }));
      const response = await client.checkAddress(address, { chain: 'sepolia' });
      expect(response.screening?.action).toBe('review');
      expect(isSafe(response)).toBe(false);
    }
  });

  it('checks score, chain, address and the digest again on cached safety checks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const complete = decision();
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: complete }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(isSafe(response)).toBe(true);
    expect(isSafe({ ...response, address: asset })).toBe(false);
    expect(isSafe({ ...response, chain: 'ethereum' })).toBe(false);
    expect(isSafe({ ...response, risk: { ...response.risk, score: 10 } })).toBe(false);
    expect(isSafe({ ...response, screening: { ...complete, data_version: 'changed' } })).toBe(false);
    expect(isSafe({ ...response, screening: { ...complete, decision_digest: undefined } })).toBe(false);
    expect(isSafe({ ...response, screening: decision({ known_address: false }) })).toBe(false);
  });

  it.each([
    { address: asset }, { covered_sources: [] }, { data_version: null }, { policy_version: null },
    { block_hash: null }, { root: null }, { expires_at: null }, { registry_flag: true },
    { degraded: true }, { sources: ['ofac'] }, { schema_version: 'other' },
    { address: undefined }, { risk_score: undefined }, { risk_score: '21.0' }, { risk_score: 20 },
    { risk_score: '2e1' }, { schema_version: undefined }, { degraded: undefined }, { degraded: null },
    { registry_flag: null }, { registry_flag: undefined }, { community_listed: true },
    { community_listed: null }, { community_listed: undefined }, { block_number: 0 },
    { covered_sources: ['ofac', 'hmt'] }, { covered_sources: ['openSanctions', 'ofac'] },
    { covered_sources: ['openSanctions', 'hmt', 'hmt'] },
    { evidence_at: '2026-01-03T00:33:00Z' }, { read_at: '2026-01-03T00:31:00Z' },
    { expires_at: '2026-01-03T05:00:00Z' }, { triggered_rule_ids: [4] },
  ])('refuses an allow despite a matching digest for %o', async (change) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: decision(change) }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(isSafe(response)).toBe(false);
    expect(response.screening?.action).not.toBe('allow');
  });

  it('preserves a review decision when community data is unavailable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const data = decision({
      action: 'review', reason_codes: ['community_unavailable'], community_listed: null, degraded: true,
    });
    fetch.mockResolvedValueOnce(Response.json({ ...result, screening: data }));
    const response = await client.checkAddress(address, { chain: 'sepolia' });
    expect(response.screening).toEqual(data);
    expect(isSafe(response)).toBe(false);
  });

  it('downgrades individual batch rows with errors, high scores or a mismatched outer score', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T00:30:00Z'));
    const rows = [
      { ...result, screening: decision(), error_code: 'timeout' },
      { ...result, screening: decision(), risk_score: 19 },
      { ...result, screening: decision({ risk_score: '80.0' }), risk_score: 80 },
      { ...result, screening: decision() },
    ];
    fetch.mockResolvedValueOnce(Response.json({ results: rows.map((row, index) => ({ ...row, index })) }));
    const batch = await client.checkBatchAddresses({ chain: 'sepolia', addresses: rows.map(() => address) });
    expect(batch.results.map(row => row.screening?.action)).toEqual(['review', 'review', 'review', 'allow']);
    expect(batch.results.map(isSafe)).toEqual([false, false, false, true]);
  });

  it('keeps original batch indexes, duplicate addresses, timeouts and missing rows', async () => {
    const addresses = [address, asset, address];
    fetch.mockResolvedValueOnce(Response.json({
      results: [
        {
          ...result, index: 2, risk_level: 'UNKNOWN', error_code: 'timeout', known_address: false,
          screening: {
            ...screening, quality: 'unavailable', reason_codes: ['timeout'], evidence_at: null,
          },
        },
        { ...result, index: 0 },
      ],
    }));
    const batch = await client.checkBatchAddresses({ ...intent, addresses });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      addresses, operation: 'transfer', asset, chainId: 11155111,
    });
    expect(batch.results).toMatchObject([
      { index: 0, address, screening },
      { index: 1, address: asset, errorCode: 'missing_result', risk: { level: 'unknown' } },
      { index: 2, address, errorCode: 'timeout', screening: { reason_codes: ['timeout'] } },
    ]);
    expect(batch.failed).toEqual([asset, address]);
  });

  it.each([
    ['scope_mismatch', { ...result, chain: 'ethereum' }],
    ['scope_mismatch', { ...result, address: asset }],
    ['scope_mismatch', { ...result, screening: { ...screening, chain: 'ethereum' } }],
    ['scope_mismatch', { ...result, screening: { ...screening, asset: 'native' } }],
    ['scope_mismatch', { ...result, screening: { ...screening, operation: 'screen' } }],
    ['invalid_screening', { ...result, screening: { ...screening, transaction_authorized: true } }],
    ['screening_unavailable', { ...result, screening: undefined }],
  ])('returns unknown without using foreign evidence (%s)', async (errorCode, payload) => {
    fetch.mockResolvedValueOnce(Response.json(payload));
    const assessment = await client.checkAddress(address, intent);
    expect(assessment).toMatchObject({
      address,
      chain: 'sepolia',
      assessedAt: null,
      errorCode,
      risk: { level: 'unknown', confidence: null },
      screening: {
        ...intent,
        list_status: 'unknown',
        quality: 'unavailable',
        action: 'review',
        reason_codes: [errorCode],
        evidence_at: null,
        transaction_authorized: false,
      },
    });
    expect(isSafe(assessment)).toBe(false);
  });

  it.each([
    { asset, operation: 'transfer' as const },
    { chain: 'sepolia' as const, operation: 'transfer' as const },
    { ...intent, asset: 'invalid-asset' },
  ])('rejects incomplete or invalid transfer scope before sending a request', async (options) => {
    fetch.mockResolvedValueOnce(Response.json(result));
    await expect(client.checkAddress(address, options)).rejects.toMatchObject({
      code: expect.stringMatching(/INVALID_CHAIN_ID|BAD_REQUEST|INVALID_ADDRESS/),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves the decision and evidence times, even for a low profile score', async () => {
    fetch.mockResolvedValueOnce(Response.json(result));
    const assessment = await client.checkAddress(address, intent);
    const url = new URL(fetch.mock.calls[0][0]);
    expect(Object.fromEntries(url.searchParams.entries())).toEqual(intent);
    expect(assessment.screening).toEqual(screening);
    expect(assessment.assessedAt).toBe(screening.evaluated_at);
    expect(isSafe(assessment)).toBe(false);
  });
});
