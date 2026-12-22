const { screeningContext, matchesScope } = require('../../../lib/screening');
const { withBatchRecordScope } = require('../../../lib/record-scope');
const { proxyToBackend } = require('../../_lib/proxy');
const {
  withMiddleware,
  isValidEthereumAddress,
  sendError,
  sendUpstreamError,
} = require('../../_lib/utils');

// POST /v1/risk/batch-check
// Body: { addresses: string[], chainId?: number | string, amount?: string }
/* [AUDIT FIX 2026-09-17 B2-015] amount 当前不参与评估（保留字段，向后兼容），
   文档四语言已同步标注"预留/暂未使用"，不再声称其用于上下文感知评估。 */
async function handler(req, res) {
  if (req.method !== 'POST') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  const body = req.body || {};
  const { addresses, amount } = body;

  if (!Array.isArray(addresses) || addresses.length === 0) {
    return sendError(res, 400, 'BAD_REQUEST', 'Missing or invalid field: addresses (must be a non-empty array)');
  }
  if (addresses.length > 100) {
    return sendError(res, 400, 'BAD_REQUEST', 'Maximum 100 addresses allowed per batch request');
  }

  const context = screeningContext(body);
  if (context.error) return sendError(res, 400, context.error, context.message);

  const errors = [];
  const failed = [];
  const validAddresses = [];
  const positions = [];
  for (const [index, rawAddr] of addresses.entries()) {
    // Keep malformed strings intact. Other JSON values are identified only by index.
    const address = typeof rawAddr === 'string' ? rawAddr : '';
    if (!isValidEthereumAddress(address)) {
      errors.push({
        index, address, error: 'Invalid Ethereum address format',
        error_code: 'invalid_address', evaluation_status: 'invalid', record_scope: 'unavailable',
      });
      failed.push(address);
    } else {
      positions.push(index);
      validAddresses.push(address);
    }
  }
  if (validAddresses.length === 0) {
    return res.status(200).json({ results: [], errors, failed });
  }

  try {
    const response = await proxyToBackend('/api/v1/address/batch-check', {
      method: 'POST',
      body: JSON.stringify({
        addresses: validAddresses,
        chainId: context.chainId,
        ...context.fields,
        ...(amount !== undefined ? { amount } : {}),
      }),
      sign: true,
    });
    const data = await response.json().catch(() => null);
    // [P2-5 FIX] 上游错误统一归一化为 {code, message, details?}
    if (!response.ok) return sendUpstreamError(res, response, data, 'BATCH_CHECK_FAILED', 'Batch risk check failed');
    if (!Array.isArray(data?.results) || data.results.length !== positions.length) {
      return sendError(res, 502, 'INCOMPLETE_BATCH', 'Incomplete upstream batch');
    }
    const indexed = data.results.some(row => row?.index !== undefined);
    const results = [];
    for (const [position, row] of data.results.entries()) {
      const i = indexed ? row?.index : position;
      const scoped = withBatchRecordScope(row);
      if (!Number.isSafeInteger(i) || i < 0 || i >= positions.length || results[i] ||
          !scoped || !matchesScope(scoped, validAddresses[i], context)) {
        return sendError(res, 502, 'SCREENING_MISMATCH', 'Unverified batch response scope');
      }
      results[i] = { ...scoped, index: positions[i] };
    }
    return res.status(response.status).json({
      ...data,
      results,
      ...(errors.length ? { errors } : {}),
      ...(failed.length ? { failed } : {}),
    });
  } catch (error) {
    console.error('[batch-check] Proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withMiddleware(handler);
