import fs from 'fs/promises';
import path from 'path';
import { createReadStream } from 'fs';
import csv from 'csv-parser';
import { DataSourceConfig, RawRiskData, RiskTier } from './types';
// [FIX 2026-10-02] 分级阈值单一事实源（别名导入，避免与本文件同名函数混淆）
import { scoreToTier as sharedScoreToTier } from './riskTier';
import logger from './logger';
// [Audit 2026-12-07 #08 P2] 本文件之前直接用 axios.get，绕过了 SSRF 守卫，
// 也没有响应体上限，错误页面会被当成数据解析。
import { safeAxiosGet } from './safe-http';

/**
 * Extended Data Collectors — additional sources beyond the base set
 */

/** Directory the local import files must live in. */
export const DEFAULT_IMPORT_DIR_NAME = 'data';

/**
 * Parse a risk score coming from an untrusted payload.
 * Never returns NaN and never leaves the 0..100 range.
 */
function parseRiskScore(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.trunc(n)));
}

/**
 * Resolve the base directory that local import files are confined to.
 * Override with CSV_IMPORT_DIR; the default is `<cwd>/data` (which is
 * `/app/data` inside the container, because WORKDIR is /app).
 */
export function resolveImportDir(baseDir?: string): string {
  // CSV_IMPORT_DIR → DATA_DIR (already used by batch-collector.ts) → <cwd>/data.
  const configured = (
    baseDir ??
    process.env.CSV_IMPORT_DIR ??
    process.env.DATA_DIR ??
    ''
  ).trim();
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), DEFAULT_IMPORT_DIR_NAME);
}

/** True when `candidate` is `base` itself or lies below it. */
function isInside(base: string, candidate: string): boolean {
  const rel = path.relative(base, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolve an import endpoint to an absolute path inside the import directory.
 *
 * [Audit 2026-12-07 #08 P2] The endpoint used to be passed to fs.readFile
 * verbatim, so a configuration value could read any file the process can
 * read (e.g. /etc/passwd, ~/.aws/credentials, a mounted secret). The path is
 * now confined to CSV_IMPORT_DIR and symlinks are resolved before the
 * containment check, so a symlink inside the directory cannot point outside.
 *
 * @throws when the resolved path escapes the import directory.
 */
export async function resolveImportPath(endpoint: string, baseDir?: string): Promise<string> {
  const base = resolveImportDir(baseDir);
  let raw = String(endpoint ?? '').trim();
  if (!raw) throw new Error('Import endpoint is empty');

  if (raw.startsWith('file://')) {
    try {
      raw = new URL(raw).pathname;
    } catch {
      throw new Error(`Invalid import endpoint: ${endpoint}`);
    }
  }

  const candidates: string[] = [];
  if (path.isAbsolute(raw)) candidates.push(path.resolve(raw));
  const relative = raw.replace(/^[\\/]+/, '').replace(/^[A-Za-z]:[\\/]/, '');
  if (relative) candidates.push(path.resolve(base, relative));

  let baseReal = base;
  try {
    baseReal = await fs.realpath(base);
  } catch {
    // The directory does not exist yet — the containment check still applies
    // to the lexically resolved path.
  }

  for (const candidate of candidates) {
    if (!isInside(base, candidate) && !isInside(baseReal, candidate)) continue;
    let resolved = candidate;
    try {
      resolved = await fs.realpath(candidate);
    } catch {
      // File may not exist — keep the lexical path for the error message.
    }
    if (!isInside(baseReal, resolved) && !isInside(base, resolved)) continue;
    return candidate;
  }

  throw new Error(
    `Import path is outside the import directory: ${endpoint} (allowed base: ${base})`
  );
}

// ============================================
// Elliptic API
// ============================================
export async function fetchElliptic(config: DataSourceConfig): Promise<RawRiskData[]> {
  if (!config.apiKey) {
    logger.warn('Elliptic API key not configured');
    return [];
  }

  // [Audit 2026-12-07 #08 P2] 原路径是 `v2/wallet Screening` —— 中间有一个空格，
  // 该 URL 永远 404，采集器只会返回空数组。
  // safeAxiosGet resolves with the parsed response body (not the axios response).
  const body = await safeAxiosGet<any>(`${config.endpoint}v2/wallet-screening`, {
    headers: {
      'x-api-key': config.apiKey,
      'Content-Type': 'application/json',
    },
    timeout: config.timeout,
    maxRedirects: 0,
  });

  const results: RawRiskData[] = [];

  for (const item of body?.entities || []) {
    // [Audit 2026-12-07 #08 P2] 原来这里是 `item.riskScore || item.riskScore || 0`：
    // 同一个键写了两遍，真正的备用键（score）从来没被读过，
    // 且 0 值会被 `||` 吞掉。
    const riskScore = parseRiskScore(item.riskScore ?? item.score);
    results.push({
      address: item.address.toLowerCase(),
      source: 'Elliptic',
      riskScore,
      tier: scoreToTier(riskScore),
      tags: item.tags || [],
      isSanctioned: item.sanctions || false,
      reason: item.description || 'Elliptic risk assessment',
      confidence: 0.92,
    });
  }

  return results;
}

// ============================================
// TRM Labs API
// [Audit-Fix #11] Throw NotImplemented error instead of silently returning empty array
// when API key is configured but the implementation is incomplete.
// ============================================
export async function fetchTRMLabs(config: DataSourceConfig): Promise<RawRiskData[]> {
  if (!config.apiKey) {
    logger.warn('TRM Labs API key not configured');
    return [];
  }

  // [Audit-Fix #11] The TRM Labs integration requires a list of addresses to screen,
  // but the current pipeline does not pass them. Throw an explicit error instead of
  // silently sending an empty array (which would always return zero results).
  throw new Error(
    'TRM Labs fetchTRMLabs: address batching not implemented. ' +
    'This connector requires a pre-collected list of addresses to screen. ' +
    'Pass addresses via config.endpoint or implement a dedicated address collection step.'
  );
}

// ============================================
// Local CSV File
// ============================================
export async function fetchCSV(config: DataSourceConfig): Promise<RawRiskData[]> {
  // [Audit 2026-12-07 #08 P2] 路径不再原样交给 fs —— 必须落在导入目录内。
  let filePath: string;
  try {
    filePath = await resolveImportPath(config.endpoint);
  } catch (err) {
    logger.error(`CSV file rejected: ${(err as Error).message}`);
    throw err;
  }

  try {
    await fs.access(filePath);
  } catch {
    logger.error(`CSV file not found: ${filePath}`);
    return [];
  }

  return new Promise((resolve, reject) => {
    const results: RawRiskData[] = [];

    createReadStream(filePath)
      .pipe(csv())
      .on('data', (row: any) => {
        try {
          const address = (row.address || row.addr || row.wallet)?.toLowerCase().trim();
          if (!address || !address.match(/^0x[0-9a-f]{40}$/)) return;

          // [Audit 2026-12-07 #08 P2] 原来是 `row.riskScore || row.riskScore || '0'`：
          // 同一个键写了两遍，真正的备用列（score）从来没被读过。
          const riskScore = parseRiskScore(row.riskScore ?? row.score);
          const tags = (row.tags || row.categories || '')
            .split(',')
            .map((t: string) => t.trim().toLowerCase())
            .filter((t: string) => t.length > 0);

          results.push({
            address,
            source: row.source || 'CSV-Import',
            riskScore,
            tier: scoreToTier(riskScore),
            tags,
            isSanctioned: row.sanctioned?.toLowerCase() === 'true' || tags.includes('sanctioned'),
            reason: row.reason || row.description || 'CSV imported risk data',
            confidence: parseFloat(row.confidence || '0.8'),
          });
        } catch (err) {
          logger.warn(`Failed to parse CSV row`, { row, error: (err as Error).message });
        }
      })
      .on('end', () => {
        logger.info(`Parsed ${results.length} records from CSV: ${filePath}`);
        resolve(results);
      })
      .on('error', reject);
  });
}

// ============================================
// JSON File (local or remote URL)
// ============================================
export async function fetchJSON(config: DataSourceConfig): Promise<RawRiskData[]> {
  let data: any;

  if (config.endpoint.startsWith('http')) {
    // [Audit 2026-12-07 #08 P2] 之前是裸 axios.get：绕过 SSRF 守卫、
    // 不校验 HTTP 状态码（404 的错误页面会被当成 JSON 解析）、
    // 没有响应体上限。现在统一走 safeAxiosGet。
    const response = await safeAxiosGet(config.endpoint, {
      timeout: config.timeout,
      maxRedirects: 0,
      responseType: 'json',
    });
    data = response;
  } else {
    // [Audit 2026-12-07 #08 P2] 本地 JSON 与 CSV 同属导入文件，一样受导入目录约束。
    const filePath = await resolveImportPath(config.endpoint);
    const content = await fs.readFile(filePath, 'utf-8');
    data = JSON.parse(content);
  }

  const results: RawRiskData[] = [];
  // [Audit 2026-12-07 #08 P2] 原来是 `data.addresses || data.results || []`：
  // 上游返回 200 但结构不对（例如 {"message":"Not Found"}、HTML 错误页、
  // 或字段名不认识的正常响应）时，items 静默变成 []，函数返回空结果且不报错 ——
  // 调用方无法区分「这个源没有风险数据」和「这个源坏了」，聚合日志只会说
  // "No data collected from any source"。现在形状不对就抛错，由 collector.ts
  // 记进 collectionErrors / sourceHealth。
  const items = Array.isArray(data)
    ? data
    : Array.isArray(data?.addresses)
      ? data.addresses
      : Array.isArray(data?.results)
        ? data.results
        : null;
  if (items === null) {
    throw new Error(
      `JSON source payload has an unexpected shape (expected an array, "addresses" or "results"): ${config.endpoint}`
    );
  }

  for (const item of items) {
    const address = (item.address || item.addr || item.wallet)?.toLowerCase().trim();
    if (!address || !address.match(/^0x[0-9a-f]{40}$/)) continue;

    // [Audit 2026-12-07 #08 P2] 原来这里是 `item.riskScore || item.riskScore || 0`。
    const riskScore = parseRiskScore(item.riskScore ?? item.score);
    const tags = Array.isArray(item.tags) ? item.tags :
      (item.tags || item.categories || '').split(',').map((t: string) => t.trim()).filter(Boolean);

    results.push({
      address,
      source: item.source || 'JSON-Import',
      riskScore,
      tier: scoreToTier(riskScore),
      tags,
      isSanctioned: item.sanctioned === true || tags.includes('sanctioned'),
      reason: item.reason || item.description || 'JSON imported risk data',
      confidence: item.confidence || 0.8,
    });
  }

  return results;
}

// ============================================
// Flashbots Protect RPC (MEV protection)
// ============================================
export function getFlashbotsProvider(rpcUrl: string): string {
  // Replace standard RPC with Flashbots Protect for transaction privacy
  if (rpcUrl.includes('mainnet')) {
    return 'https://rpc.flashbots.net';
  }
  return rpcUrl;
}

// ============================================
// Helper
// ============================================
// [FIX 2026-10-02] 改为复用 src/riskTier.ts 的单一实现（原本地拷贝用错阈值 20/40/60/80，
// 合约权威阈值是 30/50/80/95）。保留同名本地函数以最小化调用点改动。
function scoreToTier(score: number): RiskTier {
  return sharedScoreToTier(score);
}
