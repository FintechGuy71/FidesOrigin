import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkAddress, checkBatchAddresses, RiskAssessor, getClientCacheSize } from './risk';
import { FidesOriginClient } from './client';

const ADDRESS = '0x742d35cc6634c0532925a3b844bc9e7595f8deee';
const BASE_URL = 'https://api.fidesorigin.com';

const mockFetch = vi.fn();
global.fetch = mockFetch;

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(data)),
  };
}

function riskPayload(chain: string) {
  return {
    address: ADDRESS,
    chain,
    risk_score: 42,
    risk_level: 'high',
    risk_factors: [],
  };
}

describe('risk helpers chain resolution', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  // [P2-1] The helper used to hardcode chainId 1 and dropped the caller's chain,
  // so a polygon request silently queried Ethereum.
  it('resolves the caller supplied chain instead of always querying Ethereum', async () => {
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('polygon')));

    await checkAddress(ADDRESS, 'api-key', { baseUrl: BASE_URL, chain: 'polygon' });

    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain('chain=polygon');
    expect(url).not.toContain('chain=ethereum');
  });

  it('resolves the chain for batch checks as well', async () => {
    mockFetch.mockResolvedValue(jsonResponse({
      results: [riskPayload('polygon')],
      summary: { total: 1, highRisk: 1, mediumRisk: 0, lowRisk: 0 },
    }));

    await checkBatchAddresses([ADDRESS], 'api-key', { baseUrl: BASE_URL, chain: 'polygon' });

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toContain('/api/v1/address/batch-check');
    expect(JSON.parse(options.body).chainId).toBe(137);
  });

  it('resolves the chain for the fluent assessor', async () => {
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('polygon')));
    const assessor = new RiskAssessor(new FidesOriginClient({ baseUrl: BASE_URL }));

    await assessor.check(ADDRESS, { chain: 'polygon' });

    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain('chain=polygon');
  });

  it('defaults to Ethereum when no chain is given', async () => {
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('ethereum')));

    await checkAddress(ADDRESS, 'api-key', { baseUrl: BASE_URL });

    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain('chain=ethereum');
  });
});

describe('risk helper client cache', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  // [P3-3] The cache was unbounded and used the raw API key as map key.
  it('keeps the client cache bounded', async () => {
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('ethereum')));

    for (let index = 0; index < 40; index++) {
      await checkAddress(ADDRESS, `api-key-${index}`, { baseUrl: BASE_URL });
    }

    expect(getClientCacheSize()).toBeLessThanOrEqual(32);
  });

  it('reuses a cached client for the same credentials', async () => {
    // Fresh module registry so the assertion is independent of the LRU bound
    // being reached by the previous test.
    vi.resetModules();
    const fresh = await import('./risk');
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('ethereum')));

    await fresh.checkAddress(ADDRESS, 'same-key', { baseUrl: BASE_URL });
    const afterFirst = fresh.getClientCacheSize();

    await fresh.checkAddress(ADDRESS, 'same-key', { baseUrl: BASE_URL });

    expect(afterFirst).toBe(1);
    expect(fresh.getClientCacheSize()).toBe(afterFirst);
  });
});
