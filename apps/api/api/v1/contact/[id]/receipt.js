const { withAdminAuth, sendError, sendUpstreamError } = require('../../../_lib/utils');
const { proxyToBackend } = require('../../../_lib/proxy');

// Admin-only storage receipt. This never claims email/webhook delivery.
async function handler(req, res) {
  if (req.method !== 'GET') return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  const id = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return sendError(res, 400, 'BAD_REQUEST', 'Invalid receipt id');
  }
  try {
    const response = await proxyToBackend(`/api/v1/contact/${encodeURIComponent(id)}/receipt`, {
      method: 'GET', forwardAuth: true,
      headers: { Authorization: req.headers.authorization },
    });
    const data = await response.json().catch(() => null);
    // [P2-5 FIX] 上游错误统一归一化为 {code, message, details?}
    if (!response.ok) return sendUpstreamError(res, response, data, 'RECEIPT_LOOKUP_FAILED', 'Receipt lookup failed');
    return res.status(response.status).json(data);
  } catch (error) {
    console.error('[contact/receipt] proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withAdminAuth(handler);
