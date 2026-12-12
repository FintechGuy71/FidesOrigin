// GET /v1/public/onchain-profiles — Sepolia 链上档案数（官网指标带数据源）
//
// 官网是静态导出（apps/web/next.config.js 的 output: 'export'），浏览器侧没有可用的
// 服务端。此前链上档案数由浏览器直连 The Graph Studio，每个访客各消耗一次上游配额；
// 配额打满后全站指标静默退回缓存值（2026-12-12 生产 UI 校验因此连续 10 次失败）。
// 改由本网关统一查询并缓存：防护组合与 public/stats 一致 —— CORS 白名单
// （withMiddleware）+ 端点级限流 + 强制 GET-only。
const { checkRateLimit } = require('../../api/_middleware/rateLimit');
const { withMiddleware, sendError, SCOPE } = require('../../api/_lib/utils');

// 端点级配额：20 req/min/IP（独立计数桶）
const PUBLIC_LIMIT = { max: 20, window: 60, prefix: 'ratelimit:public-onchain-profiles' };

const SUBGRAPH_URL =
  process.env.SUBGRAPH_URL ||
  'https://api.studio.thegraph.com/query/1749664/fidesorigin-sepolia/version/latest';

const PAGE_SIZE = 1000;
const MAX_PROFILES = 100000;
const UPSTREAM_TIMEOUT_MS = 20000;
/* 与响应头的 60s CDN 窗口对齐的实例内缓存：同一实例的并发请求共用一次上游查询。 */
const CACHE_TTL_MS = 60000;
/* 上游失败后的冷却：配额耗尽期间不再逐请求去撞 429。 */
const FAILURE_COOLDOWN_MS = 30000;

let cached = null; // { value, expiresAt }
let lastFailureAt = 0;

async function countOnchainProfiles() {
  let lastId = '';
  let total = 0;
  const seenCursors = new Set();
  for (;;) {
    const query = `query($lastId:ID!){riskProfiles(first:${PAGE_SIZE},orderBy:id,orderDirection:asc,where:{id_gt:$lastId}){id}}`;
    const response = await fetch(SUBGRAPH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { lastId } }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Subgraph HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.errors) throw new Error('Subgraph metrics query failed');
    const rows = payload.data && payload.data.riskProfiles;
    if (!Array.isArray(rows)) throw new Error('Unexpected Subgraph metrics payload');
    total += rows.length;
    if (total > MAX_PROFILES) throw new Error('Metrics profile count exceeds safety bound');
    if (rows.length < PAGE_SIZE) return total;
    const last = rows[rows.length - 1];
    const nextId = last && last.id;
    if (typeof nextId !== 'string' || !nextId || seenCursors.has(nextId)) {
      throw new Error('Subgraph metrics pagination did not advance with a valid unique cursor');
    }
    seenCursors.add(nextId);
    lastId = nextId;
  }
}

async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  if (!(await checkRateLimit(req, res, PUBLIC_LIMIT))) return;

  const now = Date.now();
  if (cached && now < cached.expiresAt) {
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    return res.status(200).json({ onchain_profiles_total: cached.value });
  }
  if (now - lastFailureAt < FAILURE_COOLDOWN_MS) {
    res.setHeader('Cache-Control', 'no-store');
    return sendError(res, 503, 'ONCHAIN_PROFILES_UNAVAILABLE', 'On-chain profile count unavailable');
  }

  try {
    const value = await countOnchainProfiles();
    cached = { value, expiresAt: now + CACHE_TTL_MS };
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    return res.status(200).json({ onchain_profiles_total: value });
  } catch (error) {
    lastFailureAt = Date.now();
    console.error('[public/onchain-profiles] Subgraph error:', error.message);
    res.setHeader('Cache-Control', 'no-store');
    return sendError(res, 503, 'ONCHAIN_PROFILES_UNAVAILABLE', 'On-chain profile count unavailable');
  }
}

module.exports = withMiddleware(handler, SCOPE.PUBLIC);
