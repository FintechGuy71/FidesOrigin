import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FidesOriginClient, isSafe } from './index';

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

describe('screening evidence', () => {
  const client = new FidesOriginClient({ baseUrl: 'https://example.test' });
  const fetch = vi.fn();
  beforeEach(() => {
    fetch.mockReset();
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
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
