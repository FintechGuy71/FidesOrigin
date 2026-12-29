/**
 * FidesOrigin SDK Type Definitions
 *
 * [P1-Fix] Unified type definitions — merged from types.ts into types/index.ts.
 * This is the single source of truth for all SDK types.
 */

import type { FidesOriginWebSocket } from '../websocket';

// ============================================================================
// Request / Input Types
// ============================================================================

/** [D2 Fix] 制裁/风险标签枚举。
   本文件曾被声明为 SDK 类型的 single source of truth，但引用了从未定义/导入的
   RiskFlag（L103/L194），旧构建靠 `noEmitOnError:false` 掩盖；tsup 的严格 dts
   构建会报 TS2304。补上与 packages/shared 一致的自包含定义。 */
export type RiskFlag =
  | 'sanctions'
  | 'issuer_restricted'
  | 'fraud'
  | 'phishing'
  | 'hack'
  | 'mixer'
  | 'darknet'
  | 'scam'
  | 'high_risk_exchange'
  | 'ransomware'
  | 'terrorism_financing'
  | 'money_laundering'
  | 'tornado_cash'
  | 'suspicious_activity'
  | 'peeling_chain'
  | 'layering';

/** Legacy unscoped calls default to Ethereum. Scoped calls must specify a chain. */
export interface ScreeningScope {
  asset?: string;
  operation?: 'screen' | 'transfer';
}

export type IssuerAsset = 'USDC' | 'USDT';

interface IssuerRecord {
  chain?: 'eip155:1';
  asset: IssuerAsset;
  address: string;
  block: number;
}

interface IssuerLog extends IssuerRecord {
  tx: string;
  idx: number;
}

/** Ethereum evidence. Sepolia only anchors the publisher's root. */
export interface IssuerEvidence {
  chain: 'eip155:1';
  address: string;
  generated: string;
  sha256: string;
  coverage: { end: number; latest: string };
  stale: false;
  transaction_authorized: false;
  issuer_labels: {
    schema: 1;
    chain: 'eip155:1';
    active: number;
    addresses: number;
    usdc: number;
    usdt: number;
    as_of_block: number;
    root: string;
    expires_at: string;
    anchor: {
      chain: 'eip155:11155111';
      contract: string;
      block: number;
      source_block: number;
      valid_until: string;
    };
  };
  labels: Array<IssuerLog & {
    state_block: number;
    code: 'ISSUER_RESTRICTED';
    action: 'REVIEW';
    proof: string[];
  }>;
  events: Array<IssuerLog & {
    kind: 'restricted' | 'released' | 'destroyed';
    at: string;
    block_hash: string;
  }>;
  statuses: Array<IssuerRecord & { at: string; hash: string; restricted: boolean }>;
}

export type IssuerScreening = { transaction_authorized: false } & (
  | { status: 'match'; risk_score: 75; action: 'review'; evidence: IssuerEvidence }
  | { status: 'no_match'; risk_score: null; action: null; evidence: IssuerEvidence }
  | { status: 'unavailable'; risk_score: null; action: null; evidence: null }
);

/** Included in the gateway checksum on a restriction match. */
export interface IssuerDecision {
  policy_version: 'issuer-review-75.v1';
  assets: IssuerAsset[];
  root: string;
  sha256: string;
  expires_at: string;
  valid_until: string;
  base_decision_id: string | null;
  base_decision_digest: string;
  base_risk_score: string;
  base_action: Screening['action'];
}

/** Wire fields are preserved to allow exact comparison with the HTTP decision. */
export interface Screening {
  issuer?: IssuerDecision;
  schema_version?: 'screening.v1';
  address?: string;
  decision_digest?: string;
  covered_sources?: string[];
  expires_at?: string | null;
  registry_flag?: boolean | null;
  known_address?: boolean;
  community_listed?: boolean | null;
  registry_read_at?: string | null;
  degraded?: boolean;
  triggered_rule_ids?: number[];
  risk_score?: string;
  chain: Chain;
  asset: string | null;
  operation: 'screen' | 'transfer';
  list_status: 'match' | 'no_match' | 'unknown';
  quality: 'valid' | 'stale' | 'conflict' | 'unavailable';
  action: 'block' | 'review' | 'allow';
  policy_version: string | null;
  data_version: string | null;
  sources: string[];
  reason_codes: string[];
  evidence_at: string | null;
  evaluated_at: string | null;
  read_at: string | null;
  transaction_authorized: false;
  block_number: number | null;
  block_hash: string | null;
  root: string | null;
  decision_id: string | null;
}

export interface RiskCheckInput extends ScreeningScope {
  /** Ethereum address to check */
  address: string;
  /** Chain ID or chain name (defaults to 1 / ethereum) */
  chainId: number | string;
  /** Transaction amount (optional) */
  amount?: string;
  /** Abort signal used to cancel the in-flight request */
  signal?: AbortSignal;
}

export interface BatchRiskCheckInput extends ScreeningScope {
  /** Array of Ethereum addresses to check */
  addresses: string[];
  /** Chain ID or chain name (defaults to 1 / ethereum) */
  chainId: number | string;
  /** Transaction amount (optional) */
  amount?: string;
  /** Abort signal used to cancel the in-flight request */
  signal?: AbortSignal;
}

export interface BatchRiskCheckRequest extends ScreeningScope {
  /** Addresses to check */
  addresses: string[];
  /** Blockchain chain */
  chain?: Chain;
  /** Chain ID or chain name */
  chainId?: number | string;
  /** Include detailed information */
  detailed?: boolean;
  /** Transaction amount (optional) */
  amount?: string;
}

// ============================================================================
// Response / Result Types
// ============================================================================

/** Older servers may omit status fields. Single checks normally omit evaluation_status. */
interface EvaluationFields {
  index?: number;
  error_code?: string | null;
  record_scope?: 'live' | 'historical_only' | 'unavailable';
  evaluation_status?: 'completed' | 'invalid' | 'unavailable';
}

export interface RiskCheckResult extends EvaluationFields {
  issuer_screening?: IssuerScreening;
  /** Absent on older API versions. */
  screening?: Screening;
  /** Address assessed */
  address: string;
  /** Chain */
  chain: Chain;
  /** Overall risk score (0-100) — backend field: risk_score */
  risk_score: number;
  /** Overall risk level — backend field: risk_level */
  risk_level: string;
  /** Individual risk category scores */
  scores?: RiskScore[];
  /** All risk flags — backend field: risk_factors */
  risk_factors: RiskFactor[];
  /** Evidence confidence supplied by the backend; never invented by the SDK. */
  confidence?: number | null;
  /** Whether the address exists in an authoritative risk data source. */
  knownAddress?: boolean;
  /** Backend snake_case alias for knownAddress. */
  known_address?: boolean;
  /** Address type classification */
  addressType?: AddressType;
  /** Assessment timestamp */
  timestamp?: string;
  /** Related entities (exchanges, mixers, etc.) */
  relatedEntities?: Entity[];
  /** Transaction statistics */
  transactionStats?: TransactionStats;
  /** Risk tags */
  tags?: string[];
  /** Detailed risk breakdown */
  details?: Array<{
    category: string;
    description: string;
    severity: string;
  }>;
  /** Related transactions */
  transactions?: Array<{
    hash: string;
    type: string;
    amount: string;
    risk: string;
    time: string;
  }>;
  /** Total number of transactions (from AddressRiskDetailResponse) */
  transactions_count?: number;
  /** Recent risk events (from AddressRiskDetailResponse) */
  recent_events?: RiskEventResponse[];
  /** Status */
  status?: string;
  /** Report count */
  report_count?: number;
  /** First seen timestamp */
  first_seen_at?: string;
  /** Last updated timestamp */
  last_updated_at?: string;
  /** Created timestamp */
  created_at?: string;
  /** Legacy alias for risk_score */
  overallScore?: number;
  /** Legacy alias for risk_level */
  overallLevel?: RiskLevel;
  /** Legacy alias for risk_factors */
  flags?: RiskFlag[];
}

export interface BatchRiskCheckResult {
  errors?: Array<EvaluationFields & { address: string; error: string }>;
  /** Per-address results */
  results: RiskCheckResult[];
  /** Addresses that could not be assessed. */
  failed?: string[];
  /** Summary statistics */
  summary: {
    total: number;
    highRisk: number;
    mediumRisk: number;
    lowRisk: number;
    unknownRisk?: number;
  };
}

export interface BatchRiskCheckResponse {
  errors?: Array<Pick<AddressRisk, 'address' | 'index' | 'errorCode' | 'recordScope' | 'evaluationStatus'> & {
    error: string;
  }>;
  /** Counts from locally checked rows in original input order. */
  summary: BatchRiskCheckResult['summary'];
  /** Address risk results */
  results: AddressRisk[];
  /** Failed addresses */
  failed?: string[];
}

/**
 * Admin dashboard statistics. Unavailable metrics and timestamps are null.
 *
 * The backend reports every metric as `{ value, change }`; `change` is the
 * difference against the previous natural day and is `null` for metrics that
 * cannot be compared historically (stock metrics).
 */
export interface DashboardStats {
  /** HIGH/CRITICAL risk events raised today (backend `today_blocked.value`) */
  todayBlocked: number | null;
  /** Difference against the previous day (backend `today_blocked.change`) */
  todayBlockedChange: number | null;
  /** Distinct addresses in the current release, including review candidates. */
  riskAddresses: number | null;
  /** Change against the previous day (backend `risk_addresses.change`) */
  riskAddressesChange: number | null;
  /** Share of non-high-risk addresses in percent (backend `compliance_rate.value`) */
  complianceRate: number | null;
  /** Change against the previous day (backend `compliance_rate.change`) */
  complianceRateChange: number | null;
  /** Transactions stored by the monitor (backend `monitored_transactions.value`) */
  monitoredTransactions: number | null;
  /** Change against the previous day (backend `monitored_transactions.change`) */
  monitoredTransactionsChange: number | null;
  /** Scored members >= 80 in the current release, null if no separate count is available. */
  highRiskCount: number | null;
  /** Server generated timestamp of the snapshot (backend `generated_at`) */
  lastUpdated: string | null;
  /** @deprecated Not provided by `/api/v1/dashboard/summary`. */
  totalAddresses?: number;
  /** @deprecated Not provided by `/api/v1/dashboard/summary`. */
  mediumRiskCount?: number;
  /** @deprecated Not provided by `/api/v1/dashboard/summary`. */
  lowRiskCount?: number;
}

// ============================================================================
// Core / Shared Types
// ============================================================================

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical' | 'unknown';

export type AddressType = 'wallet' | 'contract' | 'exchange' | 'mixer' | 'unknown';

export type Chain =
  | 'ethereum'
  | 'sepolia'
  | 'bitcoin'
  | 'polygon'
  | 'bsc'
  | 'arbitrum'
  | 'optimism'
  | 'base'
  | 'solana';

export interface RiskFactor {
  /** Factor name */
  name: string;
  /** Weight */
  weight?: number;
  /** Score */
  score?: number;
  /** Description */
  description?: string;
}

export interface RiskScore {
  /** Overall risk score (0-100) */
  score: number;
  /** Risk level */
  level: RiskLevel;
  /** Evidence confidence (0-1); null when the backend cannot supply it. */
  confidence: number | null;
}

export interface AddressRisk {
  issuerScreening?: IssuerScreening;
  /** Read-only screening. An allow action does not authorize a transaction. */
  screening?: Screening;
  index?: number;
  errorCode?: string;
  recordScope?: RiskCheckResult['record_scope'];
  evaluationStatus?: RiskCheckResult['evaluation_status'];
  /** Address being assessed */
  address: string;
  /** Blockchain chain */
  chain: Chain;
  /** Address type */
  type: AddressType;
  /** Risk assessment */
  risk: RiskScore;
  /** True only when an authoritative source contains this address. */
  knownAddress?: boolean;
  /** Risk flags */
  flags: RiskFlag[];
  /** Associated entities */
  entities?: Entity[];
  /** Transaction statistics */
  stats?: TransactionStats;
  /** Source assessment time. Null if the API did not report one. */
  assessedAt: string | null;
}

export interface Entity {
  /** Entity identifier */
  id: string;
  /** Entity name */
  name: string;
  /** Entity category */
  category: string;
  /** Entity risk level */
  riskLevel: RiskLevel;
  /** Entity description */
  description?: string;
}

export interface TransactionStats {
  /** Total transactions */
  totalTransactions: number;
  /** Total volume in USD */
  totalVolume: number;
  /** First transaction timestamp */
  firstTransaction?: string;
  /** Last transaction timestamp */
  lastTransaction?: string;
}

export interface RiskCheckOptions extends ScreeningScope {
  /** Blockchain chain */
  chain?: Chain;
  /** Include detailed entity information */
  includeEntities?: boolean;
  /** Include transaction statistics */
  includeStats?: boolean;
  /** Abort signal used to cancel the in-flight request */
  signal?: AbortSignal;
}

// ============================================================================
// API Types
// ============================================================================

export interface ApiResponse<T> {
  /** Response data */
  data: T;
  /** Response status */
  status: number;
  /** Response message */
  message?: string;
}

export interface ApiError {
  /** Error code */
  code: string;
  /** Error message */
  message: string;
  /** Additional error details */
  details?: Record<string, unknown>;
  /** HTTP status code */
  status?: number;
}

// ============================================================================
// Rule Management Types
// ============================================================================

export type RuleStatus = 'active' | 'inactive' | 'draft';

export type RuleOperator =
  | 'equals'
  | 'not_equals'
  | 'greater_than'
  | 'less_than'
  | 'contains'
  | 'not_contains'
  | 'in'
  | 'not_in';

export interface RuleCondition {
  /** Field to evaluate */
  field: string;
  /** Comparison operator */
  operator: RuleOperator;
  /** Value to compare against */
  value: unknown;
}

export interface RuleAction {
  /** Action type */
  type: 'flag' | 'block' | 'review' | 'allow';
  /** Action parameters */
  params?: Record<string, unknown>;
}

export interface Rule {
  /** Rule identifier */
  id: string;
  /** Rule name */
  name: string;
  /** Rule description */
  description?: string;
  /** Rule status */
  status: RuleStatus;
  /** Rule priority — LOWER value means MORE important (the backend orders ascending) */
  priority: number;
  /** Rule conditions */
  conditions: RuleCondition[];
  /** Rule actions */
  actions: RuleAction[];
  /** Created timestamp */
  createdAt: string;
  /** Updated timestamp */
  updatedAt: string;
}

export interface CreateRuleRequest {
  /** Registered strategy name, or a custom name with condition.always_apply=true. */
  name: string;
  description?: string;
  rule_type: string;
  category: string;
  condition: Record<string, unknown> & { always_apply?: boolean };
  risk_weight?: number;
  risk_score_impact?: number;
  priority?: number;
  /** @deprecated Non-executable legacy fields are rejected. */
  conditions?: RuleCondition[];
  /** @deprecated Non-executable legacy fields are rejected. */
  actions?: RuleAction[];
}

export interface UpdateRuleRequest {
  name?: string;
  description?: string;
  rule_type?: string;
  category?: string;
  condition?: Record<string, unknown> & { always_apply?: boolean };
  risk_weight?: number;
  risk_score_impact?: number;
  is_active?: boolean;
  status?: RuleStatus;
  priority?: number;
  /** @deprecated Non-executable legacy fields are rejected. */
  conditions?: RuleCondition[];
  /** @deprecated Non-executable legacy fields are rejected. */
  actions?: RuleAction[];
}

export interface RuleListOptions {
  /** True (default) returns active rules. False includes both active and inactive rules. */
  activeOnly?: boolean;
  /** Filter by rule category — backend `category` */
  category?: string;
  /** Filter by rule type — backend `rule_type` */
  ruleType?: string;
  /** Page number (1-10000) — backend `page` */
  page?: number;
  /** Items per page (1-100) — backend `page_size` */
  pageSize?: number;
  /** Exact 'active' or 'inactive' filter. Cannot be combined with activeOnly. Draft is unsupported. */
  status?: RuleStatus;
  /** @deprecated Legacy alias for `pageSize` */
  limit?: number;
  /** @deprecated Must be a non-negative multiple of the page size. Do not combine with page. */
  offset?: number;
}

export interface RuleListResponse {
  /** Rule list */
  rules: Rule[];
  /** Total count */
  total: number;
  /** Current page */
  page: number;
  /** Items per page */
  limit: number;
}

export interface ComplianceRule {
  /** Rule ID */
  id: string;
  /** Rule name */
  name: string;
  /** Rule description */
  description: string;
  /** Is rule active */
  active: boolean;
  /** Rule conditions */
  conditions: RuleCondition[];
  /** Rule actions */
  actions: RuleAction[];
  /** Created timestamp */
  createdAt: string;
}

// ============================================================================
// WebSocket Types
// ============================================================================

/* [AUDIT FIX 2026-09-18 R3-M16] 原事件名（'risk.update' 等）与实现
   （websocket.ts on() 的 switch）完全分裂——按类型订阅回调静默丢弃。
   对齐到实现侧真实支持的事件名。 */
export type WebSocketEventType =
  | 'transaction'
  | 'risk_alert'
  | 'compliance_alert'
  | 'connect'
  | 'disconnect'
  | 'error';

/**
 * Canonical WebSocket frame — aligned with the backend wire format
 * (`type` + `data` + `timestamp`). The `event` variant never existed on
 * the wire and was removed.
 */
export interface WebSocketMessage<T = unknown> {
  /** Message type (e.g. 'system', 'transaction', 'risk_alert', 'compliance_alert') */
  type: string;
  /** Message payload */
  data: T;
  /** Timestamp */
  timestamp: string;
}

export interface RiskUpdateEvent {
  /** Address */
  address: string;
  /** Chain */
  chain: Chain;
  /** New risk assessment */
  risk: RiskScore;
  /** Previous risk assessment */
  previousRisk?: RiskScore;
  /** Trigger reason */
  reason: string;
}

export interface RiskEventResponse {
  /** Event ID */
  id: string;
  /** Event type */
  event_type: string;
  /** Severity */
  severity: string;
  /** Address */
  address: string;
  /** Transaction hash */
  tx_hash?: string;
  /** Description */
  description: string;
  /** Details */
  details?: Record<string, unknown>;
  /** Triggered rules */
  triggered_rules?: string[];
  /** Is notified */
  is_notified?: boolean;
  /** Created timestamp */
  created_at?: string;
}

export interface RuleMatchEvent {
  /** Rule that matched */
  rule: Rule;
  /** Address that triggered the rule */
  address: string;
  /** Chain */
  chain: Chain;
  /** Matched conditions */
  matchedConditions: RuleCondition[];
  /** Actions taken */
  actions: RuleAction[];
  /** Match timestamp */
  matchedAt: string;
}

export type WebSocketEventHandler = (message: WebSocketMessage) => void;

export interface WebSocketOptions {
  /** Auto reconnect on disconnect */
  autoReconnect?: boolean;
  /** Reconnect interval in milliseconds */
  reconnectInterval?: number;
  /** Maximum reconnect attempts */
  maxReconnectAttempts?: number;
  /** Subscribe to events on connect */
  subscriptions?: string[];
}

export interface WebSocketConfig {
  /** WebSocket URL (defaults to wss:// version of baseUrl) */
  url?: string;
  /** API key for authentication */
  apiKey?: string;
  /** Auto reconnect on disconnect (defaults to true) */
  autoReconnect?: boolean;
  /** Reconnect interval in ms */
  reconnectInterval?: number;
  /** Maximum reconnect attempts */
  maxReconnectAttempts?: number;
  /** Address subscription required by the backend monitor stream (1-100 items). */
  addresses?: string[];
  /** Event types subscribed right after the server confirms the connection. */
  subscriptions?: WebSocketEventType[];
  /** Client heartbeat interval in milliseconds. */
  heartbeatInterval?: number;
}

// ============================================================================
// React Hook Types
// ============================================================================

export interface UseRiskCheckOptions {
  /** Pre-built client. When omitted the hook builds one from `options`. */
  client?: FidesOriginClient;
  /** SDK client options — used to construct a client when `client` is omitted */
  options?: ClientOptions;
  /** Polling interval in milliseconds (0 to disable) */
  pollInterval?: number;
  /** Enable on mount */
  enabled?: boolean;
  /** External abort signal — aborting it cancels the in-flight request */
  signal?: AbortSignal;
}

export interface UseRiskCheckState {
  /** Loading state */
  loading: boolean;
  /** Error state */
  error: ApiError | null;
  /** Risk assessment result */
  data: AddressRisk | null;
}

export interface UseRiskCheckReturn extends UseRiskCheckState {
  /** Manually refresh risk data */
  refetch: () => Promise<void>;
  /** Clear cached data */
  clear: () => void;
}

// ============================================================================
// Config / Client Types
// ============================================================================

export interface RetryConfig {
  /** Maximum number of retry attempts */
  maxRetries: number;
  /** Base delay between retries in ms */
  baseDelayMs: number;
  /** Maximum delay between retries in ms */
  maxDelayMs: number;
  /** HTTP status codes that trigger retry */
  retryableStatusCodes: number[];
}

export interface FidesOriginConfig {
  /** API base URL (default: https://api.fidesorigin.com) */
  baseUrl?: string;
  /** API key for authentication */
  apiKey?: string;
  /**
   * Server-side HMAC secret. Required for **every** write (POST/PUT/PATCH/DELETE)
   * under `/api/v1/` and for **all** methods on `/api/v1/rules` — the backend
   * rejects unsigned requests with 401 "Request signature required"
   * (backend/app/core/security.py:548-586). That includes `batchCheckRisk`,
   * not just the rule endpoints.
   */
  hmacSecret?: string;
  /** Custom retry configuration */
  retryConfig?: Partial<RetryConfig>;
  /** Enable debug logging */
  debug?: boolean;
  /** Request timeout in milliseconds (default: 30000) */
  timeout?: number;
  /** Custom headers */
  headers?: Record<string, string>;
  /**
   * [R2] 发送一次性 `X-Request-Nonce` 并把 nonce 纳入 HMAC 签名串，启用后端的
   * 防重放（Redis SET NX EX 300，backend/app/core/security.py:447-450、:611-620）。
   *
   * 默认关闭：早于 nonce 改造的后端按旧签名串验签，带 nonce 的请求会 401。
   * 只在确认后端支持 nonce 时开启。开启后每次重试都会重新生成 nonce。
   */
  replayProtection?: boolean;
}

/**
 * Read-only view of the client configuration.
 *
 * Secrets are never returned in plaintext: the API key is sanitized and the
 * HMAC secret is reduced to a boolean flag.
 */
export interface FidesOriginClientConfig extends Omit<FidesOriginConfig, 'apiKey' | 'hmacSecret'> {
  /** Sanitized API key (first/last 4 characters only) */
  apiKey?: string;
  /** True when an HMAC secret is configured — the secret itself is never exposed */
  hmacSecret?: boolean;
}

/** SDK client options (extends config with timeout overrides) */
export type ClientOptions = FidesOriginConfig & {
  timeoutMs?: number;
};

// ============================================================================
// Client Interface (matches actual FidesOriginClient implementation)
// ============================================================================

export interface FidesOriginClient {
  /** Client configuration (secrets are sanitized) */
  readonly config: FidesOriginClientConfig;

  /** Check single address risk */
  checkRisk(input: RiskCheckInput): Promise<RiskCheckResult>;

  /** Check single address risk and map it to the `AddressRisk` shape */
  checkAddress(address: string, options?: RiskCheckOptions): Promise<AddressRisk>;

  /** Check multiple addresses */
  batchCheckRisk(input: BatchRiskCheckInput): Promise<BatchRiskCheckResult>;

  /** [AUDIT FIX 2026-09-18 R3] react/useRiskCheck.ts 在用此别名（客户端实现中存在） */
  checkBatchAddresses(input: RiskCheckOptions & { addresses: string[]; detailed?: boolean }): Promise<BatchRiskCheckResponse>;

  /** Get latest address risk snapshot */
  getAddressRisk(address: string, options?: RiskCheckOptions): Promise<AddressRisk>;

  /** Get dashboard stats */
  getDashboardStats(endpoint?: 'stats' | 'summary'): Promise<DashboardStats>;

  /** List rules */
  listRules(options?: RuleListOptions): Promise<RuleListResponse>;

  /** Create new rule */
  createRule(req: CreateRuleRequest): Promise<Rule>;

  /** Update rule */
  updateRule(id: string, req: UpdateRuleRequest): Promise<Rule>;

  /** Delete rule */
  deleteRule(id: string): Promise<void>;

  /** Create WebSocket connection */
  createWebSocket(config?: WebSocketConfig): FidesOriginWebSocket;
}

/**
 * The WebSocket client is described by its implementation — the previous
 * hand-written interface drifted from the class (different handler payload
 * types), which made the class unassignable to the public interface.
 */
export type { FidesOriginWebSocket } from '../websocket';
