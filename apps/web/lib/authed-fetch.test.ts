import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authedFetch, resetAuthFetchForTests } from './authed-fetch';

function response(status: number) {
  return { status, ok: status >= 200 && status < 300 } as Response;
}

describe('authedFetch', () => {
  beforeEach(() => {
    resetAuthFetchForTests();
    vi.restoreAllMocks();
  });

  it('shares one refresh request between concurrent 401 responses', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith('/auth/refresh')) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return response(200);
        }
        const attempt = calls.filter((call) => call === url).length;
        return response(attempt === 1 ? 401 : 200);
      })
    );

    const [stats, events] = await Promise.all([
      authedFetch('/dashboard/stats'),
      authedFetch('/dashboard/events'),
    ]);
    expect(stats.status).toBe(200);
    expect(events.status).toBe(200);
    expect(calls.filter((call) => call.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(calls.filter((call) => call.endsWith('/dashboard/stats'))).toHaveLength(2);
    expect(calls.filter((call) => call.endsWith('/dashboard/events'))).toHaveLength(2);
  });
});
