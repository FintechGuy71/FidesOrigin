// GET /v1/public/risk-check — 公开只读地址风险查询
//
// 面向 fidesorigin.com 前端（address-check 页）的免 key 公开端点。
// 防护组合：CORS 白名单（withMiddleware）+ 全局 60/min/IP 限流（withMiddleware）
//           + 本端点 20/min/IP 更严限流（共享 middleware/rateLimit.js ——
//             Redis 后端跨实例一致，IP 提取走 TRUST_PROXY 语义）
//           + 强制 GET-only + 参数严格校验。
// 只读代理到后端 /api/v1/address/{address}/risk，不接受任何写操作。
const { localizeEvidence } = require('./risk-descriptions');
const { screeningContext, matchesScope } = require('../screening');
const { withRecordScope } = require('../record-scope');
const { screenIssuers } = require('../issuer-screening');
const { proxyToBackend } = require('../../api/_lib/proxy');
const { checkRateLimit } = require('../../api/_middleware/rateLimit');
const {
  withMiddleware,
  isValidEthereumAddress,
  sendError,
  sendUpstreamError,
  SCOPE,
} = require('../../api/_lib/utils');

// 端点级配额：20 req/min/IP（与全局限流不同的独立计数桶）
const PUBLIC_LIMIT = { max: 20, window: 60, prefix: 'ratelimit:public' };
const READ_ONLY_HEADER = 'X-FidesOrigin-Read-Only';

async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  // 端点级更严限流（Redis 后端；跨 serverless 实例一致）
  if (!(await checkRateLimit(req, res, PUBLIC_LIMIT))) return;

  const { address, lang = 'en' } = req.query || {};
  if (!['en', 'cn', 'tw', 'jp'].includes(lang)) {
    return sendError(res, 400, 'BAD_REQUEST', 'lang must be en, cn, tw or jp');
  }

  if (!address) {
    return sendError(res, 400, 'BAD_REQUEST', 'Missing required query parameter: address');
  }
  if (typeof address !== 'string' || !isValidEthereumAddress(address)) {
    return sendError(res, 400, 'INVALID_ADDRESS', 'Invalid Ethereum address format');
  }

  const resolved = screeningContext(req.query);
  if (resolved.error) {
    return sendError(res, 400, resolved.error, resolved.message);
  }

  // Some hosts collapse repeated query keys before populating req.query.
  // Reject ambiguous requests before a normal lookup can persist a score.
  const readOnly = Object.hasOwn(req.query, 'read_only');
  const raw = new URLSearchParams(req.url?.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '');
  const includeIssuer = Object.hasOwn(req.query, 'include_issuer');
  const includeFlags = raw.getAll('include_issuer');
  if ([...Object.keys(req.query), ...raw.keys()].some(key => key.startsWith('include_issuer[')) ||
      (includeFlags.length && (!includeIssuer || includeFlags.length !== 1 || includeFlags[0] !== 'true')) ||
      (includeIssuer && (req.query.include_issuer !== 'true' ||
        (!req.query.chain && !req.query.chainId) || resolved.chain !== 'sepolia' ||
        resolved.fields.asset !== undefined || resolved.fields.operation === 'transfer'))) {
    return sendError(res, 400, 'BAD_REQUEST', 'include_issuer=true requires an explicit Sepolia screen without an asset');
  }
  const flags = raw.getAll('read_only');
  if ((req.query.action === 'risk-observation' && !readOnly) ||
      [...Object.keys(req.query), ...raw.keys()].some(key => key.startsWith('read_only[')) ||
      (flags.length > 0 && (!readOnly || flags.length !== 1 || flags[0] !== 'true')) ||
      (readOnly && (req.query.read_only !== 'true' || Object.hasOwn(req.query, 'force_refresh') || raw.has('force_refresh')))) {
    return sendError(res, 400, 'BAD_REQUEST', 'Expected a single read_only=true without force_refresh');
  }
  // The dedicated route also fails closed if a backend is rolled back.
  const path = readOnly ? 'risk-observation' : 'risk';
  if (readOnly || includeIssuer || resolved.chain === 'ethereum') res.setHeader('Cache-Control', 'no-store');
  try {
    const response = await proxyToBackend(
      `/api/v1/address/${address}/${path}?${resolved.query}${readOnly ? '&read_only=true' : ''}`,
      { timeoutMs: 35000, retries: 1, retryDelayMs: 1000, retryTimeoutMs: 15000 }
    );
    const data = await response.json().catch(() => null);
    // [P2-5 FIX] 上游错误统一归一化为 {code, message, details?}
    if (!response.ok) return sendUpstreamError(res, response, data, 'RISK_CHECK_FAILED', 'Risk check failed');
    // A pre-upgrade backend silently ignores unfamiliar query parameters.
    if (readOnly && response.headers.get(READ_ONLY_HEADER) !== 'true') {
      return sendError(res, 502, 'READ_ONLY_UNCONFIRMED', 'Backend did not confirm read-only screening');
    }
    const scoped = withRecordScope(data);
    if (!scoped || !matchesScope(scoped, address, resolved)) {
      return sendError(res, 502, 'SCREENING_MISMATCH', 'Unverified risk response scope');
    }
    const [checked] = await screenIssuers([scoped], resolved, { lang, includeIssuer });
    const localized = localizeEvidence(checked, lang);
    if (readOnly) res.setHeader(READ_ONLY_HEADER, 'true');
    return res.status(response.status).json(localized);
  } catch (error) {
    console.error('[public/risk-check] Proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withMiddleware(handler, SCOPE.PUBLIC);
