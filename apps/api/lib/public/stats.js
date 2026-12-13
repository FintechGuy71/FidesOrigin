// GET /v1/public/stats — 公开只读聚合统计（官网首页指标带数据源）
//
// 面向 fidesorigin.com 构建期 fetch（scripts/fetch-metrics.mjs）与前端直读。
// 防护组合与 public/risk-check 一致：CORS 白名单（withMiddleware）
//   + 全局 60/min/IP 限流 + 本端点 20/min/IP 更严限流 + 强制 GET-only。
// 只读代理到后端 /api/v1/public/stats（聚合计数，无任何地址级明细）。
const { proxyToBackend } = require('../../api/_lib/proxy');
const { aggregateCache, sendAggregate } = require('./aggregate-cache');
const { checkRateLimit } = require('../../api/_middleware/rateLimit');
const { withMiddleware, sendError, sendUpstreamError, SCOPE } = require('../../api/_lib/utils');

// 端点级配额：20 req/min/IP（独立计数桶）
const PUBLIC_LIMIT = { max: 20, window: 60, prefix: 'ratelimit:public-stats' };

const readStats = aggregateCache(async () => {
  // A 28s cold start used to interrupt the first request. Keep the 51s total budget.
  const response = await proxyToBackend('/api/v1/public/stats', {
    timeoutMs: 35000,
    retries: 1,
    retryDelayMs: 1000,
    retryTimeoutMs: 15000,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error('Statistics unavailable'), { response, data });
  }
  const counts = ['risk_addresses_total', 'risk_addresses_high', 'monitored_transactions', 'blocked_today'];
  if (response.status !== 200 || !Number.isSafeInteger(data?.risk_addresses_total)
      || counts.some(key => key in data && (!Number.isSafeInteger(data[key]) || data[key] < 0))
      || typeof data.generated_at !== 'string' || !Number.isFinite(Date.parse(data.generated_at))) {
    throw new Error('Unexpected statistics payload');
  }
  return data;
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
    if (error.response) {
      return sendUpstreamError(res, error.response, error.data, 'PUBLIC_STATS_FAILED', 'Statistics unavailable');
    }
    console.error('[public/stats] Proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withMiddleware(handler, SCOPE.PUBLIC);
