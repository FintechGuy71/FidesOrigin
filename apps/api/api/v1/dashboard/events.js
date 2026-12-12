const {
  withAdminAuth,
  sendError,
  sendUpstreamError,
} = require('../../_lib/utils');
const { proxyToBackend } = require('../../_lib/proxy');

// [Auth Fix] GET /v1/dashboard/events
// 与 stats.js 同一套 withAdminAuth 鉴权（JWT role=admin）+
// Bearer 透传后端二次校验。GET 为读操作，无需 HMAC 签名。
async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  try {
    /* [P3-1 FIX] 删除查询参数转发：后端 /api/v1/dashboard/events 硬编码 limit(20)
       且忽略任何查询参数（backend/app/controllers/dashboard.py:120-127），
       之前的转发既无效（记录为「修复」实为空操作），又把任意客户端参数名
       原样透传给后端。选择更简单且正确的方案：不转发任何查询参数。 */
    const response = await proxyToBackend('/api/v1/dashboard/events', {
      method: 'GET',
      forwardAuth: true,
      headers: { Authorization: req.headers.authorization },
    });
    const data = await response.json().catch(() => null);
    // [P2-5 FIX] 上游错误统一归一化为 {code, message, details?}
    if (!response.ok) return sendUpstreamError(res, response, data, 'DASHBOARD_EVENTS_FAILED', 'Dashboard events unavailable');
    return res.status(response.status).json(data);
  } catch (error) {
    console.error('[dashboard/events] proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withAdminAuth(handler);
