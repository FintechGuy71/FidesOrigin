const { screeningContext, matchesScope } = require('../../../lib/screening');
const { withRecordScope } = require('../../../lib/record-scope');
const { screenIssuers } = require('../../../lib/issuer-screening');
const { proxyToBackend } = require('../../_lib/proxy');
const {
  withMiddleware,
  isValidEthereumAddress,
  sendError,
  sendUpstreamError,
} = require('../../_lib/utils');

// GET /v1/risk/check
// Proxies to Python backend: /api/v1/address/{address}/risk
async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  const { address } = req.query || {};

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

  try {
    const response = await proxyToBackend(
      `/api/v1/address/${address}/risk?${resolved.query}`
    );
    const data = await response.json().catch(() => null);
    // [P2-5 FIX] 上游错误统一归一化为 {code, message, details?}
    if (!response.ok) return sendUpstreamError(res, response, data, 'RISK_CHECK_FAILED', 'Risk check failed');
    const scoped = withRecordScope(data);
    if (!scoped || !matchesScope(scoped, address, resolved)) {
      return sendError(res, 502, 'SCREENING_MISMATCH', 'Unverified risk response scope');
    }
    if (resolved.chain === 'ethereum') res.setHeader('Cache-Control', 'no-store');
    const [checked] = await screenIssuers([scoped], resolved);
    return res.status(response.status).json(checked);
  } catch (error) {
    console.error('[check] Proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withMiddleware(handler);
