import { FidesOriginClient, resolveChainId } from './client';
import { DEFAULT_API_BASE_URL } from './config';
import { toAddressRisk, toBatchRiskCheckResponse, normalizeRiskLevel } from './risk-mapper';
import {
  AddressRisk,
  RiskCheckOptions,
  BatchRiskCheckRequest,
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
 * import { checkAddress } from '@fidesorigin/sdk';
 * 
 * const risk = await checkAddress('0x123...', 'YOUR_API_KEY');
 * console.log(risk.risk.level); // 'low', 'medium', 'high', 'critical'
 * ```
 */
export async function checkAddress(
  address: string,
  apiKey: string,
  options: RiskCheckOptions & { baseUrl?: string; hmacSecret?: string } = {}
): Promise<AddressRisk> {
  const { baseUrl = DEFAULT_API_BASE_URL, chain, hmacSecret } = options;

  // [MEDIUM Fix #15] 使用缓存的 singleton client
  const client = getCachedClient(baseUrl, apiKey, hmacSecret);

  // [P2-1] 此前硬编码 chainId:1 并丢弃调用方传入的链名 → 永远静默查询以太坊
  const result = await client.checkRisk({
    address,
    chainId: chain ? resolveChainId(chain) : 1,
    signal: options.signal,
  });
  return toAddressRisk(result);
}

/**
 * Batch risk check for multiple addresses
 * 
 * @example
 * ```typescript
 * import { checkBatchAddresses } from '@fidesorigin/sdk';
 * 
 * const result = await checkBatchAddresses(
 *   ['0x123...', '0x456...'],
 *   'YOUR_API_KEY'
 * );
 * ```
 */
export async function checkBatchAddresses(
  addresses: string[],
  apiKey: string,
  options: { baseUrl?: string; chain?: import('./types').Chain; detailed?: boolean; hmacSecret?: string } = {}
): Promise<BatchRiskCheckResponse> {
  const { baseUrl = DEFAULT_API_BASE_URL, chain, detailed, hmacSecret } = options;
  
  // [MEDIUM Fix #15] 使用缓存的 singleton client
  const client = getCachedClient(baseUrl, apiKey, hmacSecret);
  
  // [AUDIT FIX 2026-09-18 R3-L10] 原把 detailed 布尔误映射为 amount:'0' 参数
  // 发往 API（金额字段被污染）。detailed 仅影响返回粒度，不应产生 amount。
  /* [AUDIT FIX 2026-09-18 R3] batchCheckRisk 返回 BatchRiskCheckResult
     （results: RiskCheckResult[]），契约是 BatchRiskCheckResponse
     （results: AddressRisk[]）。显式映射（与 client.checkBatchAddresses 同逻辑）。 */
  // [P2-1] 链名统一经 resolveChainId 解析，不再硬编码以太坊
  const result = await client.batchCheckRisk({
    addresses,
    chainId: chain ? resolveChainId(chain) : 1,
  });
  return toBatchRiskCheckResponse(result);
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
 * import { isRisky, checkAddress } from '@fidesorigin/sdk';
 * 
 * const risk = await checkAddress('0x123...', 'YOUR_API_KEY');
 * if (isRisky(risk.risk.level, 'medium')) {
 *   console.log('Address is risky!');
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
 * Safe requires positive evidence: a known address, an explicit low level and
 * backend-supplied confidence. Passing only a level is intentionally rejected.
 */
export function isSafe(risk: AddressRisk | RiskLevel): boolean {
  if (typeof risk === 'string') return false;
  return risk.knownAddress === true
    && risk.risk.level === 'low'
    && risk.risk.confidence !== null
    && risk.risk.confidence > 0;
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
 * const riskyAddresses = filterByRiskLevel(results, 'high');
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
    // [P2-1] 链名必须被解析，此前硬编码 chainId:1 → 永远查询以太坊
    const result = await this.client.checkRisk({
      address,
      chainId: options?.chain ? resolveChainId(options.chain) : 1,
      signal: options?.signal,
    });
    return toAddressRisk(result);
  }

  /**
   * Check multiple addresses
   */
  async checkBatch(
    addresses: string[],
    options?: Omit<BatchRiskCheckInput, 'addresses'>
  ): Promise<BatchRiskCheckResponse> {
    const result = await this.client.batchCheckRisk({ addresses, chainId: options?.chainId || 1 });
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
