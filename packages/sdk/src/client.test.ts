import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FidesOriginClient, isValidChainId } from './client';
import { RulesManager } from './rules';
import { isSafe } from './risk';
import { toAddressRisk } from './risk-mapper';
import { FidesOriginError } from './error';

const ADDRESS = '0x742d35cc6634c0532925a3b844bc9e7595f8deee';
const mockFetch = vi.fn();
global.fetch = mockFetch;

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(data)),
  };
}

describe('FidesOriginClient contracts', () => {
  let client: FidesOriginClient;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    mockFetch.mockReset();
    client = new FidesOriginClient({
      baseUrl: 'https://api.fidesorigin.com',
      apiKey: 'test-api-key',
      hmacSecret: 'audit-hmac-secret-at-least-32-characters',
      retryConfig: { maxRetries: 0 },
    });
  });

  it('maps Sepolia chain ID to the backend chain parameter', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({
      address: ADDRESS,
      chain: 'sepolia',
      risk_score: 0,
      risk_level: 'unknown',
      risk_factors: [],
      known_address: false,
      confidence: null,
    }));
    await client.checkRisk({ address: ADDRESS, chainId: 11155111 });
    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain('chain=sepolia');
    expect(url).not.toContain('chainId=');
  });

  it('does not convert unknown evidence into low risk or fabricated confidence', () => {
    const result = toAddressRisk({
      address: ADDRESS,
      chain: 'sepolia',
      risk_score: 0,
      risk_level: 'unknown',
      risk_factors: [],
      knownAddress: false,
      confidence: null,
    });
    expect(result.risk.level).toBe('unknown');
    expect(result.risk.confidence).toBeNull();
    expect(result.knownAddress).toBe(false);
    expect(isSafe(result)).toBe(false);
  });

  it('keeps legacy profile data readable but requires a current screening decision for safety', () => {
    const result = toAddressRisk({
      address: ADDRESS,
      chain: 'sepolia',
      risk_score: 20,
      risk_level: 'low',
      risk_factors: [],
      known_address: true,
      confidence: 0.95,
    });
    expect(result.risk).toEqual({ score: 20, level: 'low', confidence: 0.95 });
    expect(isSafe(result)).toBe(false);
    expect(isSafe(result.risk.level)).toBe(false);
  });

  it('signs batch risk queries with HMAC', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ results: [], summary: {} }));
    await client.batchCheckRisk({ addresses: [ADDRESS], chainId: 11155111 });
    const [, options] = mockFetch.mock.calls[0];
    expect(options.headers.get('X-Request-Signature')).toMatch(/^[a-f0-9]{64}$/);
    expect(options.headers.get('X-Request-Timestamp')).toBeTruthy();
  });

  it('signs and normalizes executable rule creation', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({
      id: 7,
      name: 'sanctioned_list',
      is_active: true,
      priority: 100,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }, 201));
    const rule = await client.createRule({
      name: 'sanctioned_list',
      rule_type: 'sanctions',
      category: 'compliance',
      condition: {},
      risk_score_impact: 100,
      priority: 100,
    });
    expect(rule.id).toBe('7');
    expect(rule.status).toBe('active');
    const [, options] = mockFetch.mock.calls[0];
    expect(options.headers.get('X-Request-Signature')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects non-executable legacy rules before making a request', async () => {
    await expect(client.createRule({
      name: 'legacy-rule',
      rule_type: 'custom',
      category: 'custom',
      condition: {},
      conditions: [{ field: 'risk.score', operator: 'greater_than', value: 80 }],
      actions: [{ type: 'block' }],
    })).rejects.toThrow('not executable');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('normalizes FastAPI rule list responses', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({
      items: [{ id: 3, name: 'scam_list', is_active: false, priority: 50 }],
      total: 1,
      page: 1,
      page_size: 20,
      pages: 1,
    }));
    const result = await client.listRules();
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0].id).toBe('3');
    expect(result.rules[0].status).toBe('inactive');
    expect(result.limit).toBe(20);
  });

  it('normalizes legacy rule type aliases on the actual request body', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ id: 7, is_active: true }, 201));
    await client.createRule({
      name: 'sanctioned_list', rule_type: 'sanctions', category: 'compliance', condition: {},
    });
    const [, options] = mockFetch.mock.calls[0];
    expect(JSON.parse(options.body).rule_type).toBe('PATTERN');
  });

  it('retries an idempotent read after a network failure', async () => {
    client = new FidesOriginClient({
      baseUrl: 'https://api.fidesorigin.com', retryConfig: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0 },
    });
    mockFetch.mockRejectedValueOnce(new TypeError('connection reset'));
    mockFetch.mockResolvedValueOnce(jsonResponse({ address: ADDRESS, chain: 'sepolia', risk_level: 'unknown' }));
    await client.checkRisk({ address: ADDRESS, chainId: 11155111 });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('preserves the actual upstream HTTP status', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ error: 'unavailable' }, 503));
    await expect(client.checkRisk({ address: ADDRESS, chainId: 11155111 }))
      .rejects.toMatchObject({ status: 503 });
  });

  it('never retries a non-idempotent write after a server response', async () => {
    client = new FidesOriginClient({
      baseUrl: 'https://api.fidesorigin.com',
      hmacSecret: 'audit-hmac-secret-at-least-32-characters',
      retryConfig: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 },
    });
    mockFetch.mockResolvedValueOnce(jsonResponse({ error: 'committed, response lost' }, 503));
    await expect(client.createRule({
      name: 'sanctioned_list', rule_type: 'PATTERN', category: 'compliance', condition: {},
    })).rejects.toMatchObject({ status: 503 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid retry and timeout configuration', () => {
    expect(() => new FidesOriginClient({ baseUrl: 'https://x', retryConfig: { maxRetries: -1 } }))
      .toThrow('maxRetries');
    expect(() => new FidesOriginClient({ baseUrl: 'https://x', timeoutMs: 0 }))
      .toThrow('timeoutMs');
  });

  it('builds monitor WebSocket URLs with validated address subscriptions', () => {
    const socket = client.createWebSocket({ addresses: [ADDRESS] });
    const url = new URL((socket as any).options.url);
    expect(url.searchParams.get('addresses')?.toLowerCase()).toBe(ADDRESS);
    expect(() => client.createWebSocket()).toThrow('addresses are required');
  });
});

describe('FidesOriginClient endpoint contracts', () => {
  let client: FidesOriginClient;

  beforeEach(() => {
    mockFetch.mockReset();
    client = new FidesOriginClient({
      baseUrl: 'https://api.fidesorigin.com',
      apiKey: 'test-api-key',
      hmacSecret: 'audit-hmac-secret-at-least-32-characters',
      retryConfig: { maxRetries: 0 },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the gateway dashboard route and separates review candidates from high risk', async () => {
    client = new FidesOriginClient({
      baseUrl: 'https://api.fidesorigin.com',
      headers: { Authorization: 'Bearer dashboard-test', Cookie: 'access_token=dashboard-test' },
    });
    mockFetch.mockResolvedValueOnce(jsonResponse({
      today_blocked: { value: 3, change: -1 },
      risk_addresses: { value: 7, high: 4, change: null, release_status: 'current', expires_at: '2099-01-01T00:00:00Z' },
      compliance_rate: { value: 92.5, change: null },
      monitored_transactions: { value: 120, change: 4 },
      generated_at: '2026-12-07T10:00:00Z',
    }));

    const stats = await client.getDashboardStats();

    const [url, request] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.fidesorigin.com/api/v1/dashboard/stats');
    expect(request.headers.get('Authorization')).toBe('Bearer dashboard-test');
    expect(JSON.stringify(client.config)).not.toContain('dashboard-test');
    expect(stats.todayBlocked).toBe(3);
    expect(stats.todayBlockedChange).toBe(-1);
    expect(stats.riskAddresses).toBe(7);
    expect(stats.highRiskCount).toBe(4);
    expect(stats.complianceRate).toBe(92.5);
    expect(stats.complianceRateChange).toBeNull();
    expect(stats.monitoredTransactions).toBe(120);
    expect(stats.monitoredTransactionsChange).toBe(4);
    expect(stats.lastUpdated).toBe('2026-12-07T10:00:00Z');
  });

  it('supports the original self-hosted endpoint without deriving high risk from totals', async () => {
    client = new FidesOriginClient({ baseUrl: 'https://backend.example' });
    mockFetch.mockResolvedValueOnce(jsonResponse({
      risk_addresses: { value: 7, release_status: 'current', expires_at: '2099-01-01T00:00:00Z' },
      monitored_transactions: { value: 0 },
    }));
    expect(await client.getDashboardStats('summary')).toMatchObject({
      riskAddresses: 7, highRiskCount: null, monitoredTransactions: 0, todayBlocked: null, lastUpdated: null,
    });
    expect(mockFetch.mock.calls[0][0]).toBe('https://backend.example/api/v1/dashboard/summary');
  });

  it.each([
    undefined,
    { value: null, high: null, release_status: 'expired' },
    { value: 7, high: 4, release_status: 'unverified' },
    { value: 7, high: 4, release_status: 'current', expires_at: '2020-01-01T00:00:00Z' },
  ])('keeps unavailable dashboard counts null for %j', async risk_addresses => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ risk_addresses, today_blocked: { value: null } }));
    expect(await client.getDashboardStats()).toMatchObject({
      riskAddresses: null, highRiskCount: null, todayBlocked: null,
      monitoredTransactions: null, complianceRate: null, lastUpdated: null,
    });
  });

  it('does not retry an admin rejection through another route', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ error: 'Unauthorized' }, 401));
    await expect(client.getDashboardStats()).rejects.toMatchObject({ status: 401 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each(['gateway', 'self-hosted'])('finds all 41 active rules across %s pages', async backend => {
    const rules = Array.from({ length: 41 }, (_, index) => ({
      id: index + 1, priority: index + 1, is_active: true,
    }));
    mockFetch.mockImplementation(async (url: string) => {
      const query = new URL(url).searchParams;
      const page = Number(query.get('page'));
      const size = Number(query.get('page_size'));
      const items = rules.slice((page - 1) * size, page * size);
      return jsonResponse(backend === 'gateway'
        ? { page, total: 41, limit: size, rules: items }
        : { page, total: 41, page_size: size, items });
    });
    const manager = new RulesManager(client);
    expect((await client.listRules({ page: 3 })).rules.map(row => row.id)).toEqual(['41']);
    expect((await manager.get('41')).id).toBe('41');
    expect(await client.getRules()).toHaveLength(41);
    expect(await manager.list()).toHaveLength(41);
    expect(await manager.getActive()).toHaveLength(41);
    expect((await manager.getByPriority(41)).at(-1)?.id).toBe('41');
  });

  it.each([
    { page: 1, total: 3, limit: 2, rules: [{ id: 3 }] },
    { page: 2, total: 3, limit: 2, rules: [{ id: 1 }] },
    { page: 2, total: 3, limit: 2, rules: [] },
    { page: 2, total: 4, limit: 2, rules: [{ id: 3 }, { id: 4 }] },
  ])('stops when a rule page repeats, stalls or changes the collection %j', async second => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ page: 1, total: 3, limit: 2, rules: [{ id: 1 }, { id: 2 }] }));
    mockFetch.mockResolvedValueOnce(jsonResponse(second));
    await expect(client.getRules()).rejects.toMatchObject({ code: 'API_ERROR' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('forwards manager filters across pages and honors explicit pagination', async () => {
    const manager = new RulesManager(client);
    mockFetch.mockResolvedValueOnce(jsonResponse({ page: 1, total: 2, limit: 1, rules: [{ id: 1 }], applied_status: 'all' }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ page: 2, total: 2, limit: 1, rules: [{ id: 2 }], applied_status: 'all' }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ page: 2, total: 3, limit: 1, rules: [{ id: 2 }], applied_status: 'all' }));
    const filters = { category: 'compliance', ruleType: 'PATTERN', activeOnly: false };
    expect((await manager.list(filters)).map(item => item.id)).toEqual(['1', '2']);
    expect((await manager.list({ ...filters, limit: 1, offset: 1 })).map(item => item.id)).toEqual(['2']);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    for (const [url] of mockFetch.mock.calls) {
      expect(Object.fromEntries(new URL(url).searchParams)).toMatchObject({
        category: 'compliance', rule_type: 'PATTERN', active_only: 'false',
      });
    }
    expect(mockFetch.mock.calls[2][0]).toContain('page=2');
  });

  it('translates rule list options to the backend contract', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ items: [], total: 0, page: 2, page_size: 50 }));

    await client.listRules({
      page: 2,
      pageSize: 50,
      activeOnly: false,
      category: 'compliance',
      ruleType: 'PATTERN',
    });

    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain('page=2');
    expect(url).toContain('page_size=50');
    expect(url).toContain('active_only=false');
    expect(url).toContain('category=compliance');
    expect(url).toContain('rule_type=PATTERN');
    expect(url).not.toContain('limit=');
    expect(url).not.toContain('offset=');
    expect(url).not.toContain('status=');
  });

  it('keeps inactive-only distinct from including inactive rules', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ items: [], total: 0, applied_status: 'inactive' }));

    await client.listRules({ status: 'inactive' });

    expect(mockFetch.mock.calls[0][0]).toContain('status=inactive');
    expect(mockFetch.mock.calls[0][0]).not.toContain('active_only=');
  });

  it.each([
    { items: [], total: 20, page: 2, page_size: 20 },
    { rules: [], total: 20, page: 2, limit: 20 },
    { rules: [], total: 20, page: 2, limit: 20, applied_status: 'active' },
    { rules: [{ id: 21, is_active: false }], total: 41, page: 2, limit: 20, applied_status: 'all' },
  ])('rejects an unconfirmed inactive filter %j', async data => {
    mockFetch.mockResolvedValueOnce(jsonResponse(data));
    await expect(client.listRules({ status: 'inactive', page: 2, pageSize: 20 }))
      .rejects.toMatchObject({ code: 'API_ERROR' });
  });

  it('rejects active rows even if the server confirms the inactive filter', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({
      items: [{ id: 1, is_active: true }], total: 1, page: 1, page_size: 20, applied_status: 'inactive',
    }));
    await expect(client.listRules({ status: 'inactive' })).rejects.toMatchObject({ code: 'API_ERROR' });
  });

  it('rejects ambiguous filters and invalid pages instead of changing the request', async () => {
    for (const options of [
      { offset: -20 }, { offset: 1 }, { offset: 0.5 }, { offset: NaN }, { limit: 0 },
      { page: 10001 }, { page: 1.5 }, { pageSize: 101 }, { page: 2, offset: 0 },
      { limit: 20, pageSize: 10 }, { activeOnly: true, status: 'inactive' as const },
    ]) {
      await expect(client.listRules(options)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    { page: 1, limit: 50, rules: [], total: 0 },
    { page: 3, limit: 20, rules: [], total: 0 },
    { page: 1, page_size: 20, items: [], total: 0 },
    { page: 3, page_size: 50, items: [], total: 0 },
  ])('rejects silently ignored pagination or inclusion of inactive rules %j', async body => {
    mockFetch.mockResolvedValueOnce(jsonResponse(body));
    await expect(client.listRules({ activeOnly: false, page: 3, pageSize: 20 }))
      .rejects.toMatchObject({ code: 'API_ERROR' });
  });

  it('converts a legacy offset into the backend page parameter', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ items: [], total: 0 }));

    await client.listRules({ offset: 40, limit: 20 });

    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain('page=3');
    expect(url).toContain('page_size=20');
  });

  it('refuses a draft filter the backend cannot express', async () => {
    await expect(client.listRules({ status: 'draft' })).rejects.toThrow('draft');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  // [P2-2] An empty body used to surface as a raw TypeError from the mapper.
  it('throws a FidesOriginError when the risk body is empty', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve('') });

    await expect(client.getAddressRisk(ADDRESS)).rejects.toBeInstanceOf(FidesOriginError);
    await expect(client.getAddressRisk(ADDRESS)).rejects.toMatchObject({ code: 'API_ERROR' });
  });

  // [P2-3] A 200 with a non-JSON body was classified as NETWORK_ERROR and retried.
  it('classifies a non-JSON 200 response as an API error without retrying', async () => {
    client = new FidesOriginClient({
      baseUrl: 'https://api.fidesorigin.com',
      retryConfig: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 },
    });
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve('<html>gateway</html>'),
    });

    await expect(client.checkRisk({ address: ADDRESS, chainId: 11155111 }))
      .rejects.toMatchObject({ code: 'API_ERROR', status: 200 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  // [P1-6] The error object kept the full unredacted server body on rawBody.
  it('never keeps the unredacted server body on the error object', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ token: 'sk-live-abcdefghijklmnop' }, 500));

    const error = await client
      .checkRisk({ address: ADDRESS, chainId: 11155111 })
      .then(() => null, (reason: unknown) => reason);

    expect(error).toBeInstanceOf(FidesOriginError);
    const rawBody = (error as unknown as { rawBody?: string }).rawBody;
    expect(rawBody).toBeDefined();
    expect(rawBody).not.toContain('sk-live-abcdefghijklmnop');
    expect((rawBody ?? '').length).toBeLessThanOrEqual(500);
  });

  // [P2-4] isValidChainId accepted any id in 1..2^32 while the request builder
  // could only send the chains it has a name for.
  it('accepts only chain IDs the request builder can actually send', () => {
    expect(isValidChainId(1)).toBe(true);
    expect(isValidChainId(11155111)).toBe(true);
    expect(isValidChainId(137)).toBe(true);
    expect(isValidChainId('polygon')).toBe(true);
    expect(isValidChainId(999999)).toBe(false);
    expect(isValidChainId(0)).toBe(false);
    expect(isValidChainId(-1)).toBe(false);
  });

  it('rejects a chain ID that cannot be turned into a backend chain name', async () => {
    await expect(client.checkRisk({ address: ADDRESS, chainId: 999999 }))
      .rejects.toMatchObject({ code: 'INVALID_CHAIN_ID' });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  // [P2-6] config.headers were documented but never merged into requests.
  it('merges configured headers into every request', async () => {
    client = new FidesOriginClient({
      baseUrl: 'https://api.fidesorigin.com',
      headers: { 'X-Tenant': 'acme' },
    });
    mockFetch.mockResolvedValueOnce(jsonResponse({
      address: ADDRESS, chain: 'sepolia', risk_level: 'unknown',
    }));

    await client.checkRisk({ address: ADDRESS, chainId: 11155111 });

    expect(mockFetch.mock.calls[0][1].headers.get('X-Tenant')).toBe('acme');
  });

  // [P2-6] config.debug was documented but never honoured.
  it('honours the debug flag', async () => {
    const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    client = new FidesOriginClient({ baseUrl: 'https://api.fidesorigin.com', debug: true });
    mockFetch.mockResolvedValueOnce(jsonResponse({
      address: ADDRESS, chain: 'sepolia', risk_level: 'unknown',
    }));

    await client.checkRisk({ address: ADDRESS, chainId: 11155111 });

    expect(logs).toHaveBeenCalled();
    logs.mockRestore();
  });

  // [P2-7] client.config exposed apiKey and hmacSecret in plaintext.
  it('never exposes secrets in plaintext through client.config', () => {
    const config = client.config;

    expect(config.apiKey).not.toBe('test-api-key');
    expect(config.apiKey).toBe('test...-key');
    expect(config.hmacSecret).toBe(true);
    expect(JSON.stringify(config)).not.toContain('audit-hmac-secret-at-least-32-characters');
    expect(JSON.stringify(config)).not.toContain('test-api-key');
  });

  // [P2-9] No public API accepted an AbortSignal.
  it('forwards an abort signal to the transport', async () => {
    const controller = new AbortController();
    controller.abort();
    mockFetch.mockResolvedValueOnce(jsonResponse({
      address: ADDRESS, chain: 'sepolia', risk_level: 'unknown',
    }));

    await client.checkRisk({ address: ADDRESS, chainId: 11155111, signal: controller.signal });

    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  // [P2-5] The browser guard required a "pk_" prefix that the backend does not
  // know about, while allowBrowserUsage was accepted and never read.
  it('refuses a secret API key in a browser environment', () => {
    vi.stubGlobal('window', { document: { createElement: () => ({}) } });

    expect(() => new FidesOriginClient({
      baseUrl: 'https://api.fidesorigin.com',
      apiKey: 'sk-live-1234567890',
    })).toThrow(/backend proxy/);
  });

  it('allows a browser client without any secret', () => {
    vi.stubGlobal('window', { document: { createElement: () => ({}) } });

    expect(() => new FidesOriginClient({ baseUrl: 'https://proxy.internal' })).not.toThrow();
  });
});
