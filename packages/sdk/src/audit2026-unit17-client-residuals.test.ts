// @vitest-environment node
/**
 * 审查单元 17（packages/sdk）本轮修复的回归测试。
 *
 * R1 模块级 helper 无法签名（checkBatchAddresses 恒定 401）
 * R2 SDK 从不发送 X-Request-Nonce，后端防重放对 SDK 流量未生效
 * R3 listRules / createRule / updateRule 缺空响应体守卫
 * R5 describeCloseError 对 4001 过度归因、4009/1011 未映射
 * R7 空响应体错误丢失 HTTP 状态码
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FidesOriginClient } from './client';
import { FidesOriginError } from './error';
import { checkBatchAddresses, getClientCacheSize } from './risk';

const ADDRESS = '0x742d35cc6634c0532925a3b844bc9e7595f8deee';
const BASE_URL = 'https://api.fidesorigin.com';
const SECRET = 'audit-hmac-secret-at-least-32-characters';

const mockFetch = vi.fn();
global.fetch = mockFetch;

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(data)),
  };
}

function emptyResponse(status = 200) {
  return { ok: status >= 200 && status < 300, status, text: () => Promise.resolve('') };
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function signedPath(url: string): string {
  const parsed = new URL(url);
  return parsed.pathname + (parsed.search ? `?${parsed.search.slice(1)}` : '');
}

function newClient(overrides: Record<string, unknown> = {}): FidesOriginClient {
  return new FidesOriginClient({
    baseUrl: BASE_URL,
    apiKey: 'test-api-key',
    hmacSecret: SECRET,
    retryConfig: { maxRetries: 0 },
    ...overrides,
  } as ConstructorParameters<typeof FidesOriginClient>[0]);
}

describe('R7 + R3 empty response body guards', () => {
  let client: FidesOriginClient;

  beforeEach(() => {
    mockFetch.mockReset();
    client = newClient();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // [R7] 空响应体必须抛带真实状态码的 FidesOriginError，而不是返回 undefined。
  it('rejects a 204 on checkRisk with the real status code', async () => {
    mockFetch.mockResolvedValueOnce(emptyResponse(204));

    const error = await client
      .checkRisk({ address: ADDRESS, chainId: 1 })
      .then(() => null, (reason: unknown) => reason);

    expect(error).toBeInstanceOf(FidesOriginError);
    expect(error).toMatchObject({ code: 'API_ERROR', status: 204 });
    expect((error as Error).message).toContain('Empty response body for address risk');
  });

  it('rejects an empty 200 on checkRisk with status 200', async () => {
    mockFetch.mockResolvedValueOnce(emptyResponse(200));

    await expect(client.checkRisk({ address: ADDRESS, chainId: 1 }))
      .rejects.toMatchObject({ code: 'API_ERROR', status: 200 });
  });

  it('rejects an empty body on getDashboardStats', async () => {
    mockFetch.mockResolvedValueOnce(emptyResponse(204));

    await expect(client.getDashboardStats())
      .rejects.toMatchObject({ code: 'API_ERROR', status: 204 });
  });

  // [R3] normalizeRuleList(undefined) 曾静默返回 { rules: [], total: 0 }，
  // 调用方会把「后端没给数据」当成「没有规则」。
  it('never turns an empty rule list body into an empty rule list', async () => {
    mockFetch.mockResolvedValueOnce(emptyResponse(200));

    const error = await client.listRules()
      .then(() => null, (reason: unknown) => reason);

    expect(error).toBeInstanceOf(FidesOriginError);
    expect(error).toMatchObject({ code: 'API_ERROR', status: 200 });
    expect((error as Error).message).toContain('Empty response body for rule list');
  });

  // [R3] normalizeRule(undefined) 曾抛裸 TypeError（读 raw.id）。
  it('rejects an empty createRule body with a structured SDK error', async () => {
    mockFetch.mockResolvedValueOnce(emptyResponse(200));

    const error = await client.createRule({
      name: 'audit-rule',
      rule_type: 'PATTERN',
      category: 'audit',
      condition: { pattern: '0xdeadbeef' },
    } as Parameters<FidesOriginClient['createRule']>[0])
      .then(() => null, (reason: unknown) => reason);

    expect(error).toBeInstanceOf(FidesOriginError);
    expect((error as Error).name).not.toBe('TypeError');
    expect(error).toMatchObject({ code: 'API_ERROR', status: 200 });
  });

  it('rejects an empty updateRule body with a structured SDK error', async () => {
    mockFetch.mockResolvedValueOnce(emptyResponse(204));

    await expect(client.updateRule('7', { is_active: false } as never))
      .rejects.toMatchObject({ code: 'API_ERROR', status: 204 });
  });

  // deleteRule 的契约就是无响应体，204 必须仍然成功。
  it('still resolves deleteRule on 204', async () => {
    mockFetch.mockResolvedValueOnce(emptyResponse(204));

    await expect(client.deleteRule('7')).resolves.toBeUndefined();
  });

  // JSON null 不是空 body，但同样不能被 mapper 解引用。
  it('rejects a literal JSON null body on checkRisk', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: () => Promise.resolve('null'),
    });

    await expect(client.checkRisk({ address: ADDRESS, chainId: 1 }))
      .rejects.toMatchObject({ code: 'API_ERROR' });
  });

  // [R3] expectBody 只拦「空 body」；JSON 字面量 null 走 requireBody 这第二道闸门。
  // 变异验证 m1 曾暴露：去掉 listRules 的 requireBody 后空 body 路径仍被 expectBody
  // 覆盖而测试全绿 —— 这三条用例锁住 requireBody 真正负责的那条路径。
  it('rejects a literal JSON null body on listRules instead of returning no rules', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: () => Promise.resolve('null'),
    });

    const error = await client.listRules().then(() => null, (reason: unknown) => reason);

    expect(error).toBeInstanceOf(FidesOriginError);
    expect(error).toMatchObject({ code: 'API_ERROR' });
    expect((error as Error).message).toContain('Empty response body for rule list');
  });

  it('rejects a literal JSON null body on createRule', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: () => Promise.resolve('null'),
    });

    const error = await client.createRule({
      name: 'audit-rule',
      rule_type: 'PATTERN',
      category: 'audit',
      condition: { pattern: '0xdeadbeef' },
    } as Parameters<FidesOriginClient['createRule']>[0])
      .then(() => null, (reason: unknown) => reason);

    expect(error).toBeInstanceOf(FidesOriginError);
    expect((error as Error).name).not.toBe('TypeError');
    expect((error as Error).message).toContain('Empty response body for rule');
  });

  it('rejects a literal JSON null body on updateRule', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: () => Promise.resolve('null'),
    });

    const error = await client.updateRule('7', { is_active: false } as never)
      .then(() => null, (reason: unknown) => reason);

    expect(error).toBeInstanceOf(FidesOriginError);
    expect((error as Error).name).not.toBe('TypeError');
  });
});

describe('R2 request nonce / replay protection', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // 默认关闭：早于 nonce 改造的后端按旧签名串验签。
  it('sends no nonce by default and signs the legacy payload', async () => {
    const client = newClient();
    mockFetch.mockResolvedValueOnce(jsonResponse({ rules: [], total: 0 }));

    await client.listRules();

    const [url, options] = mockFetch.mock.calls[0];
    const headers = options.headers as Headers;
    expect(headers.get('X-Request-Nonce')).toBeNull();
    expect(client.config.replayProtection).toBe(false);

    const timestamp = headers.get('X-Request-Timestamp') as string;
    const expected = await hmacHex(SECRET, `GET\n${signedPath(url)}\n${timestamp}\n`);
    expect(headers.get('X-Request-Signature')).toBe(expected);
  });

  it('sends a nonce and signs it when replayProtection is enabled', async () => {
    const client = newClient({ replayProtection: true });
    mockFetch.mockResolvedValueOnce(jsonResponse({ rules: [], total: 0 }));

    await client.listRules();

    const [url, options] = mockFetch.mock.calls[0];
    const headers = options.headers as Headers;
    const nonce = headers.get('X-Request-Nonce') as string;
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(client.config.replayProtection).toBe(true);

    const timestamp = headers.get('X-Request-Timestamp') as string;
    const expected = await hmacHex(
      SECRET,
      `GET\n${signedPath(url)}\n${timestamp}\n${nonce}\n`,
    );
    expect(headers.get('X-Request-Signature')).toBe(expected);
  });

  it('includes the request body after the nonce for signed writes', async () => {
    const client = newClient({ replayProtection: true });
    mockFetch.mockResolvedValueOnce(jsonResponse({ id: 1, name: 'audit-rule' }));

    await client.createRule({
      name: 'audit-rule',
      rule_type: 'PATTERN',
      category: 'audit',
      condition: { pattern: '0xdeadbeef' },
    } as Parameters<FidesOriginClient['createRule']>[0]);

    const [url, options] = mockFetch.mock.calls[0];
    const headers = options.headers as Headers;
    const nonce = headers.get('X-Request-Nonce') as string;
    const timestamp = headers.get('X-Request-Timestamp') as string;
    const expected = await hmacHex(
      SECRET,
      `POST\n${signedPath(url)}\n${timestamp}\n${nonce}\n${options.body as string}`,
    );
    expect(headers.get('X-Request-Signature')).toBe(expected);
  });

  // 重试若复用同一 nonce，后端返回 401 "Request replay detected"。
  it('generates a fresh nonce on every retry attempt', async () => {
    const client = newClient({
      replayProtection: true,
      retryConfig: { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
    });
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(jsonResponse({ rules: [], total: 0 }));

    await client.listRules();

    expect(mockFetch).toHaveBeenCalledTimes(3);
    const nonces = mockFetch.mock.calls.map(
      (call) => (call[1].headers as Headers).get('X-Request-Nonce') as string,
    );
    expect(new Set(nonces).size).toBe(3);
    for (const nonce of nonces) expect(nonce).toMatch(/^[0-9a-f]{32}$/);
  });

  it('does not send a nonce on unsigned requests', async () => {
    const client = newClient({ replayProtection: true, hmacSecret: undefined });
    mockFetch.mockResolvedValueOnce(jsonResponse({
      address: ADDRESS, chain: 'ethereum', risk_level: 'low', risk_factors: [],
    }));

    await client.checkRisk({ address: ADDRESS, chainId: 1 });

    const headers = mockFetch.mock.calls[0][1].headers as Headers;
    expect(headers.get('X-Request-Nonce')).toBeNull();
    expect(headers.get('X-Request-Signature')).toBeNull();
  });
});

describe('R1 module-level helpers can sign', () => {
  function batchPayload() {
    return {
      results: [{ address: ADDRESS, chain: 'ethereum', risk_score: 10, risk_level: 'low', risk_factors: [] }],
    };
  }

  beforeEach(() => {
    mockFetch.mockReset();
  });

  // [R1] 后端对 /api/v1/ 下的 POST 强制验签（security.py:547-572）。
  // 模块级 helper 此前只能用 { baseUrl, apiKey } 构造 client，签名恒定缺失。
  it('signs a batch check when an hmacSecret is supplied', async () => {
    mockFetch.mockResolvedValue(jsonResponse(batchPayload()));

    await checkBatchAddresses([ADDRESS], 'api-key', { baseUrl: BASE_URL, hmacSecret: SECRET });

    const headers = mockFetch.mock.calls[0][1].headers as Headers;
    expect(headers.get('X-Request-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(headers.get('X-Request-Timestamp')).toMatch(/^\d+$/);
  });

  it('sends no signature when no hmacSecret is supplied', async () => {
    mockFetch.mockResolvedValue(jsonResponse(batchPayload()));

    await checkBatchAddresses([ADDRESS], 'api-key', { baseUrl: BASE_URL });

    const headers = mockFetch.mock.calls[0][1].headers as Headers;
    expect(headers.get('X-Request-Signature')).toBeNull();
    expect(headers.get('X-Request-Timestamp')).toBeNull();
  });

  // [R1] hmacSecret 必须进缓存键：否则先缓存的无签名 client 会被带签名的调用复用。
  it('keys the client cache on the hmacSecret as well as the api key', async () => {
    vi.resetModules();
    const fresh = await import('./risk');
    mockFetch.mockResolvedValue(jsonResponse(batchPayload()));

    await fresh.checkBatchAddresses([ADDRESS], 'same-key', { baseUrl: BASE_URL });
    expect(fresh.getClientCacheSize()).toBe(1);

    await fresh.checkBatchAddresses([ADDRESS], 'same-key', { baseUrl: BASE_URL, hmacSecret: SECRET });
    expect(fresh.getClientCacheSize()).toBe(2);

    // 同一凭据再次调用必须命中带签名的那个缓存 client。
    await fresh.checkBatchAddresses([ADDRESS], 'same-key', { baseUrl: BASE_URL, hmacSecret: SECRET });
    expect(fresh.getClientCacheSize()).toBe(2);

    const headers = mockFetch.mock.calls[2][1].headers as Headers;
    expect(headers.get('X-Request-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('R5 WebSocket close code mapping', () => {
  class CloseCodeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static instances: CloseCodeWebSocket[] = [];

    readyState = CloseCodeWebSocket.CONNECTING;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onclose: ((event: { code?: number; reason?: string }) => void) | null = null;

    constructor(public url: string) {
      CloseCodeWebSocket.instances.push(this);
    }

    send(payload: string) {
      this.sent.push(payload);
    }

    close() {
      this.readyState = CloseCodeWebSocket.CLOSED;
    }

    open() {
      this.readyState = CloseCodeWebSocket.OPEN;
      this.onopen?.();
    }

    serverClose(code?: number, reason?: string) {
      this.readyState = CloseCodeWebSocket.CLOSED;
      this.onclose?.({ code, reason });
    }
  }

  beforeEach(() => {
    CloseCodeWebSocket.instances = [];
    vi.stubGlobal('window', { WebSocket: CloseCodeWebSocket });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * 返回 { error, ErrorClass }：`vi.resetModules()`（R1 用例）之后动态 import 会拿到
   * 全新的 ./error 模块实例，静态导入的 FidesOriginError 与之不是同一个类对象，
   * 直接 toBeInstanceOf 会误判失败。
   */
  async function connectThenClose(
    code?: number,
    reason?: string,
  ): Promise<{ error: unknown; ErrorClass: new (...args: never[]) => Error }> {
    const { FidesOriginWebSocket } = await import('./websocket');
    const { FidesOriginError: ErrorClass } = await import('./error');
    const socket = new FidesOriginWebSocket({
      url: 'wss://example.test/api/v1/monitor/stream',
      apiKey: 'test-api-key',
      autoReconnect: false,
    });
    const pending = socket.connect();
    const transport = CloseCodeWebSocket.instances[0];
    transport.open();
    transport.serverClose(code, reason);
    const error = await pending.then(() => null, (reason: unknown) => reason);
    return { error, ErrorClass };
  }

  it('reports an authentication close as UNAUTHORIZED with the apiKey hint', async () => {
    const { error, ErrorClass } = await connectThenClose(4001, 'Authentication required');
    expect(error).toBeInstanceOf(ErrorClass);
    expect(error).toMatchObject({ code: 'UNAUTHORIZED' });
    expect((error as Error).message).toContain('Pass an apiKey');
  });

  // [R5] 4001 是复用码：Too many addresses / Invalid address format 也走 4001，
  // 不能再给「请传 apiKey」的指引。
  it('does not blame credentials for a non-auth 4001 reason', async () => {
    const { error } = await connectThenClose(4001, 'Too many addresses');
    expect(error).toMatchObject({ code: 'BAD_REQUEST' });
    expect((error as Error).message).not.toContain('Pass an apiKey');
    expect((error as Error).message).toContain('Too many addresses');
  });

  it('maps 4009 to a request error instead of a transport error', async () => {
    const { error } = await connectThenClose(4009, 'Authentication message too large');
    expect(error).toMatchObject({ code: 'BAD_REQUEST' });
    expect((error as Error).message).toContain('too large');
  });

  it('maps 1011 to a server error instead of a transport error', async () => {
    const { error } = await connectThenClose(1011, 'Authentication unavailable');
    expect(error).toMatchObject({ code: 'SERVER_ERROR' });
  });

  // 回归护栏：无 close code 时仍必须是通用传输错误（websocket.test.ts 依赖此措辞）。
  it('still reports a code-less close as a generic transport error', async () => {
    const { error } = await connectThenClose(undefined, undefined);
    expect(error).toMatchObject({ code: 'NETWORK_ERROR' });
    expect((error as Error).message).toContain('closed before opening');
  });
});
