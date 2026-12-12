import { parseStringPromise } from 'xml2js';
import { DataSourceConfig, RawRiskData, RiskTier } from './types';
// [FIX 2026-10-02] 分级阈值单一事实源（别名导入，避免与本类同名方法混淆）
import { scoreToTier as chainScoreToTier } from './riskTier';
import logger from './logger';
import { fetchElliptic, fetchTRMLabs, fetchCSV, fetchJSON } from './collectors-extended';
// [Audit 2026-12-07 #08 P2] SSRF 守卫与响应体上限统一收敛到 ./safe-http。
// 之前守卫只存在于本文件，collectors-extended.ts / ofac-fetcher.ts /
// opensanctions-collector.ts / batch-collector.ts 全部绕过了它。
import { assertSafeUrl, safeAxiosGet } from './safe-http';

export { assertSafeUrl };

// [AUDIT FIX 2026-12-08 P1] OpenSanctions 单轮采集允许累积的最大记录数，
// 防止上游返回海量页面时把进程内存吃光。
const MAX_OPENSANCTIONS_RECORDS = 100000;

// ─── SSRF Protection ──────────────────────────────────────────────────────────
// [Audit 2026-12-07 #08 P2] 本地副本已删除，改为复用 ./safe-http。
// 原副本的两个缺陷：(1) IPv6 正则永远匹配不到 —— WHATWG URL.hostname 保留方括号，
// 环回地址是 "[::1]"、唯一本地地址是 "[fc00::1]"，/^fc00:/ 永不命中；
// (2) 只校验首个 URL，axios 后续最多 5 次重定向完全没有复检，
// 白名单主机可以 302 到 169.254.169.254。
// ./safe-http 改为按数值判定主机（IPv4 八位组 / IPv6 分组），
// 并对每一跳重定向重新校验，同时给所有上游响应体加上 32 MiB 上限。

/**
 * OpenSanctions entity schemas collected by the fatf collector.
 * [Audit 2026-12-07 #08 P2] 之前硬编码为 schema=Person，法人（Organization /
 * Company）实体整批被丢弃 —— 而法人正是持有加密地址最多的制裁对象。
 */
const OPENSANCTIONS_SCHEMAS = ['Person', 'Organization', 'Company'];

/**
 * Data Collector — fetches risk data from multiple sources
 */
export class DataCollector {
  private configs: Map<string, DataSourceConfig>;
  /**
   * Reachability of every source queried in the last collection round.
   * [Audit 2026-12-07 #12 P2] The monitor's data-source gauge had no call
   * site, so the "data source unreachable" alert could never fire.
   */
  private sourceHealth: Map<string, boolean> = new Map();
  /**
   * Per-source failure of the last collection round.
   * [AUDIT FIX 2026-12-08 P1] 采集失败（尤其是 OpenSanctions 分页中止）此前
   * 只被 log warning 吞掉，调用方无法区分「数据完整」与「被截断的部分数据」。
   */
  private collectionErrors: Map<string, string> = new Map();

  constructor(configs: DataSourceConfig[]) {
    this.configs = new Map(configs.map(c => [c.id, c]));
  }

  /** Per-source reachability of the last collection round. */
  getSourceHealth(): Record<string, boolean> {
    const health: Record<string, boolean> = {};
    for (const [id, healthy] of this.sourceHealth) health[id] = healthy;
    return health;
  }

  /**
   * Per-source failure message of the last collection round.
   * [AUDIT FIX 2026-12-08 P1] 调用方据此判断本轮数据是否被截断。
   */
  getCollectionErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    for (const [id, message] of this.collectionErrors) errors[id] = message;
    return errors;
  }

  /**
   * Collect data from all enabled sources
   */
  async collectAll(): Promise<RawRiskData[]> {
    const results: RawRiskData[] = [];
    const errors: string[] = [];
    this.collectionErrors.clear();

    for (const [id, config] of this.configs) {
      if (!config.enabled) {
        logger.debug(`Skipping disabled source: ${id}`);
        continue;
      }

      try {
        logger.info(`Collecting from ${config.name}...`, { source: id });
        const data = await this.collectFromSource(config);
        results.push(...data);
        this.sourceHealth.set(id, true);
        logger.info(`Collected ${data.length} records from ${config.name}`, { source: id, count: data.length });
      } catch (error) {
        const errMsg = `Failed to collect from ${config.name}: ${(error as Error).message}`;
        logger.error(errMsg, { source: id, error: (error as Error).stack });
        this.sourceHealth.set(id, false);
        this.collectionErrors.set(id, errMsg);
        errors.push(errMsg);
      }
    }

    if (errors.length > 0) {
      logger.warn(`Collection completed with ${errors.length} errors`, { errors });
    }

    return results;
  }

  /**
   * Collect from a single source with retry logic
   */
  private async collectFromSource(config: DataSourceConfig): Promise<RawRiskData[]> {
    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= config.retryCount; attempt++) {
      try {
        switch (config.id) {
          case 'ofac-sdn':
            return await this.fetchOFAC(config);
          case 'chainalysis':
            return await this.fetchChainalysis(config);
          case 'opensanctions':
            return await this.fetchOpenSanctions(config);
          case 'etherscan':
            return await this.fetchEtherscan(config);
          case 'elliptic':
            return await fetchElliptic(config);
          case 'trm-labs':
            return await fetchTRMLabs(config);
          case 'csv-import':
            return await fetchCSV(config);
          default:
            if (config.endpoint.endsWith('.json') || config.endpoint.startsWith('http')) {
              return await fetchJSON(config);
            }
            throw new Error(`Unknown source: ${config.id}`);
        }
      } catch (error) {
        lastError = error as Error;
        if (attempt < config.retryCount) {
          const delay = Math.min(1000 * Math.pow(2, attempt - 1) + Math.random() * 1000, 30000); // Exponential backoff + jitter, max 30s
          logger.warn(`Retry ${attempt}/${config.retryCount} for ${config.name} after ${delay}ms`, { source: config.id });
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }

    throw lastError || new Error(`Failed to collect from ${config.name} after ${config.retryCount} attempts`);
  }

  /**
   * Fetch OFAC SDN List (XML format)
   */
  private async fetchOFAC(config: DataSourceConfig): Promise<RawRiskData[]> {
    const response = await safeAxiosGet(config.endpoint, {
      timeout: config.timeout,
      responseType: 'text',
      maxRedirects: 5,
      validateStatus: (status: number) => status === 200,
    });

    const xml = response;
    const parsed = await parseStringPromise(xml, { explicitArray: false });

    const results: RawRiskData[] = [];

    // Extract addresses from OFAC SDN XML structure
    // The SDN list has publishInformation and sdnList -> sdnEntry
    const sdnEntries = parsed?.sdnList?.sdnEntry || [];
    const entries = Array.isArray(sdnEntries) ? sdnEntries : [sdnEntries];

    for (const entry of entries) {
      // Extract digital currency addresses from idList
      // OFAC SDN stores crypto addresses in idList.id, NOT addressList.address
      const idList = entry.idList?.id;
      if (idList) {
        const ids = Array.isArray(idList) ? idList : [idList];
        for (const id of ids) {
          const idType: string = id.idType || '';
          const idNumber: string = id.idNumber || '';
          // Match "Digital Currency Address - <CCY>"
          if (idType.toLowerCase().includes('digital currency address')) {
            const address = idNumber.trim().toLowerCase();
            // Validate Ethereum address format
            if (address.match(/^0x[0-9a-f]{40}$/)) {
              results.push({
                address,
                source: 'OFAC-SDN',
                riskScore: 100,
                tier: RiskTier.CRITICAL,
                tags: ['sanctioned', 'ofac'],
                isSanctioned: true,
                reason: entry.sdnName || 'OFAC SDN listed',
                confidence: 0.99,
              });
            }
          }
        }
      }
    }

    return results;
  }

  /**
   * Fetch Chainalysis API
   */
  private async fetchChainalysis(config: DataSourceConfig): Promise<RawRiskData[]> {
    if (!config.apiKey) {
      logger.warn('Chainalysis API key not configured, skipping');
      return [];
    }

    const data = await safeAxiosGet(`${config.endpoint}api/v1/risk`, {
      headers: { 'Authorization': `Bearer ${config.apiKey}` },
      timeout: config.timeout,
      maxRedirects: 5,
      validateStatus: (status: number) => status === 200,
    });
    const results: RawRiskData[] = [];

    for (const item of data?.entities || []) {
      if (!item.address || typeof item.address !== 'string') continue;
      const riskScore = item.riskScore || 0;
      const tier = this.scoreToTier(riskScore);

      results.push({
        address: item.address.toLowerCase(),
        source: 'Chainalysis',
        riskScore,
        tier,
        tags: item.categories || [],
        isSanctioned: item.sanctioned || false,
        reason: item.description || 'Chainalysis risk assessment',
        confidence: 0.9,
      });
    }

    return results;
  }

  /**
   * Fetch OpenSanctions API
   * [Audit-Fix #5] Implemented pagination loop to fetch all pages,
   * not just the first 1000 results.
   */
  private async fetchOpenSanctions(config: DataSourceConfig): Promise<RawRiskData[]> {
    const headers: Record<string, string> = {};
    if (config.apiKey) {
      headers['Authorization'] = `ApiKey ${config.apiKey}`;
    }

    const results: RawRiskData[] = [];
    const pageSize = 1000;
    const maxPages = 1000; // 硬上限，防止上游忽略 offset 时无限请求/累积内存
    let offset = 0;
    let hasMore = true;
    // [AUDIT FIX 2026-12-08 P1] 记录 *所有* 已出现的页面签名，而不是只与上一页比较。
    // 原实现只能发现「连续重复」：上游在 A/B 两页之间交替时永远不会被判重，
    // 循环会一直跑到 1000 页硬上限（每页最长 30s 超时 → 可挂起数小时）。
    const seenPageSignatures = new Set<string>();
    let pageCount = 0;

    while (hasMore) {
      pageCount += 1;
      if (pageCount > maxPages) throw new Error('OpenSanctions pagination exceeded safety bound');
      // [Audit 2026-12-07 #08 P2] 之前硬编码 schema=Person：法人实体整批被丢弃。
      // OpenSanctions 支持重复的 schema 查询参数。
      const schemaQuery = OPENSANCTIONS_SCHEMAS.map((s) => `schema=${encodeURIComponent(s)}`).join('&');
      const url = `${config.endpoint}entities/?${schemaQuery}&limit=${pageSize}&offset=${offset}`;
      const data = await safeAxiosGet(url, {
        headers,
        timeout: config.timeout,
        maxRedirects: 5,
        validateStatus: (status: number) => status === 200,
      });

      const pageResults = data?.results;
      if (!Array.isArray(pageResults)) throw new Error('Invalid OpenSanctions page payload');
      if (pageResults.length === 0) {
        hasMore = false;
        break;
      }
      const pageSignature = JSON.stringify(pageResults.map((entity: any) => entity?.id ?? entity?.caption ?? null));
      if (seenPageSignatures.has(pageSignature)) {
        throw new Error('OpenSanctions pagination returned a duplicate page');
      }
      seenPageSignatures.add(pageSignature);

      for (const entity of pageResults) {
        // Extract Ethereum addresses from properties
        const cryptoAddresses = entity?.properties?.cryptoAddress || [];
        for (const rawAddr of cryptoAddresses) {
          // [Audit 2026-12-07 #08 P2] OpenSanctions 既可能返回裸字符串，也可能返回
          // 值对象（{ value } / { address }）。原实现 `typeof addr !== 'string'`
          // 直接 continue，把对象形式的地址全部丢弃。
          const raw = typeof rawAddr === 'string' ? rawAddr : rawAddr?.value ?? rawAddr?.address ?? '';
          if (typeof raw !== 'string') continue;
          const address = raw.toLowerCase().trim();
          if (address.match(/^0x[0-9a-f]{40}$/)) {
            results.push({
              address,
              source: 'OpenSanctions',
              riskScore: entity?.properties?.riskScore || 80,
              tier: RiskTier.HIGH,
              tags: ['sanctioned', 'opensanctions'],
              isSanctioned: true,
              reason: entity?.caption || 'OpenSanctions listed entity',
              confidence: 0.85,
            });
          }
        }
      }

      // [AUDIT FIX 2026-12-08 P1] 同时限制累积记录数，防止上游返回海量页面时耗尽内存。
      if (results.length > MAX_OPENSANCTIONS_RECORDS) {
        throw new Error(
          'OpenSanctions pagination exceeded record cap of ' + MAX_OPENSANCTIONS_RECORDS + ' records'
        );
      }

      // If we got fewer than pageSize results, we've reached the end
      if (pageResults.length < pageSize) {
        hasMore = false;
      } else {
        offset += pageSize;
      }
    }

    return results;
  }

  /**
   * Fetch Etherscan labels
   */
  private async fetchEtherscan(config: DataSourceConfig): Promise<RawRiskData[]> {
    if (!config.apiKey) {
      logger.warn('Etherscan API key not configured, skipping');
      return [];
    }

    // Note: Etherscan doesn't have a direct "labels" API endpoint for all addresses
    // This is a placeholder implementation
    logger.warn('Etherscan label fetching not fully implemented — requires custom implementation');
    return [];
  }

  /**
   * Convert score (0-100) to tier
   * [FIX 2026-10-02] 改为委托 src/riskTier.ts 的单一实现。
   * 原本地拷贝用阈值 20/40/60/80，与合约 RiskRegistry.RiskTier 的 30/50/80/95 不符
   * （三份拷贝各写一套，导致漂移）。本包写链，tier 被 PolicyEngine 阻断逻辑消费。
   */
  private scoreToTier(score: number): RiskTier {
    return chainScoreToTier(score);
  }

  /**
   * Collect from a specific source by ID
   */
  async collectFromSourceId(sourceId: string): Promise<RawRiskData[]> {
    const config = this.configs.get(sourceId);
    if (!config) throw new Error(`Source not found: ${sourceId}`);
    if (!config.enabled) throw new Error(`Source disabled: ${sourceId}`);
    return this.collectFromSource(config);
  }
}

export default DataCollector;
