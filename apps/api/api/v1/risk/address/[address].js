const { proxyToBackend } = require('../../../_lib/proxy');
const {
  withMiddleware,
  isValidEthereumAddress,
  resolveChain,
  sendError,
  sendUpstreamError,
} = require('../../../_lib/utils');

// GET /v1/risk/address/:address
async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  const { address, chain, chainId } = req.query || {};

  if (!address) {
    return sendError(res, 400, 'BAD_REQUEST', 'Missing address path parameter');
  }
  if (!isValidEthereumAddress(address)) {
    return sendError(res, 400, 'INVALID_ADDRESS', 'Invalid Ethereum address format');
  }

  /* [P3-2 FIX] 此前只读 chainId，忽略 SDK 发送的链名 ?chain=ethereum
     （packages/sdk/src/client.ts:505-512）→ 调用方要主网却静默拿到
     Sepolia 数据。现在链名与 chainId 都接受，二者冲突时返回 400。
     amount 不转发：后端 /api/v1/address/{address}/risk 只接受 chain 与
     force_refresh（backend/app/controllers/addresses.py），没有 amount 参数。 */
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
    if (!response.ok) return sendUpstreamError(res, response, data, 'RISK_LOOKUP_FAILED', 'Address risk lookup failed');
    return res.status(response.status).json(data);
  } catch (error) {
    console.error('[risk/address] Proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withMiddleware(handler);
