/**
 * Backend Proxy Utility
 *
 * Forwards requests from Vercel serverless functions to the Python backend.
 * All new endpoints should use this proxy pattern.
 */

const crypto = require('crypto');

const BACKEND_API_URL = process.env.BACKEND_API_URL || 'http://localhost:8000';
// [B-C 合龙] 后端要求 X-API-Key 鉴权（DB 校验），由服务端注入，不透传客户端凭证
const BACKEND_API_KEY = process.env.BACKEND_API_KEY || '';
// [HMAC Sign Fix] 写操作代签密钥：仅在服务端持有，绝不出现在任何响应中
const HMAC_SECRET = process.env.HMAC_SECRET || process.env.SECRET_KEY || '';

// 写操作方法集合：后端对 /api/v1/* 的这些方法强制 HMAC 签名
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * [HMAC Sign Fix] 生成后端要求的请求签名：
 *   signature = HMAC-SHA256(secret, "{method}\n{path}\n{timestamp}\n{body}")，hex 输出
 * 网关在代理写操作时代签——密钥只在服务端，前端无需也无从获取。
 */
function _signRequest(method, backendPath, timestamp, body) {
  const bodyStr = typeof body === 'string' ? body : body ? JSON.stringify(body) : '';
  const payload = `${method}\n${backendPath}\n${timestamp}\n${bodyStr}`;
  return crypto.createHmac('sha256', HMAC_SECRET).update(payload, 'utf8').digest('hex');
}

/**
 * Proxy a request to the Python backend
 * @param {string} backendPath - path on backend (e.g. /api/v1/address/0x.../risk)
 * @param {object} options - fetch options
 *   options.sign        - true 且 method 为写操作时，自动注入
 *                         X-Request-Timestamp / X-Request-Signature 代签头
 *   options.forwardAuth - true 时透传 options.headers.Authorization 给后端
 *                         （用于 dashboard：网关验签后由后端二次校验）
 */
async function proxyToBackend(backendPath, options = {}) {
  const url = `${BACKEND_API_URL}${backendPath}`;
  const method = (options.method || 'GET').toUpperCase();
  try {
    // [HMAC Sign Fix] 写操作代签：签名串中的 body 必须与实际发送的字节一致
    const bodyStr = typeof options.body === 'string'
      ? options.body
      : options.body ? JSON.stringify(options.body) : '';

    const callerHeaders = { ...(options.headers || {}) };
    // [F-7 FIX] 调用方不得覆盖服务端凭证与签名头
    // [AUDIT FIX 2026-09-18 R3] 原按两种大小写形式删除，'X-Api-Key' 等变体可穿透；
    // 改为大小写不敏感遍历删除，并补剥离 HMAC 签名头（防调用方伪造签名字段）。
    for (const k of Object.keys(callerHeaders)) {
      const lk = k.toLowerCase();
      if (lk === 'x-api-key' || lk === 'x-request-timestamp' || lk === 'x-request-signature') {
        delete callerHeaders[k];
      }
    }
    if (!options.forwardAuth) {
      // 未显式要求透传时，剥离客户端 Authorization，防止凭证被意外转发
      for (const k of Object.keys(callerHeaders)) {
        if (k.toLowerCase() === 'authorization') delete callerHeaders[k];
      }
    }

    const headers = {
      'Content-Type': 'application/json',
      ...callerHeaders,
      ...(BACKEND_API_KEY ? { 'X-API-Key': BACKEND_API_KEY } : {}),
    };

    if (options.sign) {
      if (!HMAC_SECRET) {
        // fail-closed：未配置密钥时不发送未签名写请求
        console.error('[proxyToBackend] HMAC_SECRET/SECRET_KEY not set — refusing to send unsigned write request.');
        return new Response(JSON.stringify({ error: 'Gateway signing misconfigured' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const timestamp = Math.floor(Date.now() / 1000).toString();
      headers['X-Request-Timestamp'] = timestamp;
      headers['X-Request-Signature'] = _signRequest(method, backendPath, timestamp, bodyStr);
    }

    const { sign, forwardAuth, timeoutMs = 10000, retries: _retries, retryDelayMs: _retryDelayMs, retryTimeoutMs: _retryTimeoutMs, ...fetchOptions } = options;
    const response = await fetch(url, {
      ...fetchOptions,
      method,
      body: WRITE_METHODS.has(method) ? bodyStr : undefined,
      headers,
      signal: options.signal || AbortSignal.timeout(timeoutMs),
    });
    return response;
  } catch (err) {
    // 仅显式启用的幂等只读请求可重试；写操作默认且始终不重试。
    const retries = Number.isInteger(options.retries) ? options.retries : 0;
    if (retries > 0 && (method === 'GET' || method === 'HEAD')) {
      const delay = Number.isFinite(options.retryDelayMs) ? Math.max(0, options.retryDelayMs) : 500;
      console.error(`[proxyToBackend] Network error; retrying ${method} once more in ${delay}ms:`, err.message);
      await new Promise(resolve => setTimeout(resolve, delay));
      return proxyToBackend(backendPath, {
        ...options,
        timeoutMs: options.retryTimeoutMs ?? options.timeoutMs,
        retries: retries - 1,
      });
    }
    // [ERR-FIX] Wrap network errors so callers get a predictable response shape.
    // [AUDIT FIX 2026-09-17 B2-013] 不再把 err.message 透传给客户端
    // （内网地址/堆栈片段可随 message 外泄）；细节仅落服务端日志。
    console.error('[proxyToBackend] Network error:', err.message);
    return new Response(JSON.stringify({ error: 'Backend unavailable' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * DEPRECATED — 死代码：全仓没有任何路由导入本函数（2026-12-10 全仓 grep 确认，
 * 唯一出现处是本文件的定义、内部日志与 module.exports 导出）。
 * ----------------------------------------------------------------------------
 * [Audit 2026-12-07 #15 P2-5 残余] 本函数内的错误出口
 * `res.status(500).json({ error: 'Internal proxy error' })` 是网关唯一一处
 * 不符合统一信封 {code, message, details?} 的错误响应。P2-5 已把全部【线上】
 * 错误出口收敛到 sendError / sendUpstreamError，但本函数未被触及 —— 它不可达，
 * 因此线上不存在第四套信封。
 * 正确做法是删除本函数（连同 module.exports 里的 createProxyHandler 导出）。
 * 本机的删除命令被策略拒绝，因此按要求标注 DEPRECATED。
 * 注意：新增路由时【不要】调用 createProxyHandler —— 它会把非统一信封的错误
 * 响应重新带回线上。应改用 proxyToBackend + sendUpstreamError。现有 12 个模块
 * 都是这个写法：api/v1/ 下 10 个（rules、rules/[id]、contact、contact/[id]/receipt、
 * auth/[action]、dashboard/stats、dashboard/events、risk/check、risk/batch-check、
 * risk/address/[address]）+ lib/public/ 下 2 个（stats、risk-check）。
 * api/v1/public/[action].js 是不碰 proxy 的分发器，不在此列。
 *
 * Create a handler that proxies all methods to a backend path
 * @param {string} backendPathTemplate - backend path template (use :param syntax)
 */
function createProxyHandler(backendPathTemplate) {
  return async function handler(req, res) {
    try {
      let backendPath = backendPathTemplate;
      // Replace path params
      const params = req.query || {};
      for (const [key, value] of Object.entries(params)) {
        backendPath = backendPath.replace(`:${key}`, encodeURIComponent(value));
      }

      const response = await proxyToBackend(backendPath, {
        method: req.method,
        body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body) : undefined,
      });

      const data = await response.json().catch(() => null);
      res.status(response.status);
      // [L-18 FIX] 响应头白名单：原实现把后端全部响应头无差别复制给客户端
      // （含 Set-Cookie / 内部服务标识等），存在内部信息泄露面。
      const ALLOWED_RESPONSE_HEADERS = new Set([
        'content-type',
        'x-request-id',
        'retry-after',
        'cache-control',
      ]);
      for (const [key, value] of response.headers.entries()) {
        if (ALLOWED_RESPONSE_HEADERS.has(key.toLowerCase())) {
          res.setHeader(key, value);
        }
      }
      res.json(data);
    } catch (err) {
      // [ERR-FIX] Catch unexpected errors in proxy handler
      console.error('[createProxyHandler] Unexpected error:', err.message);
      res.status(500).json({ error: 'Internal proxy error' });
    }
  };
}

module.exports = {
  BACKEND_API_URL,
  proxyToBackend,
  createProxyHandler,
};
