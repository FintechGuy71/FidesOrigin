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

  it('keeps a verified union during a temporary cutover gap and recovers without another page load', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    const base = {
      ...sample, data_version: 'aa'.repeat(32), block_number: 100, root: '0x' + '11'.repeat(32),
      evidence_at: '2030-01-01T08:00:00Z', expires_at: '2030-01-02T08:00:00Z',
    };
    const union = {
      methodology: 'evm-address-union-v1', total: 3532, screening: 144, issuer_addresses: 3422,
      issuer_labels: 3460, overlap: 34, issuer_root: '0x' + 'dd'.repeat(32), issuer_block: 990,
      issuer_generated_at: '2030-01-01T11:59:00Z', expires_at: '2030-01-01T12:05:00Z',
    };
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('onchain-profiles')) return payload({ onchain_profiles_total: 147 });
      calls++;
      return payload({
        ...base, generated_at: new Date().toISOString(),
        risk_union: calls === 1 ? union : calls === 2 ? null : {
          ...union, issuer_root: '0x' + 'cc'.repeat(32), issuer_block: 1000,
          issuer_labels: 3472, issuer_addresses: 3428, overlap: 40,
        },
      });
    }));
    const { result } = renderHook(useLiveMetrics);
    const feed = renderHook(useLiveMetrics);
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
    expect(result.current.riskUnion?.total).toBe(3532);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(result.current).toMatchObject({ status: 'cached', riskUnion: union });
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(result.current).toMatchObject({
      status: 'live', riskUnion: { total: 3532, issuer_block: 1000, overlap: 40 },
    });
    expect(feed.result.current.riskUnion).toEqual(result.current.riskUnion);
    expect(calls).toBe(3);
  });

  it('does not replay a missing union on reconnect while profiles are still loading', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('onchain-profiles')) {
        await new Promise((resolve) => setTimeout(resolve, 15000));
        return payload({ onchain_profiles_total: 147 });
      }
      return payload({
        ...sample, data_version: 'aa'.repeat(32), block_number: 100, root: '0x' + '11'.repeat(32),
        evidence_at: '2030-01-01T08:00:00Z', expires_at: '2030-01-02T08:00:00Z',
        generated_at: new Date().toISOString(),
        risk_union: ++calls === 1 ? null : {
          methodology: 'evm-address-union-v1', total: 3532, screening: 144, issuer_addresses: 3440,
          issuer_labels: 3500, overlap: 52, issuer_root: '0x' + 'dd'.repeat(32), issuer_block: 990,
          issuer_generated_at: '2030-01-01T11:59:00Z', expires_at: '2030-01-01T12:05:00Z',
        },
      });
    }));
    const { result } = renderHook(useLiveMetrics);
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(result.current.riskUnion?.total).toBe(3532);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(result.current.riskUnion?.total).toBe(3532);
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(result.current.profilesStatus).toBe('live');
    expect(calls).toBe(2);
  });

  it('never carries an intersection to another daily release or loops on a missing union', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    let calls = 0;
    let profiles = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('onchain-profiles')) {
        profiles++;
        return payload({ onchain_profiles_total: 147 });
      }
      calls++;
      return payload({
        ...sample, data_version: (calls === 1 ? 'aa' : 'bb').repeat(32),
        block_number: 100, root: '0x' + '11'.repeat(32), generated_at: new Date().toISOString(),
        evidence_at: '2030-01-01T08:00:00Z', expires_at: '2030-01-02T08:00:00Z',
        risk_union: calls !== 1 ? null : {
          methodology: 'evm-address-union-v1', total: 3532, screening: 144, issuer_addresses: 3422,
          issuer_labels: 3460, overlap: 34, issuer_root: '0x' + 'dd'.repeat(32), issuer_block: 990,
          issuer_generated_at: '2030-01-01T11:59:00Z', expires_at: '2030-01-01T12:05:00Z',
        },
      });
    }));
    const { result } = renderHook(useLiveMetrics);
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
    expect(result.current.riskUnion?.total).toBe(3532);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(result.current).toMatchObject({
      status: 'live', riskUnion: null, release: { version: 'bb'.repeat(32) },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
    expect(calls).toBe(4);
    expect(profiles).toBe(2);
    expect(result.current.riskUnion).toBeNull();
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
