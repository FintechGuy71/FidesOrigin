import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchOnchainProfileCount } from '@/lib/live-metrics';

function payload(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/* 链上档案数的 keyset 分页现在在网关侧（apps/api/lib/public/onchain-profiles.js，
   由 apps/api/test/onchain-profiles.test.js 覆盖）；这里只断言客户端读取与校验。 */
describe('on-chain profile count', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the gateway total', async () => {
    const fetchMock = vi.fn().mockResolvedValue(payload({ onchain_profiles_total: 1002 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchOnchainProfileCount(new AbortController().signal)).resolves.toBe(1002);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/public/onchain-profiles');
  });

  it('rejects a non-integer total instead of rendering a fabricated number', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(payload({ onchain_profiles_total: '1002' })));
    await expect(fetchOnchainProfileCount(new AbortController().signal)).rejects.toThrow('Unexpected on-chain profile count');
  });

  it('rejects a negative total', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(payload({ onchain_profiles_total: -1 })));
    await expect(fetchOnchainProfileCount(new AbortController().signal)).rejects.toThrow('Unexpected on-chain profile count');
  });

  it('propagates an unavailable gateway', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 503 })));
    await expect(fetchOnchainProfileCount(new AbortController().signal)).rejects.toThrow('Metrics HTTP 503');
  });
});
