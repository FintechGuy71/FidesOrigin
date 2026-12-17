// GET /v1/public/stats — 公开只读聚合统计（官网首页指标带数据源）
//
// 面向 fidesorigin.com 构建期 fetch（scripts/fetch-metrics.mjs）与前端直读。
// 防护组合与 public/risk-check 一致：CORS 白名单（withMiddleware）
//   + 全局 60/min/IP 限流 + 本端点 20/min/IP 更严限流 + 强制 GET-only。
// 只读代理到后端 /api/v1/public/stats（聚合计数，无任何地址级明细）。
const { proxyToBackend } = require('../../api/_lib/proxy');
const { aggregateCache, sendAggregate } = require('./aggregate-cache');
const { checkRateLimit } = require('../../api/_middleware/rateLimit');
const { withMiddleware, sendError, SCOPE } = require('../../api/_lib/utils');

// 端点级配额：20 req/min/IP（独立计数桶）
const PUBLIC_LIMIT = { max: 20, window: 60, prefix: 'ratelimit:public-stats' };

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

// A stale all-row count would reintroduce unmatched lookups and duplicate networks.
// Validate before caching and expose only the versioned aggregate fields.
function publicStatistics(data) {
  if (data?.methodology !== 'sepolia-tagged-v1' || typeof data.generated_at !== 'string'
      || !ISO_INSTANT.test(data.generated_at) || !Number.isFinite(Date.parse(data.generated_at))
      // Date.parse normalizes invalid days such as February 30. Check the local calendar fields too.
      || !new Date(data.generated_at.slice(0, 19) + 'Z').toISOString().startsWith(data.generated_at.slice(0, 19))) {
    throw new Error('Missing statistics methodology or timestamp');
  }
  const { ofac, uksl, opensanctions, scam_sniffer } = data.sources ?? {};
  const sources = { ofac, uksl, opensanctions, scam_sniffer };
  const counts = {
    risk_addresses_total: data.risk_addresses_total,
    risk_addresses_high: data.risk_addresses_high,
    sanctions_addresses: data.sanctions_addresses,
    phishing_addresses: data.phishing_addresses,
    overlap_addresses: data.overlap_addresses,
    monitored_transactions: data.monitored_transactions,
    blocked_today: data.blocked_today,
  };
  if (![...Object.values(counts), ...Object.values(sources)].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Invalid statistics counts');
  }
  const { sanctions_addresses: sanctions, phishing_addresses: phishing, overlap_addresses: overlap } = counts;
  if (Math.max(ofac, uksl, opensanctions) > sanctions || sanctions > ofac + uksl + opensanctions
      || phishing !== scam_sniffer || overlap > Math.min(sanctions, phishing)
      || counts.risk_addresses_total !== sanctions - overlap + phishing
      || counts.risk_addresses_high > counts.risk_addresses_total) {
    throw new Error('Inconsistent statistics counts');
  }
  return { methodology: data.methodology, ...counts, sources, generated_at: data.generated_at };
}

const readStats = aggregateCache(async () => {
  // A 28s cold start used to interrupt the first request. Keep the 51s total budget.
  const response = await proxyToBackend('/api/v1/public/stats', {
    timeoutMs: 35000,
    retries: 1,
    retryDelayMs: 1000,
    retryTimeoutMs: 15000,
  });
  if (!response.ok) {
    throw Object.assign(new Error('Statistics unavailable'), { status: response.status });
  }
  if (response.status !== 200) throw new Error('Unexpected statistics status');
  return publicStatistics(await response.json().catch(() => null));
});

async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  if (!(await checkRateLimit(req, res, PUBLIC_LIMIT))) return;

  try {
    return sendAggregate(res, await readStats());
  } catch (error) {
    res.setHeader('Cache-Control', 'no-store');
    if (Number.isInteger(error.status) && error.status >= 400 && error.status < 600) {
      return sendError(res, error.status, 'PUBLIC_STATS_FAILED', 'Statistics unavailable');
    }
    console.error('[public/stats] Proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withMiddleware(handler, SCOPE.PUBLIC);
