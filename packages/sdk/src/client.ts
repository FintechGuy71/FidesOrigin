import { DEFAULT_API_BASE_URL } from "./config";
import { isAddress, getAddress } from "ethers";
import {
  RiskCheckInput,
  BatchRiskCheckInput,
  RiskCheckResult,
  BatchRiskCheckResult,
  DashboardStats,
  ComplianceRule,
  WebSocketConfig,
  FidesOriginConfig,
  FidesOriginClientConfig,
  Chain,
  RiskLevel,
  RiskCheckOptions,
  ScreeningScope,
  BatchRiskCheckRequest,
  BatchRiskCheckResponse,
  AddressRisk,
  Rule,
  RuleListOptions,
  RuleListResponse,
  CreateRuleRequest,
  UpdateRuleRequest,
} from "./types";
import { FidesOriginWebSocket } from "./websocket";
import { sanitizeApiKey } from "./utils";
import { toAddressRisk, toBatchRiskCheckResponse } from "./risk-mapper";
import { scopedBatch, scopedResult } from './screening';
import { normalizeRule, normalizeRuleList } from "./rule-mapper";

import { FidesOriginError } from "./error";
import type { ErrorCode } from "./error";

// ─── Error Codes (re-export from error.ts for backward compatibility) ────────

export type FidesOriginErrorCode = ErrorCode;

// ─── Retry Configuration ─────────────────────────────────────────────────────

export interface RetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retryableStatusCodes: number[];
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  retryableStatusCodes: [408, 429, 500, 502, 503, 504],
};

/** Maximum valid EIP-155 chain ID (uint32 max) */
const MAX_EIP155_CHAIN_ID = 0xffffffff;

// ─── HTTP Status to Error Code Mapping ───────────────────────────────────────

function getErrorCode(status: number): ErrorCode {
  switch (status) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN"; // [AUDIT FIX 2026-09-18 R3-L11] 原 403 落 API_ERROR→500 被误重试
    case 404:
      return "NOT_FOUND";
    case 429:
      return "RATE_LIMITED";
    case 500:
    case 502:
    case 503:
    case 504:
      return "SERVER_ERROR";
    default:
      return "API_ERROR";
  }
}

// ─── Safe URL Builder ────────────────────────────────────────────────────────

function buildUrl(baseUrl: string, path: string, params?: Record<string, string>): string {
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${base}${cleanPath}`);
  if (params) {
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      searchParams.set(key, value);
    }
    url.search = searchParams.toString();
  }
  return url.toString();
}

// ─── Signal Merging Utility (H-02) ───────────────────────────────────────────

/**
 * Merge external AbortSignal (caller-provided) with our timeout signal.
 * If either aborts, the resulting signal will be aborted.
 */
function mergeSignals(...signals: (AbortSignal | undefined | null)[]): AbortSignal {
  const controller = new AbortController();
  const onAbort = (reason?: unknown) => {
    if (!controller.signal.aborted) {
      controller.abort(reason);
    }
  };
  for (const sig of signals) {
    if (!sig) continue;
    if (sig.aborted) {
      onAbort((sig as any).reason);
      break;
    }
    sig.addEventListener("abort", () => onAbort((sig as any).reason), { once: true });
  }
  return controller.signal;
}

interface SigningInput {
  secret: string;
  method: string;
  path: string;
  body?: string;
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new FidesOriginError("Web Crypto HMAC is unavailable in this runtime", "CONFIG_ERROR");
  }
  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * [R2] 一次性请求 nonce（128 bit 随机）。
 *
 * 后端把 nonce 纳入签名串并用 Redis SET NX EX 300 去重
 * （backend/app/core/security.py:447-450、:576、:611-620），未携带 nonce 的
 * 签名请求在 ±300s 窗口内可被原样重放。SDK 此前从不发送 nonce，
 * 后端为此专门加的防重放能力对 SDK 流量完全未生效。
 *
 * 必须在「每次尝试」内重新生成：重试若复用同一 nonce，后端会返回
 * 401 "Request replay detected"。
 */
function generateNonce(): string {
  if (!globalThis.crypto?.getRandomValues) {
    throw new FidesOriginError(
      "Web Crypto is unavailable; cannot generate a request nonce",
      "CONFIG_ERROR",
    );
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ─── Sensitive Data Redaction (M-01) ─────────────────────────────────────────

const SENSITIVE_PATTERNS: Array<{ re: RegExp; repl: string }> = [
  // Bearer tokens / API keys (header style)
  { re: /[Bb]earer\s+[A-Za-z0-9._\-]{8,}/g, repl: "Bearer [REDACTED]" },
  { re: /(api[_-]?key|apikey|token|secret|password|authorization)["'\s:=]+[A-Za-z0-9._\-\/+]{6,}/gi, repl: "$1: [REDACTED]" },
  // Long hex strings (possible keys / addresses)
  { re: /\b0x[a-fA-F0-9]{32,}\b/g, repl: "0x[REDACTED]" },
  // Email addresses
  { re: /[\w.+-]+@[\w-]+\.[\w.-]+/g, repl: "[EMAIL REDACTED]" },
];

function redactSecrets(input: string): string {
  let out = input;
  for (const { re, repl } of SENSITIVE_PATTERNS) {
    out = out.replace(re, repl);
  }
  return out;
}

// ─── Retry Logic ─────────────────────────────────────────────────────────────

/**
 * fetchWithRetry
 * [H-02 修复] 增加超时控制（默认 15s），通过 AbortController 实现
 * [M-01 修复] 错误信息中不直接回显原始响应体，并对其中敏感信息做脱敏
 */
async function fetchWithRetry<T>(
  url: string,
  options: RequestInit,
  retryConfig: RetryConfig,
  apiKey?: string,
  timeoutMs: number = 15000,
  signing?: SigningInput,
  extraHeaders?: Record<string, string>,
  debug?: boolean,
  requestOptions?: { expectBody?: string; replayProtection?: boolean },
): Promise<T> {
  const { maxRetries, baseDelayMs, maxDelayMs, retryableStatusCodes } = retryConfig;
  const expectBody = requestOptions?.expectBody;
  const replayProtection = requestOptions?.replayProtection === true;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    // [H-02 修复] 为每次请求创建独立的超时控制器
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), timeoutMs);

    try {
      const headers = new Headers({
        "Content-Type": "application/json",
        ...(apiKey ? { "X-API-Key": apiKey } : {}),
      });

      // [Fix] Properly handle HeadersInit: Headers object, string[][], or Record
      if (options.headers) {
        const userHeaders = new Headers(options.headers);
        userHeaders.forEach((value, key) => headers.set(key, value));
      }

      // [P2-6] config.headers 被文档化但此前被忽略 —— 现在合并进每个请求
      if (extraHeaders) {
        for (const [key, value] of Object.entries(extraHeaders)) {
          headers.set(key, value);
        }
      }

      if (signing) {
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const body = signing.body ?? "";
        // [R2] nonce 必须在每次尝试内重新生成（见 generateNonce 注释）。
        const nonce = replayProtection ? generateNonce() : undefined;
        const payload = nonce
          ? `${signing.method.toUpperCase()}\n${signing.path}\n${timestamp}\n${nonce}\n${body}`
          : `${signing.method.toUpperCase()}\n${signing.path}\n${timestamp}\n${body}`;
        headers.set("X-Request-Timestamp", timestamp);
        if (nonce) headers.set("X-Request-Nonce", nonce);
        headers.set("X-Request-Signature", await hmacSha256Hex(signing.secret, payload));
      }

      // 合并调用方传入的 signal 与我们的超时 signal，任一触发都会中止请求
      const finalSignal = mergeSignals(options.signal, timeoutController.signal);

      // [Fix] Explicitly build RequestInit to avoid spreading untrusted fields
      const fetchOptions: RequestInit = {
        method: options.method || 'GET',
        body: options.body,
        signal: finalSignal,
        headers,
      };

      if (debug) {
        console.log('[FidesOriginClient]', fetchOptions.method || 'GET', url);
      }

      const response = await fetch(url, fetchOptions);

      if (debug) {
        console.log('[FidesOriginClient] <-', response.status, url);
      }

      if (!response.ok) {
        // [M-01 修复] 读取响应体但在错误消息中仅保留脱敏后的简短预览，不向调用方暴露敏感内容
        let errorBody = "";
        try {
          errorBody = await response.text();
        } catch {
          /* ignore */
        }

        const safePreview = errorBody.slice(0, 200).replace(/[\r\n]+/g, " ");
        const redacted = redactSecrets(safePreview);

        const err = new FidesOriginError(
          `API error ${response.status}${redacted ? `: ${redacted}` : ""}`,
          getErrorCode(response.status),
          { status: response.status }
        );
        // [P1-6] rawBody 只保留脱敏且截断后的副本：原始响应体可能含 API key、
        // 监控地址或内部堆栈，转发到日志/Sentry 会造成敏感信息外泄。
        Object.defineProperty(err, "rawBody", {
          value: redactSecrets(errorBody.slice(0, 500)),
          enumerable: false,
          writable: false,
          configurable: false,
        });

        throw err;
      }

      // [AUDIT FIX 2026-09-18 R3-M17] 204/空 body 时 response.json() 抛
      // SyntaxError 会落入 NETWORK_ERROR 重试 → 实际成功的 DELETE 被重试。
      const text = response.status === 204 ? "" : await response.text();
      if (!text) {
        // [R7] 调用方声明必须有响应体时，空 body 直接抛带真实状态码的 SDK 错误。
        // 此前统一返回 undefined：mapper 解引用抛裸 TypeError（消费方的
        // `err instanceof FidesOriginError` 判定失败、err.code/err.status 全为
        // undefined），normalizeRuleList 则静默产出「没有规则」的空列表。
        if (expectBody) {
          throw new FidesOriginError(
            `Empty response body for ${expectBody}`,
            "API_ERROR",
            { status: response.status },
          );
        }
        return undefined as T;
      }
      // [P2-3] 解析失败是响应契约问题，不是网络故障：单独捕获，抛 API_ERROR 并带上
      // 真实状态码，且不进入可重试分支（API_ERROR 不在 retryableStatusCodes 内）。
      try {
        return JSON.parse(text) as T;
      } catch {
        const preview = redactSecrets(text.slice(0, 200).replace(/[\r\n]+/g, " "));
        throw new FidesOriginError(
          `API error ${response.status}${preview ? `: ${preview}` : ": response body is not valid JSON"}`,
          "API_ERROR",
          { status: response.status }
        );
      }
    } catch (error) {
      if (error instanceof FidesOriginError) {
        lastError = error;
      } else if (error instanceof Error) {
        // [Fix] AbortError from fetch (timeout or user cancel). TimeoutError is not a DOM standard.
        if (error.name === 'AbortError') {
          if (timeoutController.signal.aborted && !options.signal?.aborted) {
            lastError = new FidesOriginError(
              `Request timeout after ${timeoutMs}ms`,
              "TIMEOUT"
            );
          } else {
            lastError = new FidesOriginError(
              `Request aborted: ${error.message}`,
              "NETWORK_ERROR"
            );
          }
        } else {
          lastError = new FidesOriginError(
            `Network error: ${error.message}`,
            "NETWORK_ERROR"
          );
        }
      } else {
        const normalizedMessage = typeof error === 'string' ? error : 'Unknown non-Error exception';
        lastError = new FidesOriginError(normalizedMessage, "UNKNOWN");
      }

      const method = (options.method || 'GET').toUpperCase();
      const idempotent = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
      const isTimeout = lastError instanceof FidesOriginError && lastError.code === 'TIMEOUT';
      const isNetworkFailure = lastError instanceof FidesOriginError
        && lastError.code === 'NETWORK_ERROR'
        && !options.signal?.aborted;

      // Writes are not retried by default: a timeout/5xx may happen after the
      // server committed, and replaying create/update/delete is not idempotent.
      const shouldRetry = attempt < maxRetries
        && idempotent
        && lastError instanceof FidesOriginError
        && (retryableStatusCodes.includes(lastError.status) || isTimeout || isNetworkFailure);

      if (!shouldRetry) break;

      // Exponential backoff with jitter
      const delay = Math.min(
        baseDelayMs * Math.pow(2, attempt) + Math.random() * 1000,
        maxDelayMs
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    } finally {
      // [H-02 修复] 确保超时定时器被清理，避免内存泄漏与事件循环堆积
      clearTimeout(timer);
    }
  }

  throw lastError || new FidesOriginError("Request failed", "UNKNOWN");
}

// ─── Standalone Validation Functions ─────────────────────────────────────────

export function isValidAddress(address: string): boolean {
  return isAddress(address);
}

export function validateAddress(address: string): string {
  if (!isValidAddress(address)) {
    throw new FidesOriginError("Invalid Ethereum address", "INVALID_ADDRESS");
  }
  return getAddress(address);
}

function screeningParams({ asset, operation }: ScreeningScope): ScreeningScope {
  if (operation !== undefined && operation !== 'transfer' && operation !== 'screen') {
    throw new FidesOriginError('Unsupported screening operation', 'BAD_REQUEST');
  }
  if (operation === 'transfer' && !asset) {
    throw new FidesOriginError('Transfer screening requires an explicit asset', 'BAD_REQUEST');
  }
  return {
    ...(asset !== undefined ? { asset: asset === 'native' ? asset : validateAddress(asset) } : {}),
    ...(operation !== undefined ? { operation } : {}),
  };
}

/** Preserve the Ethereum default only for the original convenience methods. */
function convenienceChain({ chain, operation, asset }: RiskCheckOptions): number | string {
  if (chain === undefined && (operation !== undefined || asset !== undefined)) {
    throw new FidesOriginError('Scoped screening requires an explicit chain', 'INVALID_CHAIN_ID');
  }
  return chain ?? 1;
}

/**
 * [M-03 修复] 严格校验 chainId：
 * - 字符串必须为纯数字串（拒绝 "1evil"、"1e5" 等被 parseInt 截断的输入）
 * - 数字必须为整数（拒绝 1.5）
 * - 必须落在合理的 EVM chainId 范围内
 */
// ─── Chain Name → Chain ID Mapping (C-02 fix) ──────────────────────────────

const CHAIN_NAME_TO_ID: Record<string, number> = {
  ethereum: 1,
  sepolia: 11155111,
  polygon: 137,
  bsc: 56,
  arbitrum: 42161,
  optimism: 10,
  base: 8453,
  zksync: 324,
  linea: 59144,
};

/**
 * [P2-4] The request builder maps a chain ID back to a chain *name* for the
 * backend `chain` query parameter, so an ID without a name can never be sent.
 * The helper therefore accepts exactly the chain IDs the client can address.
 */
const KNOWN_CHAIN_IDS = new Set<number>(Object.values(CHAIN_NAME_TO_ID));

const CHAIN_ID_TO_NAME = Object.fromEntries(
  Object.entries(CHAIN_NAME_TO_ID).map(([name, id]) => [id, name]),
) as Record<number, string>;

function getChainName(chainId: number): Chain {
  const name = CHAIN_ID_TO_NAME[chainId];
  if (!name) {
    throw new FidesOriginError(`Unsupported chain ID: ${chainId}`, "INVALID_CHAIN_ID");
  }
  return name as Chain;
}

export function isValidChainId(chainId: number | string): boolean {
  let id: number;
  if (typeof chainId === "string") {
    // Check known chain names first
    const lower = chainId.toLowerCase();
    if (CHAIN_NAME_TO_ID[lower] !== undefined) {
      return CHAIN_NAME_TO_ID[lower] > 0;
    }
    // 仅允许纯数字字符串
    if (!/^\d+$/.test(chainId)) return false;
    id = Number(chainId);
  } else {
    if (!Number.isInteger(chainId)) return false;
    id = chainId;
  }
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (id > MAX_EIP155_CHAIN_ID) return false;
  // [P2-4] 只放行能被映射成后端 chain 参数的 chainId —— 与请求构造器保持一致
  return KNOWN_CHAIN_IDS.has(id);
}

/**
 * Resolve a chain name to the chain ID used by the client.
 *
 * @throws {FidesOriginError} INVALID_CHAIN_ID when the chain is not supported
 */
export function resolveChainId(chain: string): number {
  const id = CHAIN_NAME_TO_ID[chain.toLowerCase()];
  if (id === undefined) {
    throw new FidesOriginError(`Unsupported chain: ${chain}`, "INVALID_CHAIN_ID");
  }
  return id;
}

export function validateChainId(chainId: number | string): number {
  if (!isValidChainId(chainId)) {
    throw new FidesOriginError("Invalid chain ID", "INVALID_CHAIN_ID");
  }
  if (typeof chainId === "string") {
    const lower = chainId.toLowerCase();
    if (CHAIN_NAME_TO_ID[lower] !== undefined) {
      return CHAIN_NAME_TO_ID[lower];
    }
    return Number(chainId);
  }
  return chainId;
}

export function isValidAmount(amount: string): boolean {
  if (!amount || typeof amount !== "string") return false;
  return /^\d+(\.\d+)?$/.test(amount);
}

export function validateAmount(amount: string): string {
  if (!isValidAmount(amount)) {
    throw new FidesOriginError("Invalid amount format", "INVALID_AMOUNT");
  }
  return amount;
}

// ─── Response Body Guard ───────────────────────────────────────────────────

/**
 * [P2-2] An empty (or 204) response must never surface as a raw TypeError
 * downstream — the mapper would dereference `undefined`.
 */
function requireBody<T>(value: T | undefined | null, context: string): T {
  if (value === undefined || value === null) {
    throw new FidesOriginError(`Empty response body for ${context}`, "API_ERROR");
  }
  return value;
}

// ─── Dashboard Response Shapes ──────────────────────────────────────────────

interface DashboardMetricResponse {
  value: number | null;
  change: number | null;
}

interface DashboardSummaryResponse {
  today_blocked?: DashboardMetricResponse;
  risk_addresses?: DashboardMetricResponse & {
    high?: number | null;
    release_status?: string;
    expires_at?: string | null;
  };
  compliance_rate?: DashboardMetricResponse;
  monitored_transactions?: DashboardMetricResponse;
  generated_at?: string;
}

function dashboardCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// ─── FidesOriginClient ───────────────────────────────────────────────────────

export class FidesOriginClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly retryConfig: RetryConfig;
  private readonly wsUrl: string;
  private readonly timeoutMs: number;
  private readonly hmacSecret?: string;
  private readonly debug: boolean;
  private readonly extraHeaders: Record<string, string>;
  private readonly replayProtection: boolean;

  /**
   * Public readonly config accessor.
   *
   * [P2-7] Secrets are never returned in plaintext: the API key is sanitized
   * and the HMAC secret is reduced to a boolean flag.
   */
  get config(): FidesOriginClientConfig {
    const headers = Object.fromEntries(Object.entries(this.extraHeaders).filter(
      ([key]) => !/^(authorization|proxy-authorization|cookie|x-api-key)$/i.test(key.trim())
    ));
    return {
      baseUrl: this.baseUrl,
      apiKey: this.apiKey ? sanitizeApiKey(this.apiKey) : undefined,
      hmacSecret: this.hmacSecret !== undefined,
      timeout: this.timeoutMs,
      debug: this.debug,
      replayProtection: this.replayProtection,
      retryConfig: this.retryConfig,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
    };
  }

  constructor(config: FidesOriginConfig & { timeoutMs?: number } = {}) {
    // [LOW-24 FIX] baseUrl 必须显式配置，不再提供默认生产 URL
    this.baseUrl = (config.baseUrl || DEFAULT_API_BASE_URL).replace(/\/$/, "");
    if (!this.baseUrl) {
      throw new FidesOriginError(
        "[FidesOriginClient] baseUrl is required. No default URL is provided to prevent accidental production calls. " +
        'Example: { baseUrl: \"https://fidesorigin.com\" }',
        "CONFIG_ERROR"
      );
    }
    this.apiKey = config.apiKey;
    this.hmacSecret = config.hmacSecret;
    // [P2-6] headers / debug 此前被文档化但从未生效
    this.debug = config.debug === true;
    this.extraHeaders = { ...(config.headers ?? {}) };
    // [R2] opt-in：默认关闭，早于 nonce 改造的后端会拒绝带 nonce 的签名。
    this.replayProtection = config.replayProtection === true;
    this.retryConfig = {
      ...DEFAULT_RETRY_CONFIG,
      ...config.retryConfig,
    };
    this.wsUrl = this.baseUrl.replace(/^https/i, "wss").replace(/^http/i, "ws") + "/api/v1/monitor/stream";
    this.timeoutMs = config.timeoutMs ?? config.timeout ?? 30000;

    const { maxRetries, baseDelayMs, maxDelayMs, retryableStatusCodes } = this.retryConfig;
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new FidesOriginError('retryConfig.maxRetries must be a non-negative integer', 'CONFIG_ERROR');
    }
    if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0 || !Number.isFinite(maxDelayMs) || maxDelayMs < baseDelayMs) {
      throw new FidesOriginError('retryConfig delays must be finite and maxDelayMs >= baseDelayMs >= 0', 'CONFIG_ERROR');
    }
    if (!Array.isArray(retryableStatusCodes) || retryableStatusCodes.some(code => !Number.isInteger(code) || code < 100 || code > 599)) {
      throw new FidesOriginError('retryConfig.retryableStatusCodes must contain valid HTTP statuses', 'CONFIG_ERROR');
    }
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new FidesOriginError('timeoutMs must be finite and positive', 'CONFIG_ERROR');
    }

    // [H-01 修复] 浏览器/Worker 环境下，禁止使用服务端 Secret API Key
    // [P2-5] 后端没有 pk_（公开令牌）概念，允许 pk_ 开头只是自造的服务端能力。
    // 因此浏览器端一律要求走后端代理：代理在服务端注入 X-API-Key / HMAC 签名。
    const isBrowser =
      typeof window !== 'undefined' &&
      typeof window.document !== 'undefined' &&
      typeof window.document.createElement === 'function';

    if (isBrowser && this.apiKey) {
      throw new FidesOriginError(
        "[FidesOriginClient] API keys must never be used in browser environments. " +
        "Route requests through a backend proxy that injects the X-API-Key header server-side.",
        "UNAUTHORIZED"
      );
    }
    if (isBrowser && this.hmacSecret) {
      throw new FidesOriginError(
        "[FidesOriginClient] hmacSecret must never be used in a browser environment. " +
        "Route requests through a backend proxy.",
        "UNAUTHORIZED"
      );
    }
  }

  private signingFor(method: string, path: string, body = ""): SigningInput | undefined {
    if (!this.hmacSecret) return undefined;
    return { secret: this.hmacSecret, method, path, body };
  }

  // ─── Risk Assessment ─────────────────────────────────────────────────────

  /**
   * 单地址风险查询
   */
  async checkRisk(input: RiskCheckInput): Promise<RiskCheckResult> {
    const account = validateAddress(input.address);
    const chainId = validateChainId(input.chainId);

    const scope = {
      chain: getChainName(chainId),
      ...screeningParams(input),
    };
    const params: Record<string, string> = { ...scope };
    if (input.amount !== undefined && input.amount !== null) {
      params.amount = validateAmount(input.amount);
    }

    const result = requireBody(
      await fetchWithRetry<RiskCheckResult>(
        buildUrl(this.baseUrl, '/api/v1/address/' + account + '/risk', params),
        { method: 'GET', signal: input.signal },
        this.retryConfig,
        this.apiKey,
        this.timeoutMs,
        undefined,
        this.extraHeaders,
        this.debug,
        { expectBody: 'address risk', replayProtection: this.replayProtection }
      ),
      'address risk'
    );
    return scopedResult(result, account, scope);
  }

  /**
   * 批量风险查询
   */
  async batchCheckRisk(input: BatchRiskCheckInput): Promise<BatchRiskCheckResult> {
    const addresses = input.addresses.map(validateAddress);
    const chainId = validateChainId(input.chainId);
    const scope = screeningParams(input);

    const body: BatchRiskCheckRequest = {
      chainId,
      addresses,
      ...scope,
      ...(input.amount ? { amount: validateAmount(input.amount) } : {}),
    };

    const path = '/api/v1/address/batch-check';
    const serializedBody = JSON.stringify(body);
    const result = requireBody(
      await fetchWithRetry<BatchRiskCheckResult>(
        buildUrl(this.baseUrl, path),
        { method: 'POST', body: serializedBody, signal: input.signal },
        this.retryConfig,
        this.apiKey,
        this.timeoutMs,
        this.signingFor('POST', path, serializedBody),
        this.extraHeaders,
        this.debug,
        { expectBody: 'batch risk', replayProtection: this.replayProtection }
      ),
      'batch risk'
    );
    return scopedBatch(result, addresses, { chain: getChainName(chainId), ...scope });
  }

  /**
   * 查询某地址的最新风险快照
   *
   * @param address - Address to assess
   * @param options - Optional abort signal and chain (defaults to Ethereum)
   */
  async getAddressRisk(
    address: string,
    options?: RiskCheckOptions
  ): Promise<AddressRisk> {
    return this.checkAddress(address, options);
  }

  // ─── Dashboard / Stats ───────────────────────────────────────────────────

  /**
   * Requires an admin session. Older self-hosted deployments can select 'summary'.
   */
  async getDashboardStats(endpoint: 'stats' | 'summary' = 'stats'): Promise<DashboardStats> {
    const path = endpoint === 'summary' ? '/api/v1/dashboard/summary' : '/api/v1/dashboard/stats';
    const raw = requireBody(
      await fetchWithRetry<DashboardSummaryResponse>(
        buildUrl(this.baseUrl, path),
        { method: 'GET' },
        this.retryConfig,
        undefined,
        this.timeoutMs,
        undefined,
        this.extraHeaders,
        this.debug,
        { expectBody: 'dashboard summary', replayProtection: this.replayProtection }
      ),
      'dashboard summary'
    );

    const release = raw.risk_addresses;
    const current = release?.release_status === 'current'
      && typeof release.expires_at === 'string' && Date.parse(release.expires_at) > Date.now();
    const riskAddresses = current ? dashboardCount(release.value) : null;
    const high = dashboardCount(release?.high);
    return {
      todayBlocked: dashboardCount(raw.today_blocked?.value),
      todayBlockedChange: raw.today_blocked?.change ?? null,
      riskAddresses,
      riskAddressesChange: riskAddresses === null ? null : release?.change ?? null,
      complianceRate: raw.compliance_rate?.value ?? null,
      complianceRateChange: raw.compliance_rate?.change ?? null,
      monitoredTransactions: dashboardCount(raw.monitored_transactions?.value),
      monitoredTransactionsChange: raw.monitored_transactions?.change ?? null,
      highRiskCount: riskAddresses !== null && high !== null && high <= riskAddresses ? high : null,
      lastUpdated: raw.generated_at ?? null,
    };
  }

  // ─── Compliance Rules ────────────────────────────────────────────────────

  /** Collect all matching rules unless a page, offset or page size was requested. */
  async getRules(options: RuleListOptions = {}): Promise<Rule[]> {
    const filters = { ...options };
    const first = await this.listRules(filters);
    if (filters.page !== undefined || filters.offset !== undefined ||
        filters.pageSize !== undefined || filters.limit !== undefined) return first.rules;
    const { total, limit } = first;
    if (!Number.isSafeInteger(total) || total < 0 || total > limit * 10000 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new FidesOriginError('Invalid rule pagination metadata', 'API_ERROR');
    }
    const rules: Rule[] = [];
    const seen = new Set<string>();
    const pages = Math.max(1, Math.ceil(total / limit));
    for (let page = 1; page <= pages; page++) {
      const result = page === 1 ? first : await this.listRules({ ...filters, page, pageSize: limit });
      if (result.page !== page || result.total !== total || result.limit !== limit ||
          result.rules.length !== Math.min(limit, total - rules.length)) {
        throw new FidesOriginError('Inconsistent rule pagination', 'API_ERROR');
      }
      for (const rule of result.rules) {
        if (seen.has(rule.id)) throw new FidesOriginError('Duplicate rule across pages', 'API_ERROR');
        seen.add(rule.id);
        rules.push(rule);
      }
    }
    return rules;
  }

  /** List compliance rules. Both the gateway and FastAPI accept these parameters. */
  async listRules(options: RuleListOptions = {}): Promise<RuleListResponse> {
    const params: Record<string, string> = {};

    if (options.status !== undefined && !['active', 'inactive'].includes(options.status)) {
      throw new FidesOriginError(
        "The backend only supports active/inactive rule filtering; 'draft' cannot be requested.",
        'BAD_REQUEST'
      );
    }

    if (options.activeOnly !== undefined) {
      if (typeof options.activeOnly !== 'boolean' || options.status !== undefined) {
        throw new FidesOriginError('Use either status or a boolean activeOnly', 'BAD_REQUEST');
      }
      params.active_only = String(options.activeOnly);
    }
    if (options.status) params.status = options.status;
    if (options.category) params.category = options.category;
    if (options.ruleType) params.rule_type = options.ruleType;

    if ((options.pageSize !== undefined && options.limit !== undefined)
        || (options.offset !== undefined && options.page !== undefined)) {
      throw new FidesOriginError('Use pageSize or limit and page or offset', 'BAD_REQUEST');
    }
    const pageSize = options.pageSize ?? options.limit ?? 20;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      throw new FidesOriginError('Page size must be an integer between 1 and 100', 'BAD_REQUEST');
    }
    const offset = options.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % pageSize !== 0) {
      throw new FidesOriginError('Offset must be a non-negative multiple of page size', 'BAD_REQUEST');
    }
    const page = options.page ?? (offset / pageSize + 1);
    if (!Number.isInteger(page) || page < 1 || page > 10000) {
      throw new FidesOriginError('Page must be an integer between 1 and 10000', 'BAD_REQUEST');
    }
    params.page_size = String(pageSize);
    params.page = String(page);

    const query = new URLSearchParams(params).toString();
    const path = '/api/v1/rules/' + (query ? `?${query}` : '');
    const response = await fetchWithRetry<any>(
      buildUrl(this.baseUrl, path),
      { method: 'GET' },
      this.retryConfig,
      this.apiKey,
      this.timeoutMs,
      this.signingFor('GET', path),
      this.extraHeaders,
      this.debug,
      { expectBody: 'rule list', replayProtection: this.replayProtection }
    );
    // [R3] 空 body 此前被 normalizeRuleList 静默映射成 { rules: [], total: 0 }，
    // 调用方会把「后端没给数据」当成「没有规则」。
    const body = requireBody(response, 'rule list');
    // Older servers may silently return a different population, even for an empty page.
    const expected = options.status ?? (options.activeOnly === false ? 'all' : 'active');
    const needsEcho = expected === 'inactive' || (expected === 'all' && Array.isArray(body.rules));
    if ((body.applied_status !== undefined || needsEcho) && body.applied_status !== expected) {
      throw new FidesOriginError('Server did not confirm the requested rule status', 'API_ERROR');
    }
    if ((body.page !== undefined && body.page !== page) ||
        ((options.pageSize !== undefined || options.limit !== undefined) &&
          (body.limit ?? body.page_size) !== undefined && (body.limit ?? body.page_size) !== pageSize)) {
      throw new FidesOriginError('Server did not honor the requested rule page', 'API_ERROR');
    }
    const result = normalizeRuleList(body);
    if (options.status && result.rules.some(rule => rule.status !== options.status)) {
      throw new FidesOriginError('Server did not honor the requested rule status', 'API_ERROR');
    }
    return result;
  }

  async createRule(req: CreateRuleRequest): Promise<Rule> {
    if (!req || typeof req !== 'object') {
      throw new FidesOriginError('Invalid create rule request', 'BAD_REQUEST');
    }
    if (req.conditions !== undefined || req.actions !== undefined) {
      throw new FidesOriginError('Legacy conditions/actions are not executable by the backend', 'NON_EXECUTABLE_RULE');
    }
    if (!req.rule_type || !req.category || !req.condition) {
      throw new FidesOriginError('rule_type, category and condition are required', 'BAD_REQUEST');
    }
    const strategies = new Set([
      'reported_address', 'high_frequency_transactions', 'new_address',
      'large_amount_transfer', 'sanctioned_list', 'scam_list',
    ]);
    /* [Audit 2026-12-07 #18 P3] 这个守卫此前比后端严格：后端只对三个内置策略名
       （high_frequency_transactions / new_address / large_amount_transfer）
       要求阈值校验（backend/app/schemas.py:347-360），其余 name 只要配一个
       非空 condition 就能创建。SDK 却要求 name 必须是 6 个注册策略之一，
       否则必须显式写 condition.always_apply=true → 自定义规则根本创建不了。
       现在放宽为「注册策略名 或 非空 condition」，与后端口径一致。 */
    const hasCondition =
      req.condition && typeof req.condition === 'object' && Object.keys(req.condition).length > 0;
    if (!strategies.has(req.name) && !hasCondition) {
      throw new FidesOriginError(
        'Rule needs a registered strategy name or a non-empty condition',
        'NON_EXECUTABLE_RULE'
      );
    }
    const aliases: Record<string, string> = {
      custom: 'PATTERN', sanctions: 'PATTERN', threat_intelligence: 'PATTERN',
      transaction_monitoring: 'THRESHOLD',
    };
    const ruleType = aliases[req.rule_type.toLowerCase()] || req.rule_type.toUpperCase();
    if (!['PATTERN', 'THRESHOLD', 'ML_MODEL', 'MANUAL'].includes(ruleType)) {
      throw new FidesOriginError('rule_type must be PATTERN, THRESHOLD, ML_MODEL or MANUAL', 'BAD_REQUEST');
    }
    const path = '/api/v1/rules/';
    const body = JSON.stringify({ ...req, rule_type: ruleType });
    const response = await fetchWithRetry<any>(
      buildUrl(this.baseUrl, path),
      { method: 'POST', body },
      this.retryConfig,
      this.apiKey,
      this.timeoutMs,
      this.signingFor('POST', path, body),
      this.extraHeaders,
      this.debug,
      { expectBody: 'rule', replayProtection: this.replayProtection }
    );
    // [R3] 空 body 此前让 normalizeRule(undefined) 抛裸 TypeError（读 raw.id）。
    return normalizeRule(requireBody(response, 'rule'));
  }

  async updateRule(id: string, req: UpdateRuleRequest): Promise<Rule> {
    if (!id) {
      throw new FidesOriginError('Rule id is required', 'BAD_REQUEST');
    }
    if (req.conditions !== undefined || req.actions !== undefined) {
      throw new FidesOriginError('Legacy conditions/actions are not executable by the backend', 'NON_EXECUTABLE_RULE');
    }
    const path = `/api/v1/rules/${encodeURIComponent(id)}`;
    const body = JSON.stringify(req || {});
    const response = await fetchWithRetry<any>(
      buildUrl(this.baseUrl, path),
      { method: 'PATCH', body },
      this.retryConfig,
      this.apiKey,
      this.timeoutMs,
      this.signingFor('PATCH', path, body),
      this.extraHeaders,
      this.debug,
      { expectBody: 'rule', replayProtection: this.replayProtection }
    );
    // [R3] 同 createRule：空 body 不得抛裸 TypeError。
    return normalizeRule(requireBody(response, 'rule'));
  }

  async deleteRule(id: string): Promise<void> {
    if (!id) {
      throw new FidesOriginError('Rule id is required', 'BAD_REQUEST');
    }
    const path = `/api/v1/rules/${encodeURIComponent(id)}`;
    await fetchWithRetry<void>(
      buildUrl(this.baseUrl, path),
      { method: 'DELETE' },
      this.retryConfig,
      this.apiKey,
      this.timeoutMs,
      this.signingFor('DELETE', path),
      this.extraHeaders,
      this.debug,
      { replayProtection: this.replayProtection }
    );
  }

  /** Check single address risk. */
  async checkAddress(address: string, options: RiskCheckOptions = {}): Promise<AddressRisk> {
    return toAddressRisk(await this.checkRisk({
      address,
      chainId: convenienceChain(options),
      asset: options.asset,
      operation: options.operation,
      signal: options.signal,
    }));
  }

  /** Check multiple addresses (alias for batchCheckRisk) */
  async checkBatchAddresses(input: RiskCheckOptions & { addresses: string[]; detailed?: boolean }): Promise<BatchRiskCheckResponse> {
    /* [D2 Fix] 既有类型不一致：batchCheckRisk 返回 BatchRiskCheckResult，
       而本别名对外契约是 BatchRiskCheckResponse（同一后端 /address/search
       载荷的两种命名视图）。旧构建用 noEmitOnError:false 容忍了这个错误，
       tsup 的严格 dts 构建会拦截。此处显式调和，不改运行时行为。 */
    const result = await this.batchCheckRisk({
      addresses: input.addresses,
      chainId: convenienceChain(input),
      asset: input.asset,
      operation: input.operation,
      signal: input.signal,
    });
    return toBatchRiskCheckResponse(result);
  }

  createWebSocket(config: WebSocketConfig = {}): FidesOriginWebSocket {
    const { addresses, subscriptions, ...options } = config;
    const url = new URL(options.url || this.wsUrl);
    if (addresses !== undefined) {
      if (!Array.isArray(addresses) || addresses.length === 0 || addresses.length > 100) {
        throw new FidesOriginError('addresses must contain 1-100 EVM addresses', 'BAD_REQUEST');
      }
      url.searchParams.set('addresses', addresses.map(validateAddress).join(','));
    }
    if (!url.searchParams.get('addresses')) {
      throw new FidesOriginError('addresses are required for the monitor stream', 'CONFIG_ERROR');
    }
    return new FidesOriginWebSocket({
      ...options,
      url: url.toString(),
      apiKey: this.apiKey,
      subscriptions,
    });
  }
}

export default FidesOriginClient;
