// @vitest-environment jsdom
/**
 * 审查单元 17 R4：useBatchRiskCheck 的依赖数组此前直接用 addresses 引用。
 *
 * 调用方传内联数组字面量（最常见写法）时每次渲染都是新引用 → fetchRisk 每次渲染
 * 换身份 → 挂载 effect 重跑 → fetchRisk() → setState → 重渲染 → 无限请求循环。
 * 单地址 useRiskCheck 的同类缺陷（P2-4）此前已改为稳定基元，批量版未同步。
 */
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FidesOriginClient } from './client';
import * as reactEntry from './react/index';

const ADDRESS = '0x742d35cc6634c0532925a3b844bc9e7595f8deee';
const ADDRESS_2 = '0x1111111111111111111111111111111111111111';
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

function batchPayload() {
  return {
    results: [
      { address: ADDRESS, chain: 'ethereum', risk_score: 10, risk_level: 'low', risk_factors: [] },
      { address: ADDRESS_2, chain: 'ethereum', risk_score: 20, risk_level: 'medium', risk_factors: [] },
    ],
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

describe('R4 useBatchRiskCheck dependency stability', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps refetch identity stable for a fresh array literal with unchanged contents', async () => {
    mockFetch.mockResolvedValue(jsonResponse(batchPayload()));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    const hook = renderHook(() => reactEntry.useBatchRiskCheck([ADDRESS, ADDRESS_2], { client }));
    await flush();

    const first = hook.current()?.refetch;
    hook.rerender();
    const second = hook.current()?.refetch;

    expect(second).toBe(first);
    hook.unmount();
  });

  it('issues exactly one request across repeated renders with the same contents', async () => {
    mockFetch.mockResolvedValue(jsonResponse(batchPayload()));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    const hook = renderHook(() => reactEntry.useBatchRiskCheck([ADDRESS, ADDRESS_2], { client }));
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    for (let index = 0; index < 5; index++) {
      hook.rerender();
      await flush();
    }

    expect(mockFetch).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it('still re-requests when the address contents actually change', async () => {
    mockFetch.mockResolvedValue(jsonResponse(batchPayload()));
    const client = new FidesOriginClient({ baseUrl: BASE_URL });

    let addresses = [ADDRESS];
    const hook = renderHook(() => reactEntry.useBatchRiskCheck(addresses, { client }));
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    addresses = [ADDRESS, ADDRESS_2];
    hook.rerender();
    await flush();

    expect(mockFetch).toHaveBeenCalledTimes(2);
    // validateAddress 会把地址规范成 EIP-55 校验和形式，故按小写比较。
    const sent = JSON.parse(mockFetch.mock.calls[1][1].body).addresses as string[];
    expect(sent).toHaveLength(2);
    expect(sent[0].toLowerCase()).toBe(ADDRESS.toLowerCase());
    expect(sent[1].toLowerCase()).toBe(ADDRESS_2.toLowerCase());
    hook.unmount();
  });
});
