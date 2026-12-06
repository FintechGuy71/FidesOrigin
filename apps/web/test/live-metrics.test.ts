import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchOnchainProfileCount } from '@/lib/live-metrics';

function page(ids: string[]) {
  return new Response(JSON.stringify({ data: { riskProfiles: ids.map(id => ({ id })) } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fullPage(prefix: string, lastId?: string) {
  const ids = Array.from({ length: 1000 }, (_, index) => `${prefix}-${index}`);
  if (lastId) ids[ids.length - 1] = lastId;
  return page(ids);
}

describe('on-chain metrics pagination loop', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('advances the cursor and returns the exact total', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(fullPage('a'))
      .mockResolvedValueOnce(page(['b-0', 'b-1']));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchOnchainProfileCount(new AbortController().signal)).resolves.toBe(1002);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(secondBody.variables.lastId).toBe('a-999');
  });

  it('rejects a missing cursor instead of issuing an unbounded loop', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page(Array.from({ length: 1000 }, () => ({})))));
    await expect(fetchOnchainProfileCount(new AbortController().signal)).rejects.toThrow('valid unique cursor');
  });

  it('rejects a non-consecutive repeated cursor', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(fullPage('a', 'cursor-a'))
      .mockResolvedValueOnce(fullPage('b', 'cursor-b'))
      .mockResolvedValueOnce(fullPage('c', 'cursor-a')));
    await expect(fetchOnchainProfileCount(new AbortController().signal)).rejects.toThrow('valid unique cursor');
  });
});
