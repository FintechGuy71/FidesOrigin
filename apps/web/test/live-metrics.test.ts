import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import sample from './visual/public-stats.json';
import { fetchOnchainProfileCount, useLiveMetrics } from '@/lib/live-metrics';

function payload(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/* 链上档案数的 keyset 分页现在在网关侧（apps/api/lib/public/onchain-profiles.js，
   由 apps/api/test/onchain-profiles.test.js 覆盖）；这里只断言客户端读取与校验。 */
describe('evidence lifetime', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('expires the address evidence on an open page even when the response is new', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => payload(
      url.includes('onchain-profiles') ? { onchain_profiles_total: 147 } : {
        ...sample,
        evidence_at: '2030-01-01T08:00:00Z',
        expires_at: '2030-01-01T12:00:10Z',
        generated_at: new Date().toISOString(),
      }
    )));
    const { result } = renderHook(useLiveMetrics);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(result.current.status).toBe('live');
    expect(result.current.releaseStatus).toBe('current');
    expect(result.current.evidenceAt).toBe('2030-01-01T08:00:00Z');
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(result.current.releaseStatus).toBe('expired');
  });
});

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
