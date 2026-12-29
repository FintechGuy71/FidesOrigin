const { proxyToBackend } = require('../_lib/proxy');
const { withMiddleware, sendError, sendUpstreamError, checkApiKey, SCOPE } = require('../_lib/utils');

// [H-4/H-5 FIX R2-FULL] 重构说明：
//   1. 鉴权：写操作要求 RULES_ADMIN_API_KEY（作用域强制），读操作接受只读或管理 Key
//   2. 存储：规则接入 Vercel KV（内存降级）——原实现为实例内存，serverless 下
//      新建规则随机丢失、风控实例不可见
//   3. CSRF：Origin 头校验仅对浏览器跨站请求有意义（utils.checkOrigin 已修正：
//      无 Origin 的服务端客户端放行并交给 API Key 鉴权；伪造 Origin 头对
//      非浏览器客户端无防护意义，防线在作用域化 API Key）

// GET /v1/rules  → listRules（READ 作用域）
// POST /v1/rules → createRule（WRITE 作用域）
const EXECUTABLE_STRATEGIES = new Set([
  'reported_address',
  'high_frequency_transactions',
  'new_address',
  'large_amount_transfer',
  'sanctioned_list',
  'scam_list',
]);

function validateExecutableRule(body, requireName = true) {
  if (
    requireName &&
    (typeof body.name !== 'string' || body.name.length < 3 || body.name.length > 100)
  ) {
    return 'name must be a string between 3 and 100 characters';
  }
  if (body.conditions !== undefined || body.actions !== undefined) {
    return 'Legacy conditions/actions are not executable; use condition with a registered strategy';
  }
  if (
    body.condition !== undefined &&
    (typeof body.condition !== 'object' || body.condition === null || Array.isArray(body.condition))
  ) {
    return 'condition must be an object';
  }
  if (body.is_active === false) return null;
  if (body.is_active !== undefined && body.is_active !== true) return 'is_active must be a boolean';
  const name = body.name;
  const alwaysApply = body.condition && body.condition.always_apply === true;
  if (name && !EXECUTABLE_STRATEGIES.has(name) && !alwaysApply) {
    return `Rule is not executable; use a registered strategy (${[...EXECUTABLE_STRATEGIES].join(', ')}) or condition.always_apply=true`;
  }
  return null;
}

function unsignedInteger(value) {
  return typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
}

async function handler(req, res) {
  if (req.method === 'POST' && !checkApiKey(req, res, SCOPE.WRITE)) return;

  if (req.method === 'GET') {
    const { status, active_only, page_size, page: requestedPage, limit, offset, category, rule_type } = req.query || {};
    if ((status !== undefined && !['active', 'inactive'].includes(status)) ||
        (active_only !== undefined && !['true', 'false'].includes(active_only)) ||
        (status !== undefined && active_only !== undefined)) {
      return sendError(res, 400, 'BAD_REQUEST', 'Use status=active|inactive or active_only=true|false');
    }
    if ((limit !== undefined && page_size !== undefined) ||
        (offset !== undefined && requestedPage !== undefined) ||
        [limit, page_size, offset, requestedPage].some(v => v !== undefined && !unsignedInteger(v))) {
      return sendError(res, 400, 'BAD_REQUEST', 'Use one integer per pagination parameter');
    }
    // The original limit/offset gateway defaults to 50. Canonical requests follow FastAPI.
    const legacy = offset !== undefined || (requestedPage === undefined && active_only === undefined);
    const count = Number(page_size ?? limit ?? (legacy ? 50 : 20));
    const start = Number(offset ?? 0);
    if (count < 1 || count > 100 || start % count !== 0) {
      return sendError(res, 400, 'BAD_REQUEST', 'Page size must be 1-100 and offset must be a multiple of it');
    }
    const page = requestedPage === undefined ? start / count + 1 : Number(requestedPage);
    if (page < 1 || page > 10000) {
      return sendError(res, 400, 'BAD_REQUEST', 'Page must be between 1 and 10000');
    }
    const params = new URLSearchParams({
      ...(status ? { status } : { active_only: active_only ?? 'true' }),
      page: String(page),
      page_size: String(count),
      ...(category ? { category } : {}),
      ...(rule_type ? { rule_type } : {}),
    });
    const path = `/api/v1/rules/?${params}`;
    const response = await proxyToBackend(path, { sign: true });
    const data = await response.json().catch(() => null);
    // [P2-5 FIX] 上游错误统一归一化为 {code, message, details?}
    if (!response.ok) return sendUpstreamError(res, response, data, 'RULES_REQUEST_FAILED', 'Rules request failed');
    // Legacy backends ignore status and may return an empty active page with the wrong total.
    const expected = status ?? (active_only === 'false' ? 'all' : 'active');
    const applied = data?.applied_status;
    if ((applied !== undefined || expected === 'inactive') && applied !== expected) {
      return sendError(res, 502, 'RULE_FILTER_MISMATCH', 'Backend did not confirm the requested rule status');
    }
    if (status && (!Array.isArray(data?.items) ||
        data.items.some(item => item?.is_active !== (status === 'active')))) {
      return sendError(res, 502, 'RULE_FILTER_MISMATCH', 'Backend did not honor the requested rule status');
    }
    return res.status(200).json({
      ...(applied === undefined ? {} : { applied_status: applied }),
      rules: data && Array.isArray(data.items) ? data.items : [],
      total: data ? data.total : 0,
      page: data ? data.page : page,
      limit: data ? data.page_size : count,
    });
  }

  if (req.method === 'POST') {
    const body = { ...(req.body || {}) };
    const aliases = {
      custom: 'PATTERN',
      sanctions: 'PATTERN',
      threat_intelligence: 'PATTERN',
      transaction_monitoring: 'THRESHOLD',
    };
    if (typeof body.rule_type === 'string') {
      body.rule_type = aliases[body.rule_type.toLowerCase()] || body.rule_type.toUpperCase();
    }
    const validationError = validateExecutableRule(body);
    if (validationError) return sendError(res, 400, 'NON_EXECUTABLE_RULE', validationError);
    // Old backends ignored is_active on create. Never send a draft to that endpoint.
    const path = body.is_active === false ? '/api/v1/rules/drafts' : '/api/v1/rules/';
    const response = await proxyToBackend(path, {
      method: 'POST',
      body: JSON.stringify(body),
      sign: true,
    });
    const data = await response.json().catch(() => null);
    // [P2-5 FIX] 上游错误统一归一化为 {code, message, details?}
    if (!response.ok) return sendUpstreamError(res, response, data, 'RULE_CREATE_FAILED', 'Rule creation failed');
    return res.status(response.status).json(data);
  }
  return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
}

module.exports = withMiddleware(handler, SCOPE.READ); // POST 在 handler 内再校验 WRITE
