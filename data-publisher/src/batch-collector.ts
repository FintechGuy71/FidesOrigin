import { ethers, AbstractSigner, Contract } from 'ethers';
import fs from 'fs';
import path from 'path';
import logger from './logger';
import { config } from './config';
// [Audit 2026-12-07 #08 P2] 上游抓取走 SSRF 守卫（响应体上限 + 逐跳重定向复检）。
import { safeAxiosGet, safeAxiosGetRaw } from './safe-http';
import {
  isValidEthAddress,
  normalizeAddress,
  stringToBytes32,
  truncateUtf8,
  BYTES32_MAX_BYTES,
} from './address-utils';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface AddressBatch {
  addresses: string[];
  riskScores: number[];
  tiers: number[];
  sanctioned: boolean[];
  tags: string[][];
}

export interface SourceData {
  id: string;
  name: string;
  url: string;
  riskScore: number;
  tier: number;
  sanctioned: boolean;
  tag: string;
}

/**
 * Enriched address with country and entity metadata.
 * Enables FATF cross-matching: address → country → FATF tier.
 */
export interface EnrichedAddress {
  address: string;
  country: string;       // ISO country code or name from owner entity
  entityName: string;    // Name of the owner entity (e.g. "Iranian Entity")
  entityId: string;      // OpenSanctions entity ID
  lastSeen?: string;     // ISO timestamp of last update
}

export interface SyncState {
  lastSync: string;
  lastIncrementalSync?: string;
  sources: Record<string, {
    count: number;
    addresses: string[];
    /** Enriched metadata keyed by address (for country association & FATF tiering) */
    enriched?: Record<string, {
      country: string;
      entityName: string;
      entityId: string;
    }>;
    /** Addresses that failed on-chain publication (will be retried on next sync) */
    failed?: string[];
    /** Last HTTP ETag for conditional GET (e.g. ScamSniffer) */
    lastEtag?: string;
  }>;
}

export interface FetchOptions {
  /** If true, try delta URL first; fall back to last_seen filtering on full FTM. */
  incremental?: boolean;
  /** Number of days to look back for last_seen filter (default: 7). */
  days?: number;
  /** If true, skip the delta URL and use last_seen filter directly on full FTM. */
  skipDelta?: boolean;
  /** If true, also retry previously failed addresses for this source. */
  retryFailed?: boolean;
}

export interface BatchSyncOptions {
  incremental?: boolean;
  days?: number;
  dryRun?: boolean;
  retryFailed?: boolean;
}

// ─── FTM Internal Types ──────────────────────────────────────────────────────

interface FTMEntity {
  id: string;
  schema: string;
  caption: string;
  properties: Record<string, any>;
  datasets?: string[];
  first_seen?: string;
  last_seen?: string;
  referents?: string[];
}

interface FTMEntityMap {
  byId: Map<string, FTMEntity>;
  /** Reverse lookup: entityId → list of entity IDs that reference it in their properties */
  reverseRefs: Map<string, string[]>;
}

// ─── Source Configs ───────────────────────────────────────────────────────────

const OFAC_SOURCE: SourceData = {
  id: 'ofac-sdn',
  name: 'OFAC SDN CryptoWallets',
  url: 'https://data.opensanctions.org/datasets/latest/us_ofac_sdn/entities.ftm.json',
  riskScore: 100,
  tier: 4,        // CRITICAL — V2 supports CRITICAL tier
  sanctioned: true,
  tag: 'ofac-sdn',
};

const OFAC_DELTA_URL = 'https://data.opensanctions.org/datasets/latest/us_ofac_sdn/entities.delta.json';

const SCAM_SOURCE: SourceData = {
  id: 'scamsniffer',
  name: 'ScamSniffer Phishing Addresses',
  url: 'https://raw.githubusercontent.com/ScamSniffer/scam-database/main/blacklist/address.json',
  riskScore: 75,
  tier: 2,        // MEDIUM
  sanctioned: false,
  tag: 'scamsniffer-phishing',
};

const BATCH_MAX = 100; // Contract limit (RiskRegistry.BATCH_MAX_SIZE)
/** 单笔交易 gas 上限（5M）。超过则对半缩小批次后重试。 */
const MAX_GAS_LIMIT = 5000000n;
/** 批次之间的间隔（ms），避免连续打满 RPC。 */
const BATCH_DELAY_MS = 2000;
/** 国家标签前缀 country: 占用的字节数。 */
const COUNTRY_TAG_PREFIX = 'country:';
/** 标签编码失败时的兜底标签。 */
const FALLBACK_TAG = 'unknown-tag';
// [C3-fix] Use /app/data (K8s PVC mount) instead of __dirname (readOnlyRootFilesystem)
// Fallback to local dev path if DATA_DIR env not set
const DATA_DIR = process.env.DATA_DIR || '/app/data';
const STATE_FILE = path.join(DATA_DIR, 'synced-addresses.json');
const LOCK_FILE = path.join(DATA_DIR, 'synced-addresses.json.lock');
const STATE_BACKUP_FILE = path.join(DATA_DIR, 'synced-addresses.json.bak');

// ─── State Management (atomic + file-locked) ─────────────────────────────────

function loadState(): SyncState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      return JSON.parse(raw) as SyncState;
    }
  } catch (e: any) {
    logger.warn(`Failed to load sync state: ${(e as Error).message}`, { error: (e as Error).stack });
    // Attempt recovery from backup
    try {
      if (fs.existsSync(STATE_BACKUP_FILE)) {
        const raw = fs.readFileSync(STATE_BACKUP_FILE, 'utf-8');
        logger.warn('Recovered sync state from backup');
        return JSON.parse(raw) as SyncState;
      }
    } catch (backupErr: any) {
      logger.error('Backup recovery also failed', { error: backupErr.message });
    }
  }
  return { lastSync: new Date(0).toISOString(), sources: {} };
}

/** Acquire an exclusive file lock (PID-based) with 5-min staleness detection. */
function acquireLock(): boolean {
  try {
    // If lock exists and is stale (>5 min), remove it (process likely crashed)
    if (fs.existsSync(LOCK_FILE)) {
      try {
        const stat = fs.statSync(LOCK_FILE);
        const lockAgeMs = Date.now() - stat.mtimeMs;
        if (lockAgeMs > 5 * 60 * 1000) {
          logger.warn('Removing stale lock file (age > 5min)', { lockAgeMs });
          fs.unlinkSync(LOCK_FILE);
        } else {
          return false;
        }
      } catch {
        return false;
      }
    }
    fs.writeFileSync(LOCK_FILE, process.pid.toString(), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

function releaseLock(): void {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const pid = fs.readFileSync(LOCK_FILE, 'utf-8').trim();
      if (pid === process.pid.toString()) {
        fs.unlinkSync(LOCK_FILE);
      }
    }
  } catch {
    // best-effort
  }
}

/** Atomically write state file (write temp → rename + backup old). */
// [Audit-Fix #32] Note: saveState performs atomic write via temp+rename pattern.
// For multi-instance deployments, ensure only one instance writes to STATE_FILE at a time
// (enforced by the acquireLock function). The lock file is PID-based with 5-min staleness detection.
function saveState(state: SyncState): void {
  if (!acquireLock()) {
    logger.error('Could not acquire state file lock — another sync process may be running');
    throw new Error('State file is locked by another process');
  }
  try {
    // Backup existing state
    if (fs.existsSync(STATE_FILE)) {
      fs.copyFileSync(STATE_FILE, STATE_BACKUP_FILE);
    }
    // Atomic write via temp + rename; set restrictive permissions (owner-only)
    const tmpFile = STATE_FILE + '.tmp.' + process.pid;
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.chmodSync(tmpFile, 0o600);
    fs.renameSync(tmpFile, STATE_FILE);
    fs.chmodSync(STATE_FILE, 0o600);
  } finally {
    releaseLock();
  }
}

// ─── FTM Entity Parsing ─────────────────────────────────────────────────────

/**
 * Parse the FTM response (JSON array or JSON Lines) into a flat list of entities.
 * Handles large files gracefully and skips malformed lines/objects.
 */
function parseFTMResponse(data: string): FTMEntity[] {
  const trimmed = data.trim();
  if (!trimmed) return [];

  // Try JSON array first (OpenSanctions default export format)
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed) as any[];
      return arr.filter(e => e && typeof e === 'object');
    } catch (arrErr) {
      // [Fix] Remove fragile split(/\}\s*,\s*\{/) fallback that breaks on nested objects/strings with commas.
      // Fall through to JSON Lines parsing below.
      logger.warn('FTM JSON array parse failed, falling back to JSON Lines', {
        error: (arrErr as Error).message,
      });
    }
  }

  // JSON Lines: one entity per line
  const entities: FTMEntity[] = [];
  const lines = trimmed.split('\n');
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    try {
      const entity = JSON.parse(trimmedLine);
      if (entity && typeof entity === 'object') {
        entities.push(entity);
      }
    } catch {
      // skip malformed lines — log occasionally for debugging
      if (entities.length === 0) {
        logger.debug('Skipping malformed FTM line', { line: trimmedLine.slice(0, 200) });
      }
    }
  }
  return entities;
}

/**
 * Build a bidirectional entity map for cross-referencing owners.
 * OpenSanctions FTM relationships are stored in properties (e.g., holder, owner, ownershipAsset).
 */
function buildEntityMap(entities: FTMEntity[]): FTMEntityMap {
  const byId = new Map<string, FTMEntity>();
  const reverseRefs = new Map<string, string[]>();

  for (const ent of entities) {
    if (ent.id) {
      byId.set(ent.id, ent);
    }
  }

  // Second pass: build reverse references
  //
  // [Audit 2026-12-07 #08 P2] The membership test used Array.includes for every
  // candidate edge, which is O(n²) in the number of entities (the OFAC SDN
  // export has ~800 entities with several reference properties each). A Set per
  // target makes the lookup O(1); the insertion order is preserved, so the
  // resulting arrays are identical to the previous implementation.
  const reverseRefSets = new Map<string, Set<string>>();
  for (const ent of entities) {
    const props = ent.properties || {};
    for (const [_key, val] of Object.entries(props)) {
      if (!val) continue;
      const refs = Array.isArray(val) ? val : [val];
      for (const ref of refs) {
        const refId = typeof ref === 'string' ? ref : ref?.id;
        if (refId && typeof refId === 'string' && byId.has(refId)) {
          let set = reverseRefSets.get(refId);
          if (!set) {
            set = new Set<string>();
            reverseRefSets.set(refId, set);
          }
          set.add(ent.id);
        }
      }
    }
  }
  for (const [refId, set] of reverseRefSets) {
    reverseRefs.set(refId, Array.from(set));
  }

  return { byId, reverseRefs };
}

/**
 * Extract the first string value from a property that may be an array or object.
 * Handles FTM reference objects ({ id: string }) and value objects ({ value: string }).
 */
function extractFirstString(value: any, depth: number = 0): string | undefined {
  // [Fix] Prevent infinite recursion / stack overflow on cyclic or deeply nested objects
  if (depth > 10) return undefined;
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) {
    for (const v of value) {
      const s = extractFirstString(v, depth + 1);
      if (s) return s;
    }
  }
  if (typeof value === 'object') {
    // FTM reference objects use 'id'; value objects use 'value'
    return (
      value.id?.toString()?.trim() ||
      value.value?.toString()?.trim() ||
      undefined
    );
  }
  return undefined;
}

/**
 * Extract a list of string values from a property.
 */
function extractStringList(value: any): string[] {
  if (!value) return [];
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) {
    return value.map(extractFirstString).filter((s): s is string => !!s);
  }
  return [];
}

/**
 * Resolve the owner entity of a CryptoWallet and extract its country.
 *
 * OpenSanctions FTM relationships are modeled as properties:
 *   - CryptoWallet may have `properties.holder` or `properties.owner` pointing to the owner
 *   - Owner entity may have `properties.country`, `properties.nationality`, or `properties.jurisdiction`
 *
 * Strategy:
 *   1. Direct reference: check wallet's `properties.holder` / `properties.owner`
 *   2. Reverse lookup: find entities that reference this wallet (e.g., via `ownershipAsset`)
 *   3. Extract country from the first non-wallet entity found.
 */
function resolveOwnerCountry(
  wallet: FTMEntity,
  map: FTMEntityMap
): { country: string; entityName: string; entityId: string } {
  const { byId, reverseRefs } = map;

  // 1. Direct reference from wallet properties
  const props = wallet.properties || {};
  const directRefIds = [
    ...extractStringList(props.holder),
    ...extractStringList(props.owner),
    ...extractStringList(props.holderEntity),
  ];

  for (const refId of directRefIds) {
    const owner = byId.get(refId);
    if (owner && owner.schema !== 'CryptoWallet') {
      const country = extractCountry(owner);
      if (country) {
        return { country, entityName: owner.caption || owner.properties?.name?.[0] || 'Unknown', entityId: owner.id };
      }
    }
  }

  // 2. Reverse lookup: entities that reference this wallet
  const referringIds = reverseRefs.get(wallet.id) || [];
  for (const refId of referringIds) {
    const owner = byId.get(refId);
    if (owner && owner.schema !== 'CryptoWallet') {
      const country = extractCountry(owner);
      if (country) {
        return { country, entityName: owner.caption || owner.properties?.name?.[0] || 'Unknown', entityId: owner.id };
      }
    }
  }

  // 3. Fallback: use the wallet's own country if available (rare)
  const walletCountry = extractCountry(wallet);
  if (walletCountry) {
    return { country: walletCountry, entityName: wallet.caption || 'Unknown', entityId: wallet.id };
  }

  return { country: 'UNKNOWN', entityName: wallet.caption || 'Unknown', entityId: wallet.id };
}

/**
 * Extract country from an entity's properties.
 * Tries: country → nationality → jurisdiction → incorporation
 */
function extractCountry(entity: FTMEntity): string | undefined {
  const props = entity.properties || {};
  const country = extractFirstString(props.country || props.nationality);
  if (country) return country;

  const jurisdiction = extractFirstString(props.jurisdiction || props.incorporation);
  if (jurisdiction) return jurisdiction;

  // Some entities have country as a top-level field
  if (entity.caption && typeof entity.caption === 'string') {
    // Not a direct country, but we can use it as entity name
  }

  return undefined;
}

/**
 * Extract the crypto wallet address from a CryptoWallet entity.
 * Tries: properties.address → caption → properties.cryptoAddress
 * Validates strict Ethereum address format (0x + 40 hex chars).
 */
function extractWalletAddress(entity: FTMEntity): string | undefined {
  const props = entity.properties || {};
  const candidates = [
    extractFirstString(props.address),
    extractFirstString(props.cryptoAddress),
    extractFirstString(props.cryptoWallet),
    typeof entity.caption === 'string' ? entity.caption : undefined,
  ];

  for (const addr of candidates) {
    if (!addr) continue;
    const norm = normalizeAddress(addr);
    if (norm) return norm;
  }
  return undefined;
}

/** Hard cap for an upstream OFAC/OpenSanctions response body (bytes). */
const MAX_UPSTREAM_BYTES = 256 * 1024 * 1024;

// ─── Data Fetchers ───────────────────────────────────────────────────────────

/**
 * Fetch OFAC SDN crypto addresses from OpenSanctions FTM JSON.
 *
 * Supports incremental mode:
 *   - `incremental: true` → first tries delta URL, then falls back to `last_seen` filter.
 *   - `days: N` → only include entities whose `last_seen` is within N days.
 *
 * Returns enriched addresses with country and owner entity metadata,
 * enabling FATF cross-matching (address → country → FATF tier).
 */
export async function fetchOfacAddresses(options: FetchOptions = {}): Promise<EnrichedAddress[]> {
  const { incremental = false, days = 7, skipDelta = false } = options;

  // ─── Attempt 1: Delta URL (lightweight, fast) ─────────────────────────────
  if (incremental && !skipDelta) {
    try {
      const delta = await fetchOfacDelta();
      if (delta.length > 0) {
        logger.info(`OFAC delta fetched: ${delta.length} enriched addresses`);
        return delta;
      }
      logger.info('Delta URL returned empty; falling back to full FTM with last_seen filter');
    } catch (err: any) {
      logger.warn(`Delta fetch failed: ${err.message}; falling back to full FTM`, { error: err.message });
    }
  }

  // ─── Attempt 2: Full FTM with optional last_seen filter ───────────────────
  logger.info(`Fetching OFAC SDN from ${OFAC_SOURCE.url}${incremental ? ` (incremental, last ${days} days)` : ''}`);
  // [Audit 2026-12-07 #08 P2] 之前是裸 axios.get：没有响应体上限，重定向不复检。
  const body = await safeAxiosGet<string>(OFAC_SOURCE.url, {
    responseType: 'text',
    timeout: 120000,
    // The full OFAC FTM export is ~49 MB — the default 32 MiB cap is too low.
    maxContentLength: MAX_UPSTREAM_BYTES,
  });
  const entities = parseFTMResponse(body);
  logger.info(`OFAC FTM parsed: ${entities.length} total entities`);

  const map = buildEntityMap(entities);
  const cutoff = incremental ? new Date(Date.now() - days * 24 * 60 * 60 * 1000) : null;

  const enriched: EnrichedAddress[] = [];
  for (const entity of entities) {
    if (entity.schema !== 'CryptoWallet') continue;

    const addr = extractWalletAddress(entity);
    if (!addr) continue;

    // Incremental filter: only entities updated since cutoff
    if (cutoff) {
      const lastSeen = extractFirstString(entity.properties?.last_seen) || entity.last_seen;
      if (lastSeen) {
        const entityDate = new Date(lastSeen);
        if (entityDate < cutoff) continue;
      }
    }

    const { country, entityName, entityId } = resolveOwnerCountry(entity, map);

    enriched.push({
      address: addr,
      country: country || 'UNKNOWN',
      entityName: entityName || entity.caption || 'Unknown',
      entityId: entityId || entity.id,
      lastSeen: extractFirstString(entity.properties?.last_seen) || entity.last_seen,
    });
  }

  logger.info(`OFAC SDN ETH addresses fetched: ${enriched.length}${incremental ? ' (incremental)' : ''}`);
  return enriched;
}

/**
 * Fetch the delta update from OpenSanctions.
 * The delta file contains only entities that changed since the last full export.
 * Format: same FTM JSON as the full export, but with a subset of entities.
 */
async function fetchOfacDelta(): Promise<EnrichedAddress[]> {
  logger.info(`Fetching OFAC delta from ${OFAC_DELTA_URL}`);
  const body = await safeAxiosGet<string>(OFAC_DELTA_URL, {
    responseType: 'text',
    timeout: 30000,
    maxContentLength: MAX_UPSTREAM_BYTES,
  });

  const entities = parseFTMResponse(body);
  if (entities.length === 0) return [];

  const map = buildEntityMap(entities);
  const enriched: EnrichedAddress[] = [];

  for (const entity of entities) {
    if (entity.schema !== 'CryptoWallet') continue;

    const addr = extractWalletAddress(entity);
    if (!addr) continue;

    const { country, entityName, entityId } = resolveOwnerCountry(entity, map);

    enriched.push({
      address: addr,
      country: country || 'UNKNOWN',
      entityName: entityName || entity.caption || 'Unknown',
      entityId: entityId || entity.id,
      lastSeen: extractFirstString(entity.properties?.last_seen) || entity.last_seen,
    });
  }

  logger.info(`OFAC delta parsed: ${enriched.length} enriched addresses`);
  return enriched;
}

export interface ScamSnifferFetchOptions {
  /** 失败后的重试次数（默认 2）。 */
  retries?: number;
  /** 重试基础间隔（ms），按次数指数退避（默认 1000）。 */
  retryDelayMs?: number;
}

/**
 * 拉取 ScamSniffer 钓鱼地址列表（含重试）。
 *
 * [AUDIT FIX 2026-12-08 P1] 原实现只发一次请求，且对任何非数组响应都直接
 * 返回空数组 —— 上游 404 / 500 / 返回错误页都会被记成「本次没有新地址」，
 * runBatchSync 随后照常推进 state.lastSync，故障被彻底掩盖。
 * 现在：只接受 HTTP 200 + 数组响应，其余一律当作故障重试并向上抛出。
 */
export async function fetchScamSnifferAddresses(
  options: ScamSnifferFetchOptions = {}
): Promise<EnrichedAddress[]> {
  const retries = options.retries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? 1000;

  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetchScamSnifferOnce();
    } catch (err) {
      lastError = err as Error;
      if (attempt < retries) {
        const delay = retryDelayMs * Math.pow(2, attempt);
        logger.warn(
          `ScamSniffer fetch failed (attempt ${attempt + 1}/${retries + 1}), retrying in ${delay}ms`,
          { error: lastError.message }
        );
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError || new Error(`ScamSniffer fetch failed`);
}

/**
 * 单次拉取 ScamSniffer 并校验响应形状。
 * 任何异常都必须抛出 —— 调用方据此判定「源故障」，绝不能当成空结果。
 */
async function fetchScamSnifferOnce(): Promise<EnrichedAddress[]> {
  logger.info(`Fetching ScamSniffer from ${SCAM_SOURCE.url}`);
  // [Audit 2026-12-07 #08 P2] 之前是裸 axios.get：没有响应体上限，重定向不复检。
  const resp = await safeAxiosGetRaw(SCAM_SOURCE.url, {
    timeout: 30000,
    maxContentLength: MAX_UPSTREAM_BYTES,
    // [AUDIT FIX 2026-12-08 P1] 显式只接受 200：上游返回 404/500 时不能把
    // 错误页当成正常数据继续处理。
    validateStatus: (status: number) => status === 200,
  });

  // 双重保险：即使 validateStatus 被绕过（例如测试替身），也显式检查状态码。
  if (resp.status !== undefined && resp.status !== 200) {
    throw new Error(`ScamSniffer returned HTTP ${resp.status}`);
  }

  if (!Array.isArray(resp.data)) {
    throw new Error(
      `ScamSniffer response is not an array (type: ${typeof resp.data}) — upstream failure`
    );
  }

  const rawAddrs: string[] = resp.data;
  const validAddrs: string[] = [];

  for (const a of rawAddrs) {
    if (typeof a !== `string`) continue;
    const norm = normalizeAddress(a);
    if (norm) {
      validAddrs.push(norm);
    } else if (a.trim()) {
      logger.debug(`Skipping invalid ScamSniffer address`, { address: a.trim().slice(0, 50) });
    }
  }

  // Deduplicate
  const deduped = [...new Set(validAddrs)];

  const enriched: EnrichedAddress[] = deduped.map(addr => ({
    address: addr,
    country: 'UNKNOWN',
    entityName: 'ScamSniffer Phishing',
    entityId: `scam-${addr.slice(2, 10)}`,
  }));

  logger.info(
    `ScamSniffer ETH addresses fetched: ${enriched.length} valid (filtered ${rawAddrs.length - deduped.length} invalid/duplicate)`
  );
  return enriched;
}

// ─── Batch Publisher ─────────────────────────────────────────────────────────

/**
 * 单个标签的字节安全编码。
 *
 * [AUDIT FIX 2026-12-08 P1] 超长标签（例如 OFAC 的超长国家名）必须被截断，
 * 而不是让 encodeBytes32String 抛错 —— 抛错会被批次级 catch 吞掉，
 * 结果是整批最多 100 个地址一起失败。
 */
function encodeTagSafely(tag: string): string {
  try {
    return stringToBytes32(tag);
  } catch (err) {
    logger.warn("Failed to encode tag - falling back to a generic tag", {
      tag: String(tag).slice(0, 60), error: (err as Error).message?.slice(0, 120)
    });
    return stringToBytes32(FALLBACK_TAG);
  }
}

/**
 * 取回交易所在区块的时间戳。
 *
 * 合约把 profile.lastUpdated 写成 uint32(block.timestamp)，
 * 因此「本次是否真的写入」= lastUpdated >= 该区块的时间戳。
 */
async function resolveMinedTimestamp(
  provider: ethers.Provider | undefined,
  receipt: { blockNumber?: number | null; getBlock?: () => Promise<{ timestamp?: number }> } | null
): Promise<number | null> {
  if (!receipt) return null;
  if (provider && receipt.blockNumber !== undefined && receipt.blockNumber !== null) {
    try {
      const block = await provider.getBlock(receipt.blockNumber);
      if (block && typeof block.timestamp === "number") return Number(block.timestamp);
    } catch (err) {
      logger.warn("Failed to resolve the mined block timestamp by block number", {
        error: (err as Error).message?.slice(0, 120)
      });
    }
  }
  if (typeof receipt.getBlock === "function") {
    try {
      const block = await receipt.getBlock();
      if (block && typeof block.timestamp === "number") return Number(block.timestamp);
    } catch (err) {
      logger.warn("Failed to resolve the mined block timestamp from the receipt", {
        error: (err as Error).message?.slice(0, 120)
      });
    }
  }
  return null;
}

/**
 * 发布一个批次（最多 BATCH_MAX 个地址）。
 *
 * 返回 retrySmaller=true 表示该批次对 gas 上限来说太大，调用方应缩小批次重试。
 */
async function publishChunk(
  registry: Contract,
  chunk: {
    addresses: string[];
    riskScores: number[];
    tiers: number[];
    sanctioned: boolean[];
    tags: string[][];
  },
  dryRun: boolean,
  provider?: ethers.Provider
): Promise<{ succeeded: string[]; failed: string[]; retrySmaller: boolean }> {
  const succeeded: string[] = [];
  const failed: string[] = [];

  if (dryRun) {
    succeeded.push(...chunk.addresses);
    return { succeeded, failed, retrySmaller: false };
  }

  try {
    // [AUDIT FIX 2026-12-08 P1] 标签逐个做字节安全编码：
    // 单个超长标签不得让整批地址一起失败。
    const encodedTags = chunk.tags.map(tags => tags.map(t => encodeTagSafely(t)));

    let estimatedGas: bigint;
    try {
      estimatedGas = await registry.batchUpdateRiskProfiles.estimateGas(
        chunk.addresses,
        chunk.riskScores,
        chunk.tiers,
        chunk.sanctioned,
        encodedTags
      );
    } catch (err) {
      logger.warn(`Batch gas estimation failed (size: ${chunk.addresses.length})`, {
        error: (err as Error).message?.slice(0, 120)
      });
      if (chunk.addresses.length > 1) {
        return { succeeded, failed, retrySmaller: true };
      }
      failed.push(...chunk.addresses);
      return { succeeded, failed, retrySmaller: false };
    }

    const gasLimit = (estimatedGas * 120n) / 100n; // 20% buffer
    if (gasLimit > MAX_GAS_LIMIT) {
      logger.warn(`Gas limit ${gasLimit} exceeds maximum ${MAX_GAS_LIMIT}; splitting the batch`, {
        size: chunk.addresses.length
      });
      if (chunk.addresses.length > 1) {
        return { succeeded, failed, retrySmaller: true };
      }
      failed.push(...chunk.addresses);
      return { succeeded, failed, retrySmaller: false };
    }

    const tx = await registry.batchUpdateRiskProfiles(
      chunk.addresses,
      chunk.riskScores,
      chunk.tiers,
      chunk.sanctioned,
      encodedTags,
      { gasLimit }
    );
    // [P1-Fix] Add timeout to prevent infinite hanging on tx.wait()
    // [AUDIT FIX 2026-12-08 P1] 超时定时器必须在竞速结束后清理：否则每个批次都会
    // 留下一个挂起的 120s 定时器，Node 事件循环无法退出（jest worker 被强制结束）。
    let receipt: ethers.TransactionReceipt | null = null;
    let timeoutHandle: NodeJS.Timeout | undefined;
    try {
      receipt = await Promise.race([
        tx.wait(1),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(
            () => reject(new Error("Transaction confirmation timeout after 120s")),
            120_000
          );
        }),
      ]);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }

    // receipt can be null if the network drops the tx before confirmation
    if (!receipt) {
      logger.error(`Batch tx receipt is null (network timeout?): ${tx.hash.slice(0, 16)}...`);
      failed.push(...chunk.addresses);
      return { succeeded, failed, retrySmaller: false };
    }

    if (receipt.status !== 1) {
      logger.error(`Batch tx reverted: ${tx.hash.slice(0, 16)}...`);
      failed.push(...chunk.addresses);
      return { succeeded, failed, retrySmaller: false };
    }

    // [AUDIT FIX 2026-12-08 P1] 校验必须以「本次交易所在区块的时间戳」为基准。
    // 原实现只判断 lastUpdated > 0：任何历史上写过的地址都永久满足该条件，
    // 合约因 1 小时频率限制而跳过的地址也会被误判为已发布；
    // 且 getRiskProfile 抛错（RPC 故障）时同样被记成成功。
    const minedAt = await resolveMinedTimestamp(provider, receipt);
    if (minedAt === null) {
      logger.error("Cannot resolve the mined block timestamp - treating the batch as unverified", {
        blockNumber: receipt.blockNumber
      });
      failed.push(...chunk.addresses);
      return { succeeded, failed, retrySmaller: false };
    }

    const verifiedSuccess: string[] = [];
    const contractSkipped: string[] = [];
    const unverified: string[] = [];

    for (const addr of chunk.addresses) {
      try {
        // getRiskProfile returns: (riskScore, tier, tags, lastUpdated, isSanctioned)
        const profile = await registry.getRiskProfile(addr);
        const lastUpdated = profile && profile[3] ? Number(profile[3]) : 0;
        if (lastUpdated >= minedAt) {
          verifiedSuccess.push(addr);
        } else {
          // 陈旧状态 / 合约跳过（频率限制等）→ 本次并未写入，需要重试
          contractSkipped.push(addr);
        }
      } catch (err) {
        // [AUDIT FIX 2026-12-08 P1] RPC 读取失败不能算成功：算作未验证并重试
        unverified.push(addr);
        logger.warn("Failed to verify the on-chain profile", {
          address: addr,
          error: (err as Error).message?.slice(0, 120)
        });
      }
    }

    if (contractSkipped.length > 0) {
      logger.warn(`Contract skipped ${contractSkipped.length} addresses (likely duplicates or no changes)`, {
        skipped: contractSkipped.slice(0, 10)
      });
      // Mark skipped addresses as failed so they will be retried on next sync
      failed.push(...contractSkipped);
    }
    if (unverified.length > 0) {
      logger.warn(`${unverified.length} addresses could not be verified on-chain; they will be retried`, {
        unverified: unverified.slice(0, 10)
      });
      failed.push(...unverified);
    }
    succeeded.push(...verifiedSuccess);

    logger.info(
      `Batch published: ${tx.hash.slice(0, 16)}... (${verifiedSuccess.length} verified, ` +
      `${contractSkipped.length} skipped, ${unverified.length} unverified)`
    );
  } catch (e: any) {
    logger.error(
      `Batch publish failed: ${(e as Error).message?.slice(0, 120)} (size: ${chunk.addresses.length})`,
      { error: (e as Error).message?.slice(0, 120), batchSize: chunk.addresses.length }
    );
    failed.push(...chunk.addresses);
  }

  return { succeeded, failed, retrySmaller: false };
}

/**
 * 把一批地址发布到链上（批次大小自适应）。
 *
 * [AUDIT FIX 2026-12-08 P1] 原实现固定 100 地址一批：gas 估算超过 5M 上限时
 * 直接抛错，异常被批次级 catch 吞掉后整批（最多 100 个地址）全部标记失败，
 * 而错误信息只是让运维手工「Reduce batch size」—— 没有任何自动兜底。
 * 现在批次大小自适应：估算超限时对半缩小并重试同一段地址，最小到 1 个地址。
 *
 * @param provider 用于取回出块时间戳（校验本次写入），可选
 */
export async function publishBatches(
  wallet: AbstractSigner,
  registry: Contract,
  batch: AddressBatch,
  dryRun: boolean,
  provider?: ethers.Provider
): Promise<{
  success: number;
  failed: number;
  succeededAddresses: string[];
  failedAddresses: string[];
}> {
  if (config.fatf.only) throw new Error('Batch writes disabled in FATF-only mode');
  const total = batch.addresses.length;
  if (total === 0) {
    return { success: 0, failed: 0, succeededAddresses: [], failedAddresses: [] };
  }

  const succeededAddresses: string[] = [];
  const failedAddresses: string[] = [];

  // [P1-fix] 先整体过滤非法地址：单个非法地址不应污染整批的失败计数
  const validAddresses: string[] = [];
  const validScores: number[] = [];
  const validTiers: number[] = [];
  const validSanctioned: boolean[] = [];
  const validTags: string[][] = [];
  const invalidAddresses: string[] = [];

  for (let i = 0; i < total; i++) {
    const addr = batch.addresses[i];
    if (!isValidEthAddress(addr)) {
      invalidAddresses.push(addr);
      continue;
    }
    validAddresses.push(addr);
    validScores.push(batch.riskScores[i]);
    validTiers.push(batch.tiers[i]);
    validSanctioned.push(batch.sanctioned[i]);
    validTags.push(batch.tags[i] ?? []);
  }

  if (invalidAddresses.length > 0) {
    logger.warn(`Skipping ${invalidAddresses.length} invalid addresses in batch`, {
      invalidAddresses: invalidAddresses.slice(0, 5)
    });
    failedAddresses.push(...invalidAddresses);
  }

  // 起始批次大小取运维配置（BATCH_SIZE），但不得超过合约硬上限 BATCH_MAX_SIZE = 100。
  let chunkSize = Math.max(1, Math.min(BATCH_MAX, config.publisher.batchSize));
  let offset = 0;
  let batchIndex = 0;

  while (offset < validAddresses.length) {
    const size = Math.min(chunkSize, validAddresses.length - offset);
    batchIndex += 1;
    const chunk = {
      addresses: validAddresses.slice(offset, offset + size),
      riskScores: validScores.slice(offset, offset + size),
      tiers: validTiers.slice(offset, offset + size),
      sanctioned: validSanctioned.slice(offset, offset + size),
      tags: validTags.slice(offset, offset + size),
    };

    logger.info(
      `Publishing batch ${batchIndex} (${chunk.addresses.length} addresses)`,
      { batchIndex, batchSize: chunk.addresses.length, chunkSize }
    );

    const outcome = await publishChunk(registry, chunk, dryRun, provider);

    if (outcome.retrySmaller && size > 1) {
      chunkSize = Math.max(1, Math.floor(size / 2));
      logger.warn("Batch is too large for the gas limit - retrying with a smaller chunk", {
        from: size,
        to: chunkSize,
        batchIndex
      });
      continue; // 同一段地址用更小的批次重试
    }

    succeededAddresses.push(...outcome.succeeded);
    failedAddresses.push(...outcome.failed);
    offset += size;

    // Small delay between batches
    if (offset < validAddresses.length) {
      await new Promise(resolve => setTimeout(resolve, BATCH_DELAY_MS));
    }
  }

  return {
    success: succeededAddresses.length,
    failed: failedAddresses.length,
    succeededAddresses,
    failedAddresses,
  };
}

/**
 * 构造国家标签（bytes32 安全）。
 *
 * [AUDIT FIX 2026-12-08 P1] 上游 country 是自由文本，长度不受控；
 * 必须为 country: 前缀预留字节预算，否则整批地址会因单条超长标签而失败。
 */
export function buildCountryTag(country: string): string {
  const normalized = String(country ?? "")
    .toLowerCase()
    .replace(/\s+/g, "_");
  const budget = BYTES32_MAX_BYTES - COUNTRY_TAG_PREFIX.length;
  return `${COUNTRY_TAG_PREFIX}${truncateUtf8(normalized, budget)}`;
}

// ─── Main Sync ───────────────────────────────────────────────────────────────

/**
 * Run a full or incremental delta sync of all data sources.
 *
 * @param options.incremental — if true, only fetch entities updated in the last N days
 * @param options.days — lookback window for incremental mode (default 7)
 * @param options.dryRun — override config dryRun
 */
export async function runBatchSync(options: BatchSyncOptions = {}): Promise<{
  totalNew: number;
  published: number;
  failed: number;
  sources: Record<string, number>;
}> {
  if (config.fatf.only) throw new Error('Batch sync disabled in FATF-only mode');
  const { incremental = false, days = 7, dryRun: dryRunOverride, retryFailed = false } = options;

  logger.info('=== FidesOrigin Batch Risk Data Sync ===');
  if (incremental) {
    logger.info(`Incremental mode: last ${days} days`);
  }
  if (retryFailed) {
    logger.info('Retry-failed mode: will re-attempt previously failed addresses');
  }

  const state = loadState();
  const now = new Date().toISOString();

  // Connect
  const provider = new ethers.JsonRpcProvider(config.publisher.rpcUrl, config.publisher.chainId);
  // Use key-manager for secure key handling (KMS/Vault/Plain)
  const { createKeyManager } = await import('./kms-key-manager');
  const keyManager = await createKeyManager(provider);
  const wallet = await keyManager.getSigner() as ethers.Wallet;
  const walletAddress = await keyManager.getAddress();
  const registry = new ethers.Contract(
    config.publisher.riskRegistryAddress,
    [
      'function batchUpdateRiskProfiles(address[] accounts, uint8[] riskScores, uint8[] tiers, bool[] isSanctionedList, bytes32[][] tags) external',
      'function hasRole(bytes32 role, address account) view returns (bool)',
      'function getRiskProfile(address addr) view returns (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool isSanctioned)',
    ],
    wallet
  );

  // Verify role (use walletAddress, not wallet.address — wallet may be a wrapped Signer)
  const ORACLE_ROLE = '0x68e79a7bf1e0bc45d0a330c573bc367f9cf464fd326078812f301165fbda4ef1';
  if (!(await registry.hasRole(ORACLE_ROLE, walletAddress))) {
    throw new Error('Account does not have ORACLE_ROLE');
  }

  const dryRun = dryRunOverride ?? config.publisher.dryRun;
  const results: Record<string, number> = {};
  let totalPublished = 0;
  let totalFailed = 0;

  // ─── Source 1: OFAC SDN (with country enrichment) ─────────────────────────
  const ofacEnriched = await fetchOfacAddresses({ incremental, days, retryFailed });
  // [Audit-Fix #15] Use Set for O(1) membership checks instead of Array.includes() which is O(n).
  // For large datasets (10k+ addresses), Array.includes causes significant performance degradation.
  const ofacSynced = new Set(state.sources[OFAC_SOURCE.id]?.addresses || []);
  const ofacFailed = new Set(state.sources[OFAC_SOURCE.id]?.failed || []);

  // Build the candidate list: new addresses + previously failed (if retryFailed)
  const ofacCandidates = ofacEnriched.filter(e => {
    if (ofacSynced.has(e.address)) return false;
    if (ofacFailed.has(e.address) && !retryFailed) return false;
    return true;
  });

  if (ofacCandidates.length > 0) {
    const batch: AddressBatch = {
      addresses: ofacCandidates.map(e => e.address),
      riskScores: ofacCandidates.map(() => OFAC_SOURCE.riskScore),
      tiers: ofacCandidates.map(() => OFAC_SOURCE.tier),
      sanctioned: ofacCandidates.map(() => OFAC_SOURCE.sanctioned),
      // [AUDIT FIX 2026-12-08 P1] country 是自由文本（如 "Korea, Democratic People's Republic of"），
      // 必须按字节预算截断：否则整条 country: 标签会超过 31 字节而无法编码。
      tags: ofacCandidates.map(e => [OFAC_SOURCE.tag, buildCountryTag(e.country)]),
    };
    const { success, failed, succeededAddresses, failedAddresses } = await publishBatches(wallet, registry, batch, dryRun, provider);
    totalPublished += success;
    totalFailed += failed;
    results[OFAC_SOURCE.id] = success;

    // Only mark SUCCESSFULLY published addresses as synced
    for (const addr of succeededAddresses) {
      ofacSynced.add(addr);
      ofacFailed.delete(addr); // remove from failed if it was there
    }
    // Track newly failed addresses
    for (const addr of failedAddresses) {
      ofacFailed.add(addr);
    }

    // Update enriched metadata only for succeeded addresses
    const existingEnriched = state.sources[OFAC_SOURCE.id]?.enriched || {};
    for (const e of ofacCandidates) {
      if (succeededAddresses.includes(e.address)) {
        existingEnriched[e.address] = {
          country: e.country,
          entityName: e.entityName,
          entityId: e.entityId,
        };
      }
    }
    state.sources[OFAC_SOURCE.id] = {
      count: ofacSynced.size,
      // [Audit-Fix #15] Note: For very large datasets (>100k addresses), consider periodically
      // pruning the addresses array or migrating to a Bloom filter for space efficiency.
      addresses: Array.from(ofacSynced),
      enriched: existingEnriched,
      failed: Array.from(ofacFailed),
    };
    if (!dryRun) saveState(state);
  } else {
    logger.info('No new OFAC addresses to sync');
    results[OFAC_SOURCE.id] = 0;
  }

  // ─── Source 2: ScamSniffer ─────────────────────────────────────────────────
  const scamEnriched = await fetchScamSnifferAddresses();
  const scamSynced = new Set(state.sources[SCAM_SOURCE.id]?.addresses || []);
  const scamFailed = new Set(state.sources[SCAM_SOURCE.id]?.failed || []);

  const scamCandidates = scamEnriched.filter(e => {
    if (scamSynced.has(e.address)) return false;
    if (scamFailed.has(e.address) && !retryFailed) return false;
    return true;
  });

  if (scamCandidates.length > 0) {
    const batch: AddressBatch = {
      addresses: scamCandidates.map(e => e.address),
      riskScores: scamCandidates.map(() => SCAM_SOURCE.riskScore),
      tiers: scamCandidates.map(() => SCAM_SOURCE.tier),
      sanctioned: scamCandidates.map(() => SCAM_SOURCE.sanctioned),
      tags: scamCandidates.map(() => [SCAM_SOURCE.tag]),
    };
    const { success, failed, succeededAddresses, failedAddresses } = await publishBatches(wallet, registry, batch, dryRun, provider);
    totalPublished += success;
    totalFailed += failed;
    results[SCAM_SOURCE.id] = success;

    for (const addr of succeededAddresses) {
      scamSynced.add(addr);
      scamFailed.delete(addr);
    }
    for (const addr of failedAddresses) {
      scamFailed.add(addr);
    }

    state.sources[SCAM_SOURCE.id] = {
      count: scamSynced.size,
      addresses: Array.from(scamSynced),
      failed: Array.from(scamFailed),
    };
    if (!dryRun) saveState(state);
  } else {
    logger.info('No new ScamSniffer addresses to sync');
    results[SCAM_SOURCE.id] = 0;
  }

  state.lastSync = now;
  if (incremental) {
    state.lastIncrementalSync = now;
  }
  // D2-013 fix: don't persist state in dryRun mode
  if (!dryRun) saveState(state);

  logger.info(
    `=== Batch sync complete: ${ofacCandidates.length + scamCandidates.length} new, ${totalPublished} published, ${totalFailed} failed ===`,
    { totalNew: ofacCandidates.length + scamCandidates.length, published: totalPublished, failed: totalFailed }
  );

  return {
    totalNew: ofacCandidates.length + scamCandidates.length,
    published: totalPublished,
    failed: totalFailed,
    sources: results,
  };
}

// ─── CLI Helpers ─────────────────────────────────────────────────────────────

function parseCliArgs(): BatchSyncOptions {
  const args = process.argv.slice(2);
  const options: BatchSyncOptions = {};

  for (const arg of args) {
    if (arg === '--incremental' || arg === '-i') {
      options.incremental = true;
    } else if (arg === '--dry-run' || arg === '-d') {
      options.dryRun = true;
    } else if (arg === '--retry-failed' || arg === '-r') {
      options.retryFailed = true;
    } else if (arg.startsWith('--days=')) {
      const days = parseInt(arg.split('=')[1], 10);
      if (!isNaN(days) && days > 0) {
        options.days = days;
      }
    } else if (arg === '--help' || arg === '-h') {
      console.log(`
FidesOrigin Batch Collector — CLI Usage

Options:
  --incremental, -i     Enable incremental mode (delta URL or last_seen filter)
  --days=N              Lookback window for incremental mode (default: 7)
  --retry-failed, -r    Retry previously failed on-chain publishes
  --dry-run, -d         Skip blockchain transactions
  --help, -h            Show this help

Examples:
  npx ts-node src/batch-collector.ts --incremental --days=3
  npx ts-node src/batch-collector.ts --dry-run
  npx ts-node src/batch-collector.ts --incremental --days=14 --dry-run
  npx ts-node src/batch-collector.ts --retry-failed
`);
      process.exit(0);
    }
  }

  return options;
}

// ─── CLI / Test ─────────────────────────────────────────────────────────────

if (require.main === module) {
  const cliOptions = parseCliArgs();

  runBatchSync(cliOptions)
    .then(r => {
      console.log('\nResult:', JSON.stringify(r, null, 2));
      process.exit(0);
    })
    .catch(e => {
      console.error('Fatal error:', e);
      process.exit(1);
    });
}
