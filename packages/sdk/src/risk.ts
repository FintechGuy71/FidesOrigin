import { FidesOriginClient } from './client';
import { hasCurrentAllow } from './screening';
import { DEFAULT_API_BASE_URL } from './config';
import { toBatchRiskCheckResponse, normalizeRiskLevel } from './risk-mapper';
import {
  AddressRisk,
  RiskCheckOptions,
  BatchRiskCheckInput,
  BatchRiskCheckResponse,
  RiskLevel
} from './types';

/**
 * Risk Assessment Helper Functions
 * 
 * Provides convenient methods for risk assessment operations
 */

// [MEDIUM Fix #15] 使用单例 client 避免每次调用 checkAddress 都创建新实例
// [P3-3] 缓存键改为 baseUrl + apiKey 的哈希（不把 API 密钥明文写进 map 键），
// 并用 LRU 上限避免无界增长。
const MAX_CACHED_CLIENTS = 32;
const _clientCache = new Map<string, FidesOriginClient>();

/** FNV-1a 哈希：用于把 API 密钥折叠成不可逆的短键。 */
function hashSecret(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function getCachedClient(baseUrl: string, apiKey: string, hmacSecret?: string): FidesOriginClient {
  // [R1] hmacSecret 必须进缓存键：否则先缓存的无签名 client 会被后续带签名的
  // 调用复用，签名静默丢失（后端对 /api/v1/ 下的写操作强制验签，
  // backend/app/core/security.py:547-572）。
  const cacheKey = `${baseUrl}:${hashSecret(apiKey)}:${hmacSecret ? hashSecret(hmacSecret) : ''}`;
  const cached = _clientCache.get(cacheKey);
  if (cached) {
    // LRU：命中后移到队尾
    _clientCache.delete(cacheKey);
    _clientCache.set(cacheKey, cached);
    return cached;
  }

  const client = new FidesOriginClient({ baseUrl, apiKey, hmacSecret });
  _clientCache.set(cacheKey, client);
  while (_clientCache.size > MAX_CACHED_CLIENTS) {
    const oldest = _clientCache.keys().next();
    if (oldest.done) break;
    _clientCache.delete(oldest.value);
  }
  return client;
}

/**
 * Internal helper: number of cached clients (LRU bound is 32).
 *
 * Exported for tests only — the package entry re-exports risk helpers by name,
 * so this never becomes part of the published API.
 */
export function getClientCacheSize(): number {
  return _clientCache.size;
}

/**
 * Quick risk check - one line integration
 * 
 * @example
 * ```typescript
 * import { checkAddress } from '@fintechguy71/fidesorigin-sdk';
 *
 * async function screen(address: string, baseUrl: string, apiKey: string) {
 *   const row = await checkAddress(address, apiKey, { baseUrl, chain: 'sepolia' });
 *   console.log(row.risk.level, row.screening?.action, row.errorCode);
 * }
 * ```
 */
export async function checkAddress(
  address: string,
  apiKey: string,
  options: RiskCheckOptions & { baseUrl?: string; hmacSecret?: string } = {}
): Promise<AddressRisk> {
  const { baseUrl = DEFAULT_API_BASE_URL, hmacSecret } = options;

  // [MEDIUM Fix #15] 使用缓存的 singleton client
  const client = getCachedClient(baseUrl, apiKey, hmacSecret);

  return client.checkAddress(address, options);
}

/**
 * Batch risk check for multiple addresses
 * 
 * @example
 * ```typescript
 * import { checkBatchAddresses } from '@fintechguy71/fidesorigin-sdk';
 *
 * async function screenBatch(addresses: string[], baseUrl: string, apiKey: string, hmacSecret: string) {
 *   const result = await checkBatchAddresses(addresses, apiKey, {
 *     baseUrl, hmacSecret, chain: 'sepolia', operation: 'screen',
 *   });
 *   for (const row of result.results) console.log(row.index, row.evaluationStatus, row.errorCode);
 * }
 * ```
 */
export async function checkBatchAddresses(
  addresses: string[],
  apiKey: string,
  options: RiskCheckOptions & { baseUrl?: string; detailed?: boolean; hmacSecret?: string } = {}
): Promise<BatchRiskCheckResponse> {
  const { baseUrl = DEFAULT_API_BASE_URL, hmacSecret, ...scope } = options;
  const client = getCachedClient(baseUrl, apiKey, hmacSecret);
  return client.checkBatchAddresses({ ...scope, addresses });
}

/**
 * Check if an address is considered risky
 * 
 * @param riskLevel - The risk level to check
 * @param threshold - The threshold level (default: 'medium')
 * @returns true if risk level is at or above threshold
 * 
 * @example
 * ```typescript
 * import { isRisky, type AddressRisk } from '@fintechguy71/fidesorigin-sdk';
 *
 * function showRisk(row: AddressRisk) {
 *   if (isRisky(row.risk.level, 'medium')) console.log('Review required');
 * }
 * ```
 */
export function isRisky(
  riskLevel: RiskLevel,
  threshold: RiskLevel = 'medium'
): boolean {
  /* [Audit 2026-12-07 #18 P3] 此前对任何无法识别的档位字符串都返回 false
     （fail-open）：拼错的 'Critical'、后端新增的档位，一律被当成「不 risky」。
     现在先把两个参数归一化（无法识别 → 'unknown'），并且对无法判定的情形
     保守处理（fail-closed）：没有证据证明地址低于阈值，就不能报成安全。 */
  const level = normalizeRiskLevel(riskLevel);
  const limit = normalizeRiskLevel(threshold);
  const levels: Record<Exclude<RiskLevel, 'unknown'>, number> = {
    low: 0,
    medium: 1,
    high: 2,
    critical: 3,
  };
  // 阈值无法识别 → 无法比较，保守返回 true
  if (limit === 'unknown') return true;
  // 风险档位无法识别 → 无法证明它低于阈值，保守返回 true
  if (level === 'unknown') return true;
  return levels[level] >= levels[limit];
}

/**
 * A current screening decision and a known low-risk profile are both required.
 * Legacy profiles and level strings remain available for display.
 */
export function isSafe(risk: AddressRisk | RiskLevel): boolean {
  if (typeof risk === 'string') return false;
  return risk?.knownAddress === true
    && risk.risk?.level === 'low'
    && typeof risk.risk.confidence === 'number'
    && Number.isFinite(risk.risk.confidence)
    && risk.risk.confidence > 0
    && risk.risk.confidence <= 1
    && hasCurrentAllow(risk);
}

/**
 * Get risk color for UI display
 * 
 * @param riskLevel - The risk level
 * @returns CSS color value
 */
export function getRiskColor(riskLevel: RiskLevel): string {
  const colors: Record<RiskLevel, string> = {
    unknown: '#6B7280',  // Gray
    low: '#10B981',      // Green
    medium: '#F59E0B',   // Yellow/Orange
    high: '#EF4444',     // Red
    critical: '#7C2D12'  // Dark Red
  };
  
  return colors[riskLevel] || '#6B7280';
}

/**
 * Get risk label for display
 * 
 * @param riskLevel - The risk level
 * @returns Human readable label
 */
export function getRiskLabel(riskLevel: RiskLevel): string {
  const labels: Record<RiskLevel, string> = {
    unknown: 'Unknown Risk',
    low: 'Low Risk',
    medium: 'Medium Risk',
    high: 'High Risk',
    critical: 'Critical Risk'
  };
  
  return labels[riskLevel] || 'Unknown Risk';
}

/**
 * Filter addresses by risk level
 * 
 * @param addresses - Array of address risk assessments
 * @param minRiskLevel - Minimum risk level to include
 * @returns Filtered array of risky addresses
 * 
 * @example
 * ```typescript
 * import { filterByRiskLevel, type AddressRisk } from '@fintechguy71/fidesorigin-sdk';
 * const flagged = (rows: AddressRisk[]) => filterByRiskLevel(rows, 'high');
 * ```
 */
export function filterByRiskLevel(
  addresses: AddressRisk[],
  minRiskLevel: RiskLevel
): AddressRisk[] {
  return addresses.filter(addr => isRisky(addr.risk.level, minRiskLevel));
}

/**
 * Sort addresses by risk score (highest first)
 * 
 * @param addresses - Array of address risk assessments
 * @returns Sorted array
 */
export function sortByRiskScore(addresses: AddressRisk[]): AddressRisk[] {
  return [...addresses].sort((a, b) => b.risk.score - a.risk.score);
}

/**
 * Get risk statistics for a batch of addresses
 * 
 * @param addresses - Array of address risk assessments
 * @returns Statistics object
 */
export function getRiskStatistics(addresses: AddressRisk[]): {
  total: number;
  byLevel: Record<RiskLevel | 'unknown', number>;
  averageScore: number;
  highestRisk: AddressRisk | null;
} {
  const stats = {
    total: addresses.length,
    byLevel: {
      low: 0,
      medium: 0,
      high: 0,
      critical: 0,
      unknown: 0
    } as Record<RiskLevel | 'unknown', number>,
    averageScore: 0,
    highestRisk: null as AddressRisk | null
  };
  
  if (addresses.length === 0) {
    return stats;
  }
  
  let totalScore = 0;
  let maxScore = -1;
  
  addresses.forEach(addr => {
    // [Audit 2026-12-07 #18 P3] 此前直接用后端返回的原始字符串做下标：
    // 未识别的档位会写到 byLevel 的新键上并得到 NaN 计数（byLevel 的形状被破坏）。
    // 现在先归一化，无法识别的档位计入 'unknown'。
    const level = normalizeRiskLevel(addr.risk?.level);
    stats.byLevel[level] = (stats.byLevel[level] ?? 0) + 1;
    
    const score = addr.risk?.score || 0;
    totalScore += score;
    
    if (score > maxScore) {
      maxScore = score;
      stats.highestRisk = addr;
    }
  });
  
  stats.averageScore = Math.round((totalScore / addresses.length) * 100) / 100;
  
  return stats;
}

/**
 * Risk Assessment Class
 * 
 * Provides a fluent interface for risk assessment operations
 */
export class RiskAssessor {
  private client: FidesOriginClient;

  constructor(client: FidesOriginClient) {
    this.client = client;
  }

  /**
   * Check single address risk
   */
  async check(address: string, options?: RiskCheckOptions): Promise<AddressRisk> {
    return this.client.checkAddress(address, options);
  }

  /**
   * Check multiple addresses
   */
  async checkBatch(
    addresses: string[],
    options?: Omit<BatchRiskCheckInput, 'addresses'>
  ): Promise<BatchRiskCheckResponse> {
    const result = await this.client.batchCheckRisk({
      ...options,
      addresses,
      chainId: options?.chainId ?? 1,
    });
    return toBatchRiskCheckResponse(result);
  }

  /**
   * Find high-risk addresses from a list
   */
  async findHighRisk(
    addresses: string[],
    threshold: RiskLevel = 'high'
  ): Promise<AddressRisk[]> {
    const result = await this.checkBatch(addresses);
    return filterByRiskLevel(result.results, threshold);
  }

  /**
   * Safe requires every address to have positive, explicit low-risk evidence.
   */
  async validateAllSafe(addresses: string[]): Promise<{
    safe: boolean;
    riskyAddresses: AddressRisk[];
    unknownAddresses: AddressRisk[];
  }> {
    const result = await this.checkBatch(addresses);
    const unknownAddresses = result.results.filter((address) => !isSafe(address) && address.risk.level === 'unknown');
    const riskyAddresses = result.results.filter((address) => !isSafe(address) && address.risk.level !== 'unknown');
    return {
      safe: unknownAddresses.length === 0 && riskyAddresses.length === 0,
      riskyAddresses,
      unknownAddresses,
    };
  }
}

// Re-export types
export * from './types';
