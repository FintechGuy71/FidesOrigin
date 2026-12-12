const { proxyToBackend } = require('../../_lib/proxy');
const {
  withMiddleware,
  isValidEthereumAddress,
  resolveChain,
  sendError,
  sendUpstreamError,
} = require('../../_lib/utils');

// GET /v1/risk/check
// Proxies to Python backend: /api/v1/address/{address}/risk
async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  const { address, chain, chainId } = req.query || {};

  if (!address) {
    return sendError(res, 400, 'BAD_REQUEST', 'Missing required query parameter: address');
  }
  if (!isValidEthereumAddress(address)) {
    return sendError(res, 400, 'INVALID_ADDRESS', 'Invalid Ethereum address format');
  }

  /* [P3-2 / P3-3 FIX] 链解析统一走 resolveChain：
     ① 先归一化（空串 chainId 视为未提供）再校验——此前空串在此路由是 400、
        在 public/risk-check 却是默认值，两条路由口径不一致；
     ② 同时接受 SDK 发送的链名 ?chain=ethereum（此前只认 chainId，
        调用方要主网却拿到 Sepolia 数据）；
     ③ chain 与 chainId 指向不同链时返回 400，不再静默选一个。
     默认链与 public/risk-check 对齐为 Sepolia(11155111)。 */
  const resolved = resolveChain({ chain, chainId });
  if (resolved.error) {
    return sendError(res, 400, resolved.error, resolved.message);
  }

  try {
    const response = await proxyToBackend(
      `/api/v1/address/${address}/risk?chain=${resolved.chain}`
    );
    const data = await response.json().catch(() => null);
    // [P2-5 FIX] 上游错误统一归一化为 {code, message, details?}
    if (!response.ok) return sendUpstreamError(res, response, data, 'RISK_CHECK_FAILED', 'Risk check failed');
    return res.status(response.status).json(data);
  } catch (error) {
    console.error('[check] Proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withMiddleware(handler);
