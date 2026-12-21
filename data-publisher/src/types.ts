export interface RiskProfile {
  address: string;
  riskScore: number;      // 0-100
  tier: RiskTier;
  tags: string[];
  /** The delta read authorized only missing tags, not a score or tier change. */
  tagsOnly?: true;
  /** Snapshot hint for enqueue validation only. A write always re-reads under the lock. */
  projectedTagCount?: number;
  isSanctioned: boolean;
  source: string;
  confidence: number;     // 0-1
  timestamp: number;
}

/**
 * Partial risk profile used by queue-driven writes.
 *
 * [Audit 2026-12-07 #12 P1] The queue payload only carried
 * {address, score, tier, chain}. The subscriber rebuilt a full profile with
 * isSanctioned:false and tags:[], and RiskRegistry._updateRiskProfileInternal
 * has overwrite semantics (profile.sanctioned = sanctioned; delete
 * profile.tags). Every queued write therefore silently cleared the on-chain
 * sanction flag and tags — an OFAC-SDN address could be de-sanctioned without
 * any trace.
 *
 * Patch semantics: an absent isSanctioned/tags means "keep the on-chain
 * value"; only an explicitly carried value overwrites it.
 */
export interface RiskProfilePatch {
  address: string;
  riskScore: number;
  tier: RiskTier;
  tags?: string[];
  tagsOnly?: true;
  isSanctioned?: boolean;
  source: string;
  confidence: number;
  timestamp: number;
}

/** Profile shape accepted by the on-chain write path. */
export type PublishableProfile = RiskProfile | RiskProfilePatch;

/** A delta read must include the full tag list. The public mapping omits it. */
export interface ChainSnapshot {
  score: number;
  tier: number;
  sanctioned: boolean;
  timestamp: number;
  tagsBytes32: string[];
}

export enum RiskTier {
  UNKNOWN = 0,
  LOW = 1,
  MEDIUM = 2,
  HIGH = 3,
  CRITICAL = 4
}

export interface DataSourceConfig {
  id: string;
  name: string;
  enabled: boolean;
  endpoint: string;
  apiKey?: string;
  weight: number;
  timeout: number;        // ms
  retryCount: number;
  refreshInterval: string; // cron expression
}

export interface PublisherConfig {
  rpcUrl: string;
  rpcUrls?: string[];
  chainId: number;
  riskRegistryAddress: string;
  /** RiskOracle address for deferred count monitoring */
  riskOracleAddress?: string;
  privateKey?: string;    // Optional: use env or KMS
  kmsProvider?: 'aws' | 'azure' | 'vault';
  kmsKeyId?: string;
  awsRegion?: string;     // [P2-fix] AWS region for data-sync compatibility
  vault?: VaultConfig;
  gasLimit: number;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  batchSize: number;
  txInterval: number;     // ms between transactions
  dryRun: boolean;
}

export interface VaultConfig {
  addr: string;
  secretPath: string;
  keyName: string;
  token?: string;
}

export interface MonitorConfig {
  enabled: boolean;
  port: number;
  metricsPath: string;
  healthPath: string;
  alertWebhook?: string;
  /**
   * Interface the monitoring HTTP server binds to.
   * [Audit 2026-12-07 #12 P3] The endpoint exposed env/pid/uptime/oracle
   * balance without authentication on every network interface. Default is
   * loopback; set MONITOR_HOST=0.0.0.0 (plus MONITOR_AUTH_TOKEN) when a
   * scraper reaches the pod from outside.
   */
  host: string;
  /** Optional bearer token required on every monitoring endpoint. */
  authToken?: string;
}

export interface ClusterConfig {
  enabled: boolean;
  redisUrl: string;
  lockPrefix: string;
  lockTtl: number;
  instanceId: string;
  heartbeatInterval: number;
}

export interface AppConfig {
  env: 'development' | 'staging' | 'production';
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  dataSources: DataSourceConfig[];
  publisher: PublisherConfig;
  monitor: MonitorConfig;
  scheduler: {
    enabled: boolean;
    fullSync: string;
    incrementalSync: string;
  };
  cluster: ClusterConfig;
}

export interface RawRiskData {
  address: string;
  source: string;
  riskScore?: number;
  tier?: RiskTier;
  tags?: string[];
  isSanctioned?: boolean;
  reason?: string;
  confidence?: number;
}

export interface TxResult {
  hash: string;
  status: 'success' | 'failed' | 'pending' | 'skipped';
  /** A lost Redis reply does not prove that the message was rejected. */
  queueOutcome?: 'refused' | 'unknown';
  /** Original queue message or ordinary publisher task to reconcile before retrying. */
  messageId?: string;
  gasUsed?: bigint;
  blockNumber?: number;
  error?: string;
}

export interface SyncJob {
  id: string;
  type: 'full' | 'incremental';
  startedAt: Date;
  completedAt?: Date;
  addressesProcessed: number;
  addressesUpdated: number;
  errors: string[];
  status: 'running' | 'completed' | 'failed' | 'skipped';
}
