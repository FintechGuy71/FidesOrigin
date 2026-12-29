// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FidesOriginClient } from './client';
import * as reactEntry from './react/index';

const ADDRESS = '0x742d35cc6634c0532925a3b844bc9e7595f8deee';
const BASE_URL = 'https://api.fidesorigin.com';

const mockFetch = vi.fn();
global.fetch = mockFetch;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(data)),
  };
}

function riskPayload(riskLevel = 'low') {
  return {
    address: ADDRESS,
    chain: 'ethereum',
    risk_score: 42,
    risk_level: riskLevel,
    risk_factors: [],
  };
}

/** Minimal hook harness: renders a component that calls the hook and keeps the latest value. */
function renderHook<T>(useHook: () => T) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  let latest: T | undefined;

  const Probe = () => {
    latest = useHook();
    return null;
  };

  const render = () => {
    act(() => {
      root.render(React.createElement(Probe));
    });
  };

  render();

  return {
    current: () => latest,
    rerender: render,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('published React entry', () => {
  // [P0-1] The published "./react" entry must expose the documented hook.
  it('exposes the documented useRiskCheck(address, options) hook', () => {
    expect(typeof reactEntry.useRiskCheck).toBe('function');
    expect(typeof reactEntry.useBatchRiskCheck).toBe('function');
    expect(typeof reactEntry.useRiskDisplay).toBe('function');
  });

  it('exposes the options-style hooks under distinct names', () => {
    expect(typeof reactEntry.useRiskCheckByOptions).toBe('function');
    expect(typeof reactEntry.useBatchRiskCheckByOptions).toBe('function');
    expect(typeof reactEntry.useComplianceCheckByOptions).toBe('function');
  });

  it('returns the documented hook surface', async () => {
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('high')));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    const hook = renderHook(() => reactEntry.useRiskCheck(ADDRESS, { client }));
    await flush();

    const state = hook.current();
    expect(state?.loading).toBe(false);
    expect(state?.error).toBeNull();
    expect(state?.data?.risk.level).toBe('high');
    expect(typeof state?.refetch).toBe('function');
    expect(typeof state?.clear).toBe('function');
    hook.unmount();
  });

  it('clears the cached state on demand', async () => {
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('high')));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    const hook = renderHook(() => reactEntry.useRiskCheck(ADDRESS, { client }));
    await flush();
    expect(hook.current()?.data).not.toBeNull();

    act(() => {
      hook.current()?.clear();
    });

    expect(hook.current()?.data).toBeNull();
    expect(hook.current()?.loading).toBe(false);
    hook.unmount();
  });
});

describe('useRiskCheck request lifecycle', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('discards delayed batch results from the previous network and forwards the asset', async () => {
    let chain: 'sepolia' | 'ethereum' = 'sepolia';
    const pending: Array<(reply: unknown) => void> = [];
    mockFetch.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });
    const hook = renderHook(() => reactEntry.useBatchRiskCheck([ADDRESS], {
      client, chain, asset: 'native', operation: 'transfer',
    }));
    chain = 'ethereum';
    hook.rerender();
    pending[1](jsonResponse({ results: [riskPayload('high')] }));
    await flush();
    pending[0](jsonResponse({ results: [{ ...riskPayload('low'), chain: 'sepolia' }] }));
    await flush();
    expect(hook.current()?.data?.results[0].chain).toBe('ethereum');
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toMatchObject({
      chainId: 1, asset: 'native', operation: 'transfer',
    });
    hook.unmount();
  });

  it('maps gateway factors to batch flags and preserves legacy flags', async () => {
    const hit = { ...riskPayload('MEDIUM'), risk_score: 75, risk_factors: [{ name: 'issuer_restricted' }] };
    mockFetch.mockResolvedValueOnce(jsonResponse({ results: [
      { ...hit, index: 0 },
      { ...riskPayload('HIGH'), index: 1, flags: ['sanctions'] },
      { ...hit, index: 2, flags: ['issuer_restricted'] },
    ] }));
    const hook = renderHook(() => reactEntry.useBatchRiskCheckByOptions({ baseUrl: BASE_URL }));
    await act(async () => { await hook.current()?.check([ADDRESS, ADDRESS, ADDRESS], 1); });
    expect(hook.current()?.data.map(row => row.flags)).toEqual([
      ['issuer_restricted'], ['sanctions'], ['issuer_restricted'],
    ]);
    hook.unmount();
  });

  it('retains one indexed error per failed input and recomputed totals in both batch hooks', async () => {
    const rejected = {
      address: ADDRESS, index: 1, error: 'Invalid Ethereum address format', error_code: 'invalid_address',
      evaluation_status: 'invalid', record_scope: 'unavailable',
    };
    mockFetch.mockResolvedValue(jsonResponse({ results: [], errors: [rejected] }));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });
    const hook = renderHook(() => reactEntry.useBatchRiskCheck([ADDRESS, ADDRESS], { client }));
    await flush();
    const summary = { total: 2, unknownRisk: 2, lowRisk: 0, mediumRisk: 0, highRisk: 0 };
    expect(hook.current()?.data?.summary).toEqual(summary);
    expect(hook.current()?.data?.errors?.[0]).toMatchObject({ index: 1, evaluationStatus: 'invalid' });
    hook.unmount();

    const options = renderHook(() => reactEntry.useBatchRiskCheckByOptions({ baseUrl: BASE_URL }));
    await act(async () => { await options.current()?.check([ADDRESS, ADDRESS], 1); });
    expect(options.current()?.summary).toEqual(summary);
    expect(options.current()?.errors).toEqual([
      {
        address: '0x742D35CC6634c0532925a3B844BC9e7595f8deeE',
        index: 0, error: 'missing_result', error_code: 'missing_result',
        evaluation_status: 'unavailable', record_scope: 'unavailable',
      },
      rejected,
    ]);
    options.unmount();
  });

  it('rejects a foreign batch error instead of displaying it for a missing input', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ results: [riskPayload('low')] }));
    mockFetch.mockResolvedValueOnce(jsonResponse({
      results: [], errors: [{ index: 0, address: '0x1111111111111111111111111111111111111111', error: 'bad' }],
    }));
    const hook = renderHook(() => reactEntry.useBatchRiskCheckByOptions({ baseUrl: BASE_URL }));
    await act(async () => { await hook.current()?.check([ADDRESS], 1); });
    expect(hook.current()?.summary?.lowRisk).toBe(1);
    await act(async () => { await hook.current()?.check([ADDRESS], 1); });
    expect(hook.current()?.errors).toEqual([]);
    expect(hook.current()?.error?.code).toBe('API_ERROR');
    expect(hook.current()?.data).toEqual([]);
    expect(hook.current()?.summary).toBeUndefined();
    hook.unmount();
  });

  it('preserves batch failures in the options hook without inventing a timestamp', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({
      results: [{ ...riskPayload('UNKNOWN'), index: 0, error_code: 'timeout' }],
    }));
    const hook = renderHook(() => reactEntry.useBatchRiskCheckByOptions({ baseUrl: BASE_URL }));
    await act(async () => { await hook.current()?.check([ADDRESS], 1); });
    expect(hook.current()?.data[0]).toMatchObject({
      index: 0, error_code: 'timeout', overallLevel: 'unknown',
    });
    expect(hook.current()?.data[0].timestamp).toBeUndefined();
    expect(hook.current()?.errors).toEqual([{
      address: ADDRESS, index: 0, error: 'timeout', error_code: 'timeout',
      record_scope: 'unavailable', evaluation_status: 'unavailable',
    }]);
    hook.unmount();
  });

  // [P0-1] The unmount guard must cancel the in-flight request.
  it('aborts the in-flight request when the component unmounts', () => {
    mockFetch.mockImplementation(() => new Promise(() => undefined));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    const hook = renderHook(() => reactEntry.useRiskCheck(ADDRESS, { client }));
    expect(mockFetch).toHaveBeenCalledTimes(1);

    hook.unmount();

    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  // [P2-9] The hook must forward the caller's AbortSignal.
  it('forwards an external abort signal so the caller can cancel the request', () => {
    mockFetch.mockImplementation(() => new Promise(() => undefined));
    const controller = new AbortController();
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    renderHook(() => reactEntry.useRiskCheck(ADDRESS, { client, signal: controller.signal }));

    const passed = mockFetch.mock.calls[0][1].signal;
    expect(passed.aborted).toBe(false);

    controller.abort();

    expect(passed.aborted).toBe(true);
  });

  // [P2-10] The client is optional: it must be built from the documented options.
  it('builds a client from the documented options when no client is given', async () => {
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('low')));

    const hook = renderHook(() => reactEntry.useRiskCheck(ADDRESS, { options: { baseUrl: BASE_URL } }));
    await flush();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(hook.current()?.data?.risk.level).toBe('low');
    hook.unmount();
  });

  it('surfaces a client configuration error instead of crashing on mount', async () => {
    const hook = renderHook(() => reactEntry.useRiskCheck(ADDRESS, { options: {} }));
    await flush();

    expect(hook.current()?.error?.code).toBe('CONFIG_ERROR');
    expect(mockFetch).not.toHaveBeenCalled();
    hook.unmount();
  });

  // [P2-11] The dependency array must not spread object-valued options.
  it('does not refetch when the caller re-renders with a fresh options object', async () => {
    mockFetch.mockResolvedValue(jsonResponse(riskPayload('low')));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    const hook = renderHook(() => reactEntry.useRiskCheck(ADDRESS, { client, includeStats: true }));
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    hook.rerender();
    await flush();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  // [P0-1] The next poll must be scheduled only after the previous one completes.
  it('schedules the next poll only after the previous request completes', async () => {
    vi.useFakeTimers();
    const pending: Array<(value: unknown) => void> = [];
    mockFetch.mockImplementation(() => new Promise((resolve) => {
      pending.push(resolve);
    }));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    const hook = renderHook(() => reactEntry.useRiskCheck(ADDRESS, { client, pollInterval: 1000 }));
    expect(mockFetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // The poll request is still pending, so no further poll may be scheduled.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Resolving the poll request schedules the next poll.
    await act(async () => {
      pending[1](jsonResponse(riskPayload('low')));
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mockFetch).toHaveBeenCalledTimes(3);

    hook.unmount();
  });
});
