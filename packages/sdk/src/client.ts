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
  RiskLevel,
  RiskCheckOptions,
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
import { toAddressRisk, toBatchRiskCheckResponse } from "./risk-mapper";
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
): Promise<T> {
  const { maxRetries, baseDelayMs, maxDelayMs, retryableStatusCodes } = retryConfig;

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

      if (signing) {
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const body = signing.body ?? "";
        const payload = `${signing.method.toUpperCase()}\n${signing.path}\n${timestamp}\n${body}`;
        headers.set("X-Request-Timestamp", timestamp);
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

      const response = await fetch(url, fetchOptions);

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
        // rawBody 仅在内部对象上保留，不参与 toJSON 序列化
        Object.defineProperty(err, "rawBody", {
          value: errorBody,
          enumerable: false,
          writable: false,
          configurable: false,
        });

        throw err;
      }

      // [AUDIT FIX 2026-09-18 R3-M17] 204/空 body 时 response.json() 抛
      // SyntaxError 会落入 NETWORK_ERROR 重试 → 实际成功的 DELETE 被重试。
      if (response.status === 204) return undefined as T;
      const text = await response.text();
      if (!text) return undefined as T;
      return JSON.parse(text) as T;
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

/**
 * [M-03 修复] 严格校验 chainId：
 * - 字符串必须为纯数字串（拒绝 "1evil"、"1e5" 等被 parseInt 截断的输入）
 * - 数字必须为整数（拒绝 1.5）
 * - 必须落在合理的 EVM chainId 范围内
 */
const KNOWN_CHAIN_IDS = new Set<number>([
  // Mainnets
  1, 10, 25, 56, 137, 250, 42161, 43114, 8453, 7777777, 324, 59144, 5000, 42220, 33139,
  // Testnets
  5, 11155111, 80001, 421613, 84532, 17000, 1440002,
]);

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

const CHAIN_ID_TO_NAME = Object.fromEntries(
  Object.entries(CHAIN_NAME_TO_ID).map(([name, id]) => [id, name]),
) as Record<number, string>;

function getChainName(chainId: number): string {
  const name = CHAIN_ID_TO_NAME[chainId];
  if (!name) {
    throw new FidesOriginError(`Unsupported chain ID: ${chainId}`, "INVALID_CHAIN_ID");
  }
  return name;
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
  // 允许白名单中的 chainId；对于未知链，仍允许但要求在合理范围（1 ~ 2^32）
  // 这里不做严格白名单（避免阻碍新链），但保证数值合理
  if (id > MAX_EIP155_CHAIN_ID) return false;
  // 已知链直接放行
  if (KNOWN_CHAIN_IDS.has(id)) return true;
  // 未知链仍允许，但保留可扩展的告警钩子
  return true;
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

// ─── FidesOriginClient ───────────────────────────────────────────────────────

export class FidesOriginClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly retryConfig: RetryConfig;
  private readonly wsUrl: string;
  private readonly timeoutMs: number;
  private readonly allowBrowserUsage: boolean;
  private readonly hmacSecret?: string;

  /** Public readonly config accessor */
  get config(): FidesOriginConfig {
    return {
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      hmacSecret: this.hmacSecret,
      timeout: this.timeoutMs,
      debug: false,
      retryConfig: this.retryConfig,
    };
  }

  constructor(config: FidesOriginConfig & { allowBrowserUsage?: boolean; timeoutMs?: number } = {}) {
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
    this.retryConfig = {
      ...DEFAULT_RETRY_CONFIG,
      ...config.retryConfig,
    };
    this.wsUrl = this.baseUrl.replace(/^https/i, "wss").replace(/^http/i, "ws") + "/api/v1/monitor/stream";
    this.timeoutMs = config.timeoutMs ?? config.timeout ?? 30000;
    this.allowBrowserUsage = config.allowBrowserUsage === true;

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
    // [MEDIUM-7 FIX] 完全阻止非 pk_ 前缀的 key 在浏览器中使用，无论 allowBrowserUsage 设置
    const isBrowser =
      typeof window !== 'undefined' &&
      typeof window.document !== 'undefined' &&
      typeof window.document.createElement === 'function';

    if (isBrowser && this.apiKey && !this.apiKey.startsWith('pk_')) {
      throw new FidesOriginError(
        "[FidesOriginClient] Secret API keys are strictly forbidden in browser environments. " +
        "Use a backend proxy or a public token (pk_*) instead.",
        "UNAUTHORIZED"
      );
    }
    if (isBrowser && this.hmacSecret) {
      throw new FidesOriginError(
        "[FidesOriginClient] hmacSecret must never be used in a browser environment.",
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

    const params: Record<string, string> = {
      chain: getChainName(chainId),
    };
    if (input.amount !== undefined && input.amount !== null) {
      params.amount = validateAmount(input.amount);
    }

    return fetchWithRetry<RiskCheckResult>(
      buildUrl(this.baseUrl, '/api/v1/address/' + account + '/risk', params),
      { method: 'GET' },
      this.retryConfig,
      this.apiKey,
      this.timeoutMs
    );
  }

  /**
   * 批量风险查询
   */
  async batchCheckRisk(input: BatchRiskCheckInput): Promise<BatchRiskCheckResult> {
    const addresses = input.addresses.map(validateAddress);
    const chainId = validateChainId(input.chainId);

    const body: BatchRiskCheckRequest = {
      chainId,
      addresses,
      ...(input.amount ? { amount: validateAmount(input.amount) } : {}),
    };

    const path = '/api/v1/address/batch-check';
    const serializedBody = JSON.stringify(body);
    return fetchWithRetry<BatchRiskCheckResult>(
      buildUrl(this.baseUrl, path),
      { method: 'POST', body: serializedBody },
      this.retryConfig,
      this.apiKey,
      this.timeoutMs,
      this.signingFor('POST', path, serializedBody),
    );
  }

  /**
   * 查询某地址的最新风险快照
   */
  async getAddressRisk(address: string): Promise<AddressRisk> {
    return toAddressRisk(await this.checkRisk({ address, chainId: 1 }));
  }

  // ─── Dashboard / Stats ───────────────────────────────────────────────────

  async getDashboardStats(): Promise<DashboardStats> {
    return fetchWithRetry<DashboardStats>(
      buildUrl(this.baseUrl, '/api/v1/monitor/stats'),
      { method: 'GET' },
      this.retryConfig,
      this.apiKey,
      this.timeoutMs
    );
  }

  // ─── Compliance Rules ────────────────────────────────────────────────────

  async getRules(): Promise<Rule[]> {
    const response = await this.listRules();
    return response.rules;
  }

  async listRules(options: RuleListOptions = {}): Promise<RuleListResponse> {
    const params: Record<string, string> = {};
    if (options.limit !== undefined) params.limit = String(options.limit);
    if (options.offset !== undefined) params.offset = String(options.offset);
    if (options.status) params.status = options.status;

    const query = new URLSearchParams(params).toString();
    const path = '/api/v1/rules/' + (query ? `?${query}` : '');
    const response = await fetchWithRetry<any>(
      buildUrl(this.baseUrl, path),
      { method: 'GET' },
      this.retryConfig,
      this.apiKey,
      this.timeoutMs,
      this.signingFor('GET', path),
    );
    return normalizeRuleList(response);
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
    if (!strategies.has(req.name) && req.condition.always_apply !== true) {
      throw new FidesOriginError('Rule is not executable by the backend risk engine', 'NON_EXECUTABLE_RULE');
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
    );
    return normalizeRule(response);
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
    );
    return normalizeRule(response);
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
    );
  }

  /** Check single address risk. */
  async checkAddress(address: string, options: RiskCheckOptions = {}): Promise<AddressRisk> {
    return toAddressRisk(await this.checkRisk({
      address,
      chainId: options.chain || 1,
    }));
  }

  /** Check multiple addresses (alias for batchCheckRisk) */
  async checkBatchAddresses(input: { addresses: string[]; chain?: import('./types').Chain; detailed?: boolean }): Promise<BatchRiskCheckResponse> {
    /* [D2 Fix] 既有类型不一致：batchCheckRisk 返回 BatchRiskCheckResult，
       而本别名对外契约是 BatchRiskCheckResponse（同一后端 /address/search
       载荷的两种命名视图）。旧构建用 noEmitOnError:false 容忍了这个错误，
       tsup 的严格 dts 构建会拦截。此处显式调和，不改运行时行为。 */
    const result = await this.batchCheckRisk({
      addresses: input.addresses,
      chainId: input.chain || 'ethereum',
    });
    return toBatchRiskCheckResponse(result);
  }

  createWebSocket(config: WebSocketConfig = {}): FidesOriginWebSocket {
    const { addresses, ...options } = config;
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
    });
  }
}

export default FidesOriginClient;