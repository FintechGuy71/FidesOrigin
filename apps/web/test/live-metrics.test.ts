import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import sample from './visual/public-stats.json';
import { fetchOnchainProfileCount } from '@/lib/live-metrics';

function payload(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/* 链上档案数的 keyset 分页现在在网关侧（apps/api/lib/public/onchain-profiles.js，
   由 apps/api/test/onchain-profiles.test.js 覆盖）；这里只断言客户端读取与校验。 */
describe('evidence lifetime', () => {
  let useLiveMetrics: typeof import('@/lib/live-metrics').useLiveMetrics;
  beforeEach(async () => {
    vi.resetModules();
    window.sessionStorage.clear();
    ({ useLiveMetrics } = await import('@/lib/live-metrics'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps screening current when profiles fail and recovers each source independently', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2029-01-01T12:00:00Z'));
    const release = {
      ...sample,
      sources: { ...sample.sources, ofac: 128 },
      evidence_at: '2029-01-01T08:00:00Z',
      expires_at: '2029-01-02T08:00:00Z',
      generated_at: new Date().toISOString(),
    };
    let online = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('onchain-profiles')) {
          return online
            ? payload({ onchain_profiles_total: 1002 })
            : new Response('', { status: 503 });
        }
        return online ? new Response('', { status: 503 }) : payload(release);
      })
    );
    const { result } = renderHook(useLiveMetrics);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current).toMatchObject({
      status: 'live',
      profilesStatus: 'cached',
      sources: { ofac: '128' },
      evidenceAt: release.evidence_at,
      releaseStatus: 'current',
    });
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current).toMatchObject({
      status: 'cached',
      profilesStatus: 'live',
      sources: { ofac: '128' },
      evidenceAt: release.evidence_at,
      onchainProfiles: '1,002',
    });
  });

  it('expires the address evidence on an open page even when the response is new', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        payload(
          url.includes('onchain-profiles')
            ? { onchain_profiles_total: 147 }
            : {
                ...sample,
                evidence_at: '2030-01-01T08:00:00Z',
                expires_at: '2030-01-01T12:00:10Z',
                generated_at: new Date().toISOString(),
              }
        )
      )
    );
    const { result } = renderHook(useLiveMetrics);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.status).toBe('live');
    expect(result.current.releaseStatus).toBe('current');
    expect(result.current.evidenceAt).toBe('2030-01-01T08:00:00Z');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(result.current.releaseStatus).toBe('expired');
  });

  it('shares in-flight requests and publishes screening before a slow profile response', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('onchain-profiles')) {
        await new Promise((resolve) => setTimeout(resolve, 30_000));
        return payload({ onchain_profiles_total: 1234 });
      }
      return payload({
        ...sample,
        evidence_at: '2030-01-01T08:00:00Z',
        expires_at: '2030-01-02T08:00:00Z',
        generated_at: new Date().toISOString(),
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const first = renderHook(useLiveMetrics);
    const second = renderHook(useLiveMetrics);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(first.result.current).toMatchObject({ status: 'live', profilesStatus: 'updating' });
    expect(second.result.current).toEqual(first.result.current);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(second.result.current).toMatchObject({
      profilesStatus: 'live',
      onchainProfiles: '1,234',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('polls visible pages, rechecks on resume and never rolls back to earlier evidence', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2032-01-01T12:00:00Z'));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    let revision = 0;
    const fetchMock = vi.fn(async (url: string) =>
      payload(
        url.includes('onchain-profiles')
          ? { onchain_profiles_total: 1000 + revision }
          : {
              ...sample,
              sources: { ...sample.sources, ofac: 125 + revision },
              evidence_at: revision === 3 ? '2032-01-01T10:00:00Z' : new Date().toISOString(),
              expires_at: '2032-01-02T12:00:00Z',
              generated_at: new Date().toISOString(),
            }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const { result, unmount } = renderHook(useLiveMetrics);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.sources.ofac).toBe('125');
    revision++;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(result.current.sources.ofac).toBe('126');
    revision++;
    visibility.mockReturnValue('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.sources.ofac).toBe('127');
    revision++;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(result.current).toMatchObject({
      status: 'cached',
      sources: { ofac: '127' },
      onchainProfiles: '1,003',
      profilesStatus: 'live',
    });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(8);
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
    await expect(fetchOnchainProfileCount(new AbortController().signal)).rejects.toThrow(
      'Unexpected on-chain profile count'
    );
  });

  it('rejects a negative total', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(payload({ onchain_profiles_total: -1 })));
    await expect(fetchOnchainProfileCount(new AbortController().signal)).rejects.toThrow(
      'Unexpected on-chain profile count'
    );
  });

  it('propagates an unavailable gateway', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 503 })));
    await expect(fetchOnchainProfileCount(new AbortController().signal)).rejects.toThrow(
      'Metrics HTTP 503'
    );
  });
});
