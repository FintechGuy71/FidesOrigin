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
