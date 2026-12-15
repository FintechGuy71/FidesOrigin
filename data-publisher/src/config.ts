import { ethers } from 'ethers';
import { AppConfig, PublisherConfig } from './types';
import { isProductionLikeEnv } from './plaintext-signer-guard';

/** FATF-specific configuration */
export interface FATFConfig {
  only: boolean;
  readOnly: boolean;
  chainWriteRedisUrl?: string;
  stateDir: string;
  enabled: boolean;
  cron: string;
  blacklistUrl: string;
  greylistUrl: string;
  useFallback: boolean;
  ofacTimeout: number;
  /** Separate RiskRegistry proxy used by the FATF oracle (may differ from main publisher). */
  riskRegistryAddress: string;
  /** Private key for the FATF oracle account (ORACLE_ROLE deployer). */
  oraclePrivateKey?: string;
  /** Gas limit for FATF publish transactions. */
  gasLimit: number;
  /** Dry-run mode for the FATF pipeline. */
  dryRun: boolean;
}

import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

// [Fix] __dirname may be unavailable in ESM/bundled environments.
const getDirname = (): string => {
  if (typeof __dirname !== 'undefined') return __dirname;
  return process.cwd();
};

// ts-node uses src/.env's parent; compiled dist/src needs the package root two levels up.
// Select the first existing candidate so both entry points load the same package .env.
const envCandidates = [
  path.resolve(getDirname(), '../.env'),
  path.resolve(getDirname(), '../../.env'),
  path.resolve(process.cwd(), '.env'),
];
// The standalone preview must not implicitly load a local signer's environment.
const envPath = getEnvBool('FATF_READ_ONLY') ? undefined : envCandidates.find((candidate) => fs.existsSync(candidate));
if (envPath) dotenv.config({ path: envPath });

// ── Startup preflight support ─────────────────────────────────────────
// Required variables that have no safe default. Kept in one list so the
// preflight below can report EVERY missing variable in a single error
// instead of throwing on the first one and hiding the rest behind a
// CrashLoopBackOff restart loop.
const REQUIRED_ENV_VARS = ['RISK_REGISTRY_ADDRESS', 'FATF_RISK_REGISTRY_ADDRESS'] as const;

// Variables that were requested without a default and are absent from the
// environment. Populated by getEnv() while the config object is built.
const missingRequiredEnv = new Set<string>();

/**
 * Read a raw environment value, treating an empty/whitespace-only value as
 * UNSET.
 *
 * [Audit 2026-12-08 P2] Only `undefined` used to fall back to the default, so
 * a blank line in a copied .env template (e.g. `OFAC_ENABLED=`) silently
 * disabled the data source while the service kept reporting healthy. An empty
 * value for a variable without a default is reported as missing.
 */
function rawEnv(key: string): string | undefined {
  const value = process.env[key];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function getEnv(key: string, defaultValue?: string): string {
  const value = rawEnv(key);
  if (value === undefined && defaultValue === undefined) {
    missingRequiredEnv.add(key);
    return '';
  }
  return value ?? defaultValue!;
}

function getEnvBool(key: string, defaultValue: boolean = false): boolean {
  const value = rawEnv(key);
  if (value === undefined) return defaultValue;
  return value.toLowerCase() === 'true' || value === '1';
}

function getEnvInt(key: string, defaultValue: number): number {
  const value = rawEnv(key);
  if (value === undefined) return defaultValue;
  const parsed = parseInt(value, 10);
  if (isNaN(parsed)) throw new Error(`Invalid integer for ${key}: ${value}`);
  return parsed;
}

/**
 * Docker/Kubernetes secret-file support.
 *
 * [Audit 2026-12-08 P1] docker-compose.yml mounted /run/secrets/* and exported
 * PUBLISHER_PRIVATE_KEY_FILE / ORACLE_PRIVATE_KEY_FILE /
 * FATF_ORACLE_PRIVATE_KEY_FILE, but nothing ever read those files: the key
 * still had to be present in .env as plaintext. The file reference now wins
 * over the inline value, and an unreadable or empty secret file is a hard
 * error — the publisher must NOT silently fall back to an inline plaintext
 * key (fail closed).
 */
function readSecretFile(filePath: string, envName: string): string {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf-8').trim();
  } catch (error) {
    throw new Error(
      `Failed to read secret file for ${envName} ("${filePath}"): ${(error as Error).message}. ` +
        `The publisher refuses to fall back to an inline plaintext key.`
    );
  }
  if (!content) {
    throw new Error(
      `Secret file for ${envName} ("${filePath}") is empty. ` +
        `The publisher refuses to fall back to an inline plaintext key.`
    );
  }
  return content;
}

/**
 * Resolve a secret from `<ENV>_FILE` (preferred) or `<ENV>` (inline).
 * Returns undefined when neither is set.
 */
function getSecret(envName: string): string | undefined {
  const filePath = rawEnv(`${envName}_FILE`);
  if (filePath) return readSecretFile(filePath, envName);
  return rawEnv(envName);
}

/** True when the value looks like an EVM private key (0x + 64 hex chars). */
function looksLikePrivateKey(value: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(value);
}

/**
 * [Audit 2026-12-07 #09 P3] Explicit opt-in for the undocumented generic
 * private-key aliases (PRIVATE_KEY / SYNC_PRIVATE_KEY). Off by default.
 */
function legacyPrivateKeyAliasesAllowed(): boolean {
  return (process.env.ALLOW_LEGACY_PRIVATE_KEY_ALIASES ?? '').trim().toLowerCase() === 'true';
}

const FATF_LISTS_URL = 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html';
const fatfOnly = getEnvBool('PUBLISHER_FATF_ONLY');
const fatfReadOnly = getEnvBool('FATF_READ_ONLY');
for (const key of ['PUBLISHER_FATF_ONLY', 'FATF_READ_ONLY', ...(fatfOnly ? ['DRY_RUN', 'FATF_DRY_RUN'] : [])]) {
  if (!/^(true|false|1|0)$/i.test(rawEnv(key) ?? 'false')) {
    throw new Error(`Invalid ${key} flag`);
  }
}
const publisherDryRun = getEnvBool('DRY_RUN', fatfOnly);
const fatfDryRun = getEnvBool('FATF_DRY_RUN', fatfOnly);
const isolatedDryRun = fatfOnly && publisherDryRun && fatfDryRun;
const isolatedWriter = fatfOnly && !publisherDryRun && !fatfDryRun;
if (fatfReadOnly) {
  if (!isolatedDryRun) {
    throw new Error('FATF_READ_ONLY requires PUBLISHER_FATF_ONLY, DRY_RUN and FATF_DRY_RUN');
  }
  // Check names before getSecret() can open a mounted signing file.
  const signingSettings = [
    'PUBLISHER_PRIVATE_KEY', 'ORACLE_PRIVATE_KEY', 'FATF_ORACLE_PRIVATE_KEY', 'PRIVATE_KEY', 'SYNC_PRIVATE_KEY',
    'KMS_PROVIDER', 'KMS_KEY_ID', 'AWS_KMS_KEY_ID', 'AZURE_KEY_VAULT_NAME', 'VAULT_ADDR', 'VAULT_TOKEN',
  ];
  if (signingSettings.some(key => key in process.env || `${key}_FILE` in process.env)) {
    throw new Error('FATF_READ_ONLY refuses signing credentials and key manager settings');
  }
}

export const config: AppConfig & {
  fatf: FATFConfig;
  publisher: PublisherConfig;
  batchSync: { enabled: boolean };
} = {
  // [Audit 2026-12-08 P1] Fail closed. The old default was 'development',
  // so an unset NODE_ENV was reported as a development environment while the
  // plaintext-key guard (which only looked for 'production') stayed inert.
  // The security posture is now decided by isProductionLikeEnv(), which
  // treats everything except development/test as production; the label has to
  // agree with it.
  env: ((process.env.NODE_ENV ?? '').trim().toLowerCase() || 'production') as AppConfig['env'],
  logLevel: (process.env.LOG_LEVEL as any) || 'info',

  dataSources: [
    {
      id: 'ofac-sdn',
      name: 'OFAC SDN List',
      enabled: getEnvBool('OFAC_ENABLED', true),
      endpoint: getEnv('OFAC_ENDPOINT', 'https://www.treasury.gov/ofac/downloads/sdn.xml'),
      apiKey: process.env.OFAC_API_KEY,
      weight: getEnvInt('OFAC_WEIGHT', 1),
      // [Audit 2026-12-10 P3] weight has NO consumer. The previous comment claimed
      // DataProcessor used it for source prioritisation; it does not. DataProcessor
      // weights records by RiskRecord.confidence, which each collector hardcodes
      // (OFAC 0.99, Chainalysis 0.9, OpenSanctions 0.85, Elliptic 0.92, CSV 0.8).
      timeout: getEnvInt('OFAC_TIMEOUT', 30000),
      retryCount: getEnvInt('OFAC_RETRY', 3),
      refreshInterval: getEnv('OFAC_CRON', '0 0 * * *'),
    },
    {
      id: 'chainalysis',
      name: 'Chainalysis API',
      enabled: getEnvBool('CHAINALYSIS_ENABLED', false),
      endpoint: getEnv('CHAINALYSIS_ENDPOINT', 'https://api.chainalysis.com/api/v1/'),
      apiKey: process.env.CHAINALYSIS_API_KEY,
      weight: getEnvInt('CHAINALYSIS_WEIGHT', 1),
      timeout: getEnvInt('CHAINALYSIS_TIMEOUT', 30000),
      retryCount: getEnvInt('CHAINALYSIS_RETRY', 3),
      refreshInterval: getEnv('CHAINALYSIS_CRON', '0 */6 * * *'),
    },
    {
      id: 'opensanctions',
      name: 'OpenSanctions',
      enabled: getEnvBool('OPENSANCTIONS_ENABLED', true),
      endpoint: getEnv('OPENSANCTIONS_ENDPOINT', 'https://api.opensanctions.org/'),
      apiKey: process.env.OPENSANCTIONS_API_KEY,
      weight: getEnvInt('OPENSANCTIONS_WEIGHT', 1),
      timeout: getEnvInt('OPENSANCTIONS_TIMEOUT', 30000),
      retryCount: getEnvInt('OPENSANCTIONS_RETRY', 3),
      refreshInterval: getEnv('OPENSANCTIONS_CRON', '0 0 * * *'),
    },
    {
      id: 'etherscan',
      name: 'Etherscan Labels',
      enabled: getEnvBool('ETHERSCAN_ENABLED', false),
      endpoint: getEnv('ETHERSCAN_ENDPOINT', 'https://api.etherscan.io/api'),
      apiKey: process.env.ETHERSCAN_API_KEY,
      weight: getEnvInt('ETHERSCAN_WEIGHT', 1),
      timeout: getEnvInt('ETHERSCAN_TIMEOUT', 30000),
      retryCount: getEnvInt('ETHERSCAN_RETRY', 3),
      refreshInterval: getEnv('ETHERSCAN_CRON', '0 0 * * 0'),
    },
    {
      id: 'elliptic',
      name: 'Elliptic API',
      enabled: getEnvBool('ELLIPTIC_ENABLED', false),
      endpoint: getEnv('ELLIPTIC_ENDPOINT', 'https://api.elliptic.co/'),
      apiKey: process.env.ELLIPTIC_API_KEY,
      weight: getEnvInt('ELLIPTIC_WEIGHT', 1),
      timeout: getEnvInt('ELLIPTIC_TIMEOUT', 30000),
      retryCount: getEnvInt('ELLIPTIC_RETRY', 3),
      refreshInterval: getEnv('ELLIPTIC_CRON', '0 */6 * * *'),
    },
    {
      id: 'trm-labs',
      name: 'TRM Labs API',
      enabled: getEnvBool('TRM_LABS_ENABLED', false),
      endpoint: getEnv('TRM_LABS_ENDPOINT', 'https://api.trmlabs.com/'),
      apiKey: process.env.TRM_LABS_API_KEY,
      weight: getEnvInt('TRM_LABS_WEIGHT', 1),
      timeout: getEnvInt('TRM_LABS_TIMEOUT', 30000),
      retryCount: getEnvInt('TRM_LABS_RETRY', 3),
      refreshInterval: getEnv('TRM_LABS_CRON', '0 */6 * * *'),
    },
    {
      id: 'csv-import',
      name: 'CSV Import',
      enabled: getEnvBool('CSV_ENABLED', false),
      endpoint: getEnv('CSV_PATH', 'file:///app/data/risk-data.csv'),
      weight: getEnvInt('CSV_WEIGHT', 1),
      timeout: 60000,
      retryCount: 1,
      refreshInterval: getEnv('CSV_CRON', '0 0 * * *'),
    },
  ],

  // [P2-fix] Unified key management: support both data-publisher and data-sync env var names
  publisher: {
    rpcUrl: getEnv('RPC_URL', 'https://ethereum-sepolia-rpc.publicnode.com'),
    rpcUrls: process.env.RPC_URLS
      ? process.env.RPC_URLS.split(',')
          .map((value) => value.trim())
          .filter(Boolean)
      : undefined,
    chainId: getEnvInt('CHAIN_ID', 11155111),
    riskRegistryAddress: getEnv('RISK_REGISTRY_ADDRESS'),
    /** RiskOracle address for deferred count monitoring (optional) */
    riskOracleAddress: process.env.RISK_ORACLE_ADDRESS,
    // [Audit 2026-12-08 P1] PUBLISHER_PRIVATE_KEY_FILE (Docker/K8s secret)
    // wins over the inline value; an unreadable file is a hard error.
    //
    // [Audit 2026-12-07 #09 P3] The generic data-sync aliases (PRIVATE_KEY /
    // SYNC_PRIVATE_KEY) are no longer read unconditionally. They were never
    // documented, and a generic name is one any other process in the same
    // container may set — the publisher would silently adopt a foreign key
    // as its signing key. They are now gated behind the explicit opt-in
    // ALLOW_LEGACY_PRIVATE_KEY_ALIASES=true (see .env.example).
    privateKey:
      getSecret('PUBLISHER_PRIVATE_KEY') ??
      (legacyPrivateKeyAliasesAllowed()
        ? (looksLikePrivateKey((process.env.PRIVATE_KEY ?? '').trim())
            ? (process.env.PRIVATE_KEY ?? '').trim()
            : undefined) ??
          (looksLikePrivateKey((process.env.SYNC_PRIVATE_KEY ?? '').trim())
            ? (process.env.SYNC_PRIVATE_KEY ?? '').trim()
            : undefined)
        : undefined),
    // Support both data-publisher (KMS_PROVIDER + KMS_KEY_ID) and data-sync (AWS_KMS_KEY_ID) naming
    kmsProvider:
      (process.env.KMS_PROVIDER as any) ||
      (process.env.AWS_KMS_KEY_ID ? 'aws' : undefined) ||
      (process.env.AZURE_KEY_VAULT_NAME ? 'azure' : undefined),
    kmsKeyId: process.env.KMS_KEY_ID || process.env.AWS_KMS_KEY_ID || undefined,
    // AWS region (data-sync style env var)
    awsRegion: process.env.AWS_REGION,
    gasLimit: getEnvInt('GAS_LIMIT', 300000),
    maxFeePerGas: process.env.MAX_FEE_PER_GAS,
    maxPriorityFeePerGas: process.env.MAX_PRIORITY_FEE_PER_GAS,
    batchSize: getEnvInt('BATCH_SIZE', 50),
    txInterval: getEnvInt('TX_INTERVAL_MS', 2000),
    dryRun: publisherDryRun,

    // HashiCorp Vault configuration — support both naming conventions
    vault: process.env.VAULT_ADDR
      ? {
          addr: getEnv('VAULT_ADDR'),
          secretPath: getEnv(
            'VAULT_SECRET_PATH',
            process.env.VAULT_KEY_PATH || 'secret/data/fidesorigin'
          ),
          keyName: getEnv('VAULT_KEY_NAME', 'privateKey'),
          token: process.env.VAULT_TOKEN,
        }
      : undefined,
  },

  monitor: {
    enabled: getEnvBool('MONITOR_ENABLED', true),
    port: getEnvInt('MONITOR_PORT', 9090),
    metricsPath: getEnv('MONITOR_METRICS_PATH', '/metrics'),
    healthPath: getEnv('MONITOR_HEALTH_PATH', '/health'),
    alertWebhook: process.env.ALERT_WEBHOOK_URL,
    // [Audit 2026-12-07 #12 P3] Loopback by default: the monitoring endpoints
    // disclose env/pid/uptime/oracle balance and had no authentication.
    // Container deployments that scrape from outside must set
    // MONITOR_HOST=0.0.0.0 together with MONITOR_AUTH_TOKEN.
    host: getEnv('MONITOR_HOST', '127.0.0.1'),
    authToken: process.env.MONITOR_AUTH_TOKEN || undefined,
  },

  scheduler: {
    // Queue-driven publishing remains active when scheduled collection is disabled.
    enabled: !fatfOnly && getEnvBool('PUBLISHER_SCHEDULER_ENABLED', true),
    fullSync: getEnv('FULL_SYNC_CRON', '0 2 * * *'),
    incrementalSync: getEnv('INCREMENTAL_SYNC_CRON', '0 */4 * * *'),
  },

  batchSync: {
    enabled: !fatfOnly && getEnvBool('BATCH_SYNC_ENABLED', true),
  },

  cluster: {
    enabled: !fatfOnly && getEnvBool('CLUSTER_ENABLED', false),
    redisUrl: getEnv('REDIS_URL', 'redis://localhost:6379'),
    lockPrefix: getEnv('CLUSTER_LOCK_PREFIX', 'fidesorigin:lock'),
    lockTtl: getEnvInt('CLUSTER_LOCK_TTL', 60000),
    // [Audit-Fix #25] Lazy-evaluate hostname/instanceId instead of computing at module load time.
    // The original code called require('os').hostname() at module top level, which executes
    // before any env validation. This could cause premature crashes in test/CI environments.
    // Now it uses a getter that defers evaluation until first access.
    get instanceId() {
      // Cache after first access to avoid repeated calls
      const os = require('os');
      return process.env.INSTANCE_ID || `instance-${os.hostname()}-${process.pid}`;
    },
    heartbeatInterval: getEnvInt('CLUSTER_HEARTBEAT_INTERVAL', 10000),
  },

  fatf: {
    only: fatfOnly,
    readOnly: fatfReadOnly,
    chainWriteRedisUrl: isolatedWriter ? rawEnv('CHAIN_WRITE_REDIS_URL') : undefined,
    stateDir: path.join(getEnv('DATA_DIR', path.resolve(process.cwd(), 'logs')), 'fatf-state'),
    enabled: getEnvBool('FATF_ENABLED', true),
    cron: getEnv('FATF_CRON', '17 3 * * 1'),
    blacklistUrl: getEnv('FATF_BLACKLIST_URL', FATF_LISTS_URL),
    greylistUrl: getEnv('FATF_GREYLIST_URL', FATF_LISTS_URL),
    useFallback: getEnvBool('FATF_USE_FALLBACK', true),
    ofacTimeout: getEnvInt('OFAC_FETCH_TIMEOUT', 120000),
    riskRegistryAddress: getEnv('FATF_RISK_REGISTRY_ADDRESS'),
    // [Audit 2026-12-08 P1] FATF_ORACLE_PRIVATE_KEY_FILE is honoured as well.
    oraclePrivateKey: getSecret('FATF_ORACLE_PRIVATE_KEY'),
    gasLimit: getEnvInt('FATF_GAS_LIMIT', Math.min(300000, getEnvInt('GAS_LIMIT', 300000))),
    dryRun: fatfDryRun,
  },
};

// ── Validation ────────────────────────────────────────────────────────

/** KMS providers this build can actually sign with. */
const SUPPORTED_KMS_PROVIDERS = ['aws', 'vault'] as const;

const hasKMS = Boolean(config.publisher.kmsProvider && config.publisher.kmsKeyId);
const hasVault = config.publisher.kmsProvider === 'vault' && Boolean(config.publisher.vault);
const hasPlainKey = Boolean(config.publisher.privateKey);

// ── Startup preflight ─────────────────────────────────────────────────
// Collects EVERY problem before throwing, so an operator sees the full list
// of missing configuration in one error message instead of one variable per
// pod restart.
const startupProblems: string[] = [];

if (fatfOnly && !config.fatf.enabled) {
  startupProblems.push('  - PUBLISHER_FATF_ONLY requires FATF_ENABLED');
}

if (isolatedWriter) {
  try {
    const url = new URL(config.fatf.chainWriteRedisUrl ?? '');
    if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname || url.port === '0' ||
        url.search || url.hash || !/^\/?\d*$/.test(url.pathname)) {
      throw new Error('Invalid Redis endpoint');
    }
  } catch {
    startupProblems.push('  - CHAIN_WRITE_REDIS_URL must explicitly select the Redis shared with daily sync');
  }
}

for (const key of missingRequiredEnv) {
  startupProblems.push(`  - ${key}: not set (required, no default)`);
}

for (const key of REQUIRED_ENV_VARS) {
  const raw = process.env[key];
  if (raw !== undefined && raw.trim() === '') {
    startupProblems.push(`  - ${key}: set but empty`);
  }
}

if (!isolatedDryRun && !hasPlainKey && !hasKMS && !hasVault) {
  startupProblems.push(
    '  - KMS_PROVIDER / KMS_KEY_ID: no key manager configured. Set one of:\n' +
      '      * KMS_PROVIDER=aws + KMS_KEY_ID (real AWS KMS key id or ARN)\n' +
      '      * KMS_PROVIDER=vault + VAULT_ADDR + VAULT_SECRET_PATH + VAULT_KEY_NAME\n' +
      '      * PUBLISHER_PRIVATE_KEY (dev/test only — additionally requires NODE_ENV=development|test ' +
      'and ALLOW_LOCAL_SIGNER=true)'
  );
}

// [Audit 2026-12-08 P1] Fail closed on a misconfigured KMS. The key manager
// factory used to require kmsProvider AND kmsKeyId to match, so
// KMS_PROVIDER=aws with a missing/renamed KMS_KEY_ID fell through to the
// plaintext key — a silent downgrade from a managed key to a raw private key
// that only produced a WARN log line. A named KMS provider is now a hard
// configuration error when its companion settings are missing.
if (config.publisher.kmsProvider) {
  const provider = config.publisher.kmsProvider;
  if (provider === 'aws') {
    if (!config.publisher.kmsKeyId) {
      startupProblems.push(
        '  - KMS_KEY_ID: required when KMS_PROVIDER=aws (the publisher refuses to fall back to a plaintext key)'
      );
    }
  } else if (provider === 'vault') {
    if (!config.publisher.vault) {
      startupProblems.push('  - VAULT_ADDR: required when KMS_PROVIDER=vault');
    }
  } else if (provider === 'azure') {
    startupProblems.push(
      '  - KMS_PROVIDER=azure: Azure Key Vault signing is NOT implemented in data-publisher ' +
        '(it would fail at signer creation). Use KMS_PROVIDER=aws or KMS_PROVIDER=vault.'
    );
  } else {
    startupProblems.push(
      `  - KMS_PROVIDER=${provider}: unsupported provider. Supported: ${SUPPORTED_KMS_PROVIDERS.join(', ')}`
    );
  }
}

// [Audit 2026-12-08 P2] Range validation. Zero/negative values used to be
// accepted and only surfaced deep in the publish path (unminable transactions,
// out-of-gas batches, a signer that cannot produce a valid signature).
if (config.publisher.chainId <= 0) {
  startupProblems.push(
    `  - CHAIN_ID: must be a positive integer (got ${config.publisher.chainId})`
  );
}
if (config.publisher.gasLimit < 21000) {
  startupProblems.push(
    `  - GAS_LIMIT: must be >= 21000 (got ${config.publisher.gasLimit})`
  );
}
if (!/^\d+$/.test(rawEnv('FATF_GAS_LIMIT') ?? '300000') ||
    !Number.isSafeInteger(config.fatf.gasLimit) || config.fatf.gasLimit < 21000) {
  startupProblems.push(
    `  - FATF_GAS_LIMIT: must be >= 21000 (got ${config.fatf.gasLimit})`
  );
}
if (config.publisher.batchSize < 1 || config.publisher.batchSize > 1000) {
  startupProblems.push(
    `  - BATCH_SIZE: must be between 1 and 1000 (got ${config.publisher.batchSize})`
  );
}
if (config.publisher.txInterval < 0) {
  startupProblems.push(
    `  - TX_INTERVAL_MS: must be >= 0 (got ${config.publisher.txInterval})`
  );
}
for (const [key, value] of [
  ['MAX_FEE_PER_GAS', config.publisher.maxFeePerGas],
  ['MAX_PRIORITY_FEE_PER_GAS', config.publisher.maxPriorityFeePerGas],
] as const) {
  if (value === undefined) continue;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    startupProblems.push(`  - ${key}: must be a positive number (got "${value}")`);
  }
}

// [Audit 2026-12-08 P2] An empty RISK_REGISTRY_ADDRESS used to pass the
// "required" check and only failed later at the contract call.
for (const [key, value] of [
  ['RISK_REGISTRY_ADDRESS', config.publisher.riskRegistryAddress],
  ['FATF_RISK_REGISTRY_ADDRESS', config.fatf.riskRegistryAddress],
] as const) {
  if (!value) continue;
  if (!ethers.isAddress(value)) {
    startupProblems.push(`  - ${key}: "${value}" is not a valid EVM address`);
  }
}

if (startupProblems.length > 0) {
  throw new Error(
    'Publisher configuration is incomplete:\n' +
      startupProblems.join('\n') +
      '\nSet every missing value and restart. On Kubernetes these are supplied by the ' +
      'fidesorigin-publisher-config Secret (see k8s/README.md).'
  );
}

// [Audit 2026-12-08 P1] The plaintext-key guarantee must NOT depend on
// NODE_ENV being set to the exact string "production": the Docker image and
// the compose file did not set it at all, so the old guard was inert and the
// publisher happily signed with a plaintext key while claiming to be a
// development environment. The rule is now: a plaintext key is only
// acceptable in an explicit development/test environment (an unset NODE_ENV
// counts as production).
// [Audit 2026-12-08 P1] ORACLE_PRIVATE_KEY_FILE is honoured as well, so
// every secret declared in docker-compose.yml is actually read.
const oraclePrivateKeyEnv = getSecret('ORACLE_PRIVATE_KEY');
if (isProductionLikeEnv()) {
  const plainKeySources: string[] = [];
  if (config.publisher.privateKey) plainKeySources.push('PUBLISHER_PRIVATE_KEY');
  if (config.fatf.oraclePrivateKey) plainKeySources.push('FATF_ORACLE_PRIVATE_KEY');
  if (oraclePrivateKeyEnv) plainKeySources.push('ORACLE_PRIVATE_KEY');
  if (plainKeySources.length > 0) {
    throw new Error(
      'SECURITY VIOLATION: Plaintext private keys are forbidden outside development/test ' +
        `(current NODE_ENV="${process.env.NODE_ENV ?? ''}" is treated as production), even when KMS is also configured. ` +
        `Found: ${plainKeySources.join(', ')}. ` +
        'Remove the plaintext key(s) and use KMS_PROVIDER=aws (or vault). ' +
        'For a local developer run, set NODE_ENV=development AND ALLOW_LOCAL_SIGNER=true explicitly.'
    );
  }
}

if (config.publisher.dryRun) {
  console.warn('⚠️ DRY RUN MODE: No transactions will be sent to the blockchain');
}
