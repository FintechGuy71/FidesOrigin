// ─────────────────────────────────────────────────────────────────────────────
// FidesOrigin API – Shared Utilities
// Extracted from risk-sync.js, extended for v1 REST API routes
//
// [H-4/H-5 FIX R2-FULL] 鉴权与存储重构：
//   1. 显式 AUTH_REQUIRED 配置替代 NODE_ENV 嗅探（原实现非 production 即全放行）
//   2. API Key 按作用域分级：RISK_SYNC_API_KEY（只读）/ RULES_ADMIN_API_KEY（读写），
//      服务端强制执行——原实现读写共用同一把静态 Key，前端"只读 key"约定无技术强制
//   3. 规则存储接入 Vercel KV（无 KV 时降级内存并显式警告）——原实现为纯内存，
//      serverless 多实例下规则随机丢失/互不可见
//   4. CORS：无 Origin 头的服务端客户端（curl/SDK）放行，凭 API Key 鉴权——
//      原实现生产环境对一切非浏览器请求 403，与服务端 SDK 集成直接矛盾
//   5. 限流统一走 middleware/rateLimit.js（Redis 后端）——原 v1 端点使用
//      实例本地内存限流，多实例下形同虚设
//   6. IP 提取默认仅信任 TCP 对端地址；TRUST_PROXY=true 时才信任代理头
//      （原实现客户端可伪造 x-real-ip / x-forwarded-for 无限绕过限流）
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');

// ==================== Environment & Config ====================
const RISK_SYNC_API_KEY = process.env.RISK_SYNC_API_KEY; // 只读作用域
const RULES_ADMIN_API_KEY = process.env.RULES_ADMIN_API_KEY; // 读写作用域（规则管理）

// [H-5 FIX] 显式鉴权开关：默认开启。设 AUTH_REQUIRED=false 可在本地开发关闭
// （会打印显著警告）。不再依赖 NODE_ENV 隐式判定。
const AUTH_REQUIRED = process.env.AUTH_REQUIRED !== 'false';

// 代理头信任开关由 _middleware/rateLimit.js 统一管理，避免重复配置。

const CACHE_TTL = 3600; // seconds
/* [AUDIT FIX 2026-09-17 R1-027] 原 KNOWN_CHAIN_IDS 白名单定义后全仓零消费，
   「已知链白名单」名存实亡。isValidChainId 保持范围校验（接受任意合法 EVM
   chain id，避免误伤新链），删除死常量，消除两套口径并存的误导。 */
const CHAIN_ID_TO_NAME = {
  1: 'ethereum',
  11155111: 'sepolia',
  10: 'optimism',
  56: 'bsc',
  137: 'polygon',
  42161: 'arbitrum',
  8453: 'base',
  324: 'zksync',
  59144: 'linea',
};
const CHAIN_NAME_TO_ID = Object.fromEntries(
  Object.entries(CHAIN_ID_TO_NAME).map(([id, name]) => [name, Number(id)])
);
const ALLOWED_ORIGINS = [
  'https://fidesorigin.com',
  'https://www.fidesorigin.com',
  'https://admin.fidesorigin.com',
  // Production backup website; preview and lookalike origins remain rejected.
  'https://repo-opal-mu.vercel.app',
];
/* [P3-4 FIX] 本地开发来源此前无条件出现在生产 CORS 白名单里——生产部署因此
   接受任意攻击者页面上发起的 http://localhost:3000/5173 请求。改为仅在非生产
   环境（或显式 ALLOW_LOCAL_ORIGINS=true）时放行。 */
const LOCAL_DEV_ORIGINS = ['http://localhost:3000', 'http://localhost:5173'];
const ALLOW_LOCAL_ORIGINS =
  process.env.ALLOW_LOCAL_ORIGINS === 'true' || process.env.NODE_ENV === 'development';
if (ALLOW_LOCAL_ORIGINS) {
  ALLOWED_ORIGINS.push(...LOCAL_DEV_ORIGINS);
}

if (!AUTH_REQUIRED) {
  console.warn(
    '⚠️ [SECURITY] AUTH_REQUIRED=false — 所有端点（含规则写操作）当前无鉴权。' +
      '仅限本地开发；切勿在生产部署中设置该值。'
  );
}
if (AUTH_REQUIRED && !RISK_SYNC_API_KEY) {
  console.warn('⚠️ RISK_SYNC_API_KEY not set — read-scope authentication will fail.');
}
if (AUTH_REQUIRED && !RULES_ADMIN_API_KEY) {
  console.warn(
    '⚠️ RULES_ADMIN_API_KEY not set — rules write operations will be rejected ' +
      'in authenticated mode (fail-closed).'
  );
}

// ==================== CORS ====================
/**
 * [M-11 FIX] Origin 校验语义修正：
 *   - 无 Origin/Referer 头（服务端 SDK、curl、移动端）→ 放行，鉴权交给 API Key
 *   - 有 Origin 头（浏览器）→ 白名单校验，跨站浏览器请求拒绝
 * 原实现把"无 Origin"当作不允许来源，生产环境 403 在鉴权之前执行，
 * 导致服务端 SDK 集成完全不可用。
 */
function checkOrigin(req, res) {
  const origin = req.headers.origin || req.headers.referer || '';
  if (!origin) return true; // 非浏览器客户端：由 API Key 鉴权

  const allowed = ALLOWED_ORIGINS.some(
    (allowedOrigin) => origin === allowedOrigin || origin.startsWith(allowedOrigin + '/')
  );
  if (!allowed) {
    res.status(403).json({ code: 'FORBIDDEN', message: 'Origin not allowed' });
    return false;
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
  return true;
}

// ==================== API Key Auth (scoped) ====================
// [F-19 FIX R2 + H-4 FIX] 常数时间比较 + 作用域分级
function _timingSafeEqualStr(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

const SCOPE = {
  READ: 'read',
  WRITE: 'write',
  // 公开只读通道：免 key，仅用于显式声明为 public 的端点；
  // 保护由 CORS 白名单 + 全局限流 + 端点内自带的更严限流 + GET-only 组成
  PUBLIC: 'public',
  /* [P2-6 FIX] 独立只读 key 通道：只接受 RISK_SYNC_API_KEY（管理 key 不通行）。
     供需要与通用只读 scope 区分的端点（如 risk-sync）显式声明，
     key 由 env 显式配置，不依赖 NODE_ENV 嗅探。 */
  READ_SYNC: 'read-sync',
};

function _extractToken(req) {
  const auth = req.headers.authorization || '';
  const bearerMatch = auth.match(/^Bearer\s+(.+)$/i);
  return bearerMatch ? bearerMatch[1] : req.headers['x-api-key'];
}

/**
 * [H-4 FIX] 作用域化鉴权：
 *   READ  → RISK_SYNC_API_KEY 或 RULES_ADMIN_API_KEY（管理 Key 天然可读）
 *   WRITE → 仅 RULES_ADMIN_API_KEY
 * 原实现读写共用 RISK_SYNC_API_KEY：只读 key 一旦从前端/SDK 泄露即可篡改全部合规规则。
 */
function checkApiKey(req, res, requiredScope = SCOPE.READ) {
  if (!AUTH_REQUIRED) return true;
  // 公开只读通道：免 key。仅允许显式声明 SCOPE.PUBLIC 的端点使用；
  // 端点自身必须强制 GET-only 并施加更严的限流
  if (requiredScope === SCOPE.PUBLIC) return true;

  const token = _extractToken(req);
  if (!token) {
    res.status(401).json({ code: 'UNAUTHORIZED', message: 'Missing API key' });
    return false;
  }

  /* [P2-6 FIX] 独立只读 key 通道：仅 RISK_SYNC_API_KEY 可通过；
     服务端未配置该 key 时 fail-closed（503），不是放行。 */
  if (requiredScope === SCOPE.READ_SYNC) {
    if (!RISK_SYNC_API_KEY) {
      res
        .status(503)
        .json({ code: 'SERVICE_MISCONFIGURED', message: 'RISK_SYNC_API_KEY not set' });
      return false;
    }
    if (!token || !_timingSafeEqualStr(token, RISK_SYNC_API_KEY)) {
      res.status(401).json({ code: 'UNAUTHORIZED', message: 'Invalid or missing API key' });
      return false;
    }
    return true;
  }

  if (requiredScope === SCOPE.WRITE) {
    if (!RULES_ADMIN_API_KEY || !_timingSafeEqualStr(token, RULES_ADMIN_API_KEY)) {
      res
        .status(401)
        .json({ code: 'UNAUTHORIZED', message: 'Admin API key required for write operations' });
      return false;
    }
    return true;
  }

  const isReadKey = RISK_SYNC_API_KEY && _timingSafeEqualStr(token, RISK_SYNC_API_KEY);
  const isAdminKey = RULES_ADMIN_API_KEY && _timingSafeEqualStr(token, RULES_ADMIN_API_KEY);
  if (!isReadKey && !isAdminKey) {
    res.status(401).json({ code: 'UNAUTHORIZED', message: 'Invalid or missing API key' });
    return false;
  }
  return true;
}

// ==================== Input Validation ====================
function isValidEthereumAddress(address) {
  return /^0x[a-fA-F0-9]{40}$/.test(address);
}

function normalizeAddress(address) {
  return address.toLowerCase();
}

function isValidChainId(chainId) {
  if (chainId === undefined || chainId === null) return false;
  // [AUDIT FIX 2026-09-18 R3] 原实现 Number('0x1')/Number(' 1 ') 均通过 →
  // 原样转发后端导致解析不一致。仅接受纯十进制数字（number 或全数字字符串）。
  if (typeof chainId === 'string' && !/^\d+$/.test(chainId)) return false;
  if (typeof chainId !== 'string' && typeof chainId !== 'number') return false;
  const id = Number(chainId);
  if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) return false;
  return true;
}

function getChainName(chainId) {
  // [AUDIT FIX 2026-09-18 R3] 未知链原回落 'ethereum'，会把其它链数据误标为主网
  return CHAIN_ID_TO_NAME[Number(chainId)] || 'unknown';
}

/**
 * [P3-2 / P3-3 FIX] 统一链解析：先归一化（空串 = 未提供），再校验。
 *   - chain   链名（SDK packages/sdk/src/client.ts 发送 ?chain=ethereum）
 *   - chainId 数字链 ID
 * 两者同时出现且指向不同链 → 400（不再静默选一个）。
 * 返回 { chainId, chain } 或 { error, message }（调用方据此回 400）。
 */
function resolveChain(query = {}, { defaultChainId = '11155111' } = {}) {
  const rawChain = query.chain;
  const rawChainId = query.chainId;

  const chainName = typeof rawChain === 'string' ? rawChain.trim().toLowerCase() : '';
  const chainIdRaw =
    rawChainId === undefined || rawChainId === null ? '' : String(rawChainId).trim();

  let chainIdByName = null;
  if (chainName !== '') {
    chainIdByName = CHAIN_NAME_TO_ID[chainName];
    if (chainIdByName === undefined) {
      return { error: 'UNSUPPORTED_CHAIN', message: `Unsupported chain: ${rawChain}` };
    }
  }

  let chainIdById = null;
  if (chainIdRaw !== '') {
    if (!isValidChainId(chainIdRaw)) {
      return { error: 'INVALID_CHAIN_ID', message: 'Invalid chain ID' };
    }
    chainIdById = Number(chainIdRaw);
  }

  if (chainIdByName !== null && chainIdById !== null && chainIdByName !== chainIdById) {
    return { error: 'CHAIN_MISMATCH', message: 'chain and chainId refer to different chains' };
  }

  const effectiveChainId =
    chainIdById !== null
      ? chainIdById
      : chainIdByName !== null
        ? chainIdByName
        : Number(defaultChainId);

  const chain = getChainName(effectiveChainId);
  if (chain === 'unknown') {
    return { error: 'UNSUPPORTED_CHAIN', message: 'Unsupported chain ID' };
  }
  return { chainId: effectiveChainId, chain };
}

// ==================== Error Helpers ====================
/**
 * [P2-5 FIX] 唯一错误信封：{ code, message, details? }。
 * sendError 是网关自身的唯一错误出口；后端透传的错误（FastAPI 的
 * {detail: ...}、限流器的 {error, retryAfter, ...}）统一经
 * normalizeErrorBody 归一化后再返回，客户端只需解析一种形状。
 */
function sendError(res, status, code, message, details) {
  const body = { code, message };
  if (details) body.details = details;
  return res.status(status).json(body);
}

/** 把上游错误体归一化为 { code, message, details? } */
function normalizeErrorBody(data, fallbackCode, fallbackMessage) {
  const code = fallbackCode || 'UPSTREAM_ERROR';
  const message = fallbackMessage || 'Upstream request failed';
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    // 已经是统一信封 → 原样保留（保留 details）
    if (typeof data.code === 'string' && typeof data.message === 'string') {
      const body = { code: data.code, message: data.message };
      if (data.details) body.details = data.details;
      return body;
    }
    // FastAPI HTTPException：{"detail": "..."}
    if (typeof data.detail === 'string') {
      return { code, message: data.detail };
    }
    // FastAPI 422：{"detail": [{...}, ...]}
    if (Array.isArray(data.detail)) {
      return { code, message, details: { detail: data.detail } };
    }
    // FastAPI 结构化 detail：{"detail": {"code": ..., "message": ...}}
    if (data.detail && typeof data.detail === 'object') {
      const detail = data.detail;
      const body = {
        code: typeof detail.code === 'string' ? detail.code : code,
        message: typeof detail.message === 'string' ? detail.message : message,
      };
      const rest = { ...detail };
      delete rest.code;
      delete rest.message;
      if (Object.keys(rest).length > 0) body.details = rest;
      return body;
    }
    // 旧的 {error: "..."} 或 {error: {code, message}}
    if (typeof data.error === 'string') {
      return { code, message: data.error };
    }
    if (data.error && typeof data.error === 'object') {
      const err = data.error;
      return {
        code: typeof err.code === 'string' ? err.code : code,
        message: typeof err.message === 'string' ? err.message : message,
      };
    }
  }
  return { code, message };
}

/** 透传上游错误：状态码保持不变，响应体归一化为统一信封 */
function sendUpstreamError(res, response, data, fallbackCode, fallbackMessage) {
  return res
    .status(response.status)
    .json(normalizeErrorBody(data, fallbackCode, fallbackMessage));
}

// ==================== CSRF (double submit) ====================
/**
 * [P2-1 FIX] 双提交 CSRF 令牌：
 *   - 令牌存放在可读（httpOnly=false）的 csrf_token cookie 中；
 *   - 状态变更请求必须带 X-CSRF-Token 头，且与 cookie 值一致（常数时间比较）。
 * 适用面：cookie 鉴权通道（withAdminAuth）。目前该通道下全是 GET-only 路由，
 * 因此检查对现状为空操作——它的作用是让将来新增的 cookie 鉴权写路由
 * 默认 fail-closed，而不是默默放行。
 */
const CSRF_COOKIE = 'csrf_token';
const CSRF_HEADER = 'x-csrf-token';
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** 读取 csrf cookie（可读 cookie：JS 需要把它回显到请求头） */
function _readCsrfCookie(req) {
  const { readCookie } = require('./cookies');
  return readCookie(req, CSRF_COOKIE);
}

/** 追加 Set-Cookie，不覆盖已设置的 cookie（如登录响应里的会话 cookie） */
function _appendSetCookie(res, cookie) {
  const existing = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  if (!existing) {
    res.setHeader('Set-Cookie', cookie);
    return;
  }
  const list = Array.isArray(existing) ? existing.slice() : [String(existing)];
  list.push(cookie);
  res.setHeader('Set-Cookie', list);
}

/** 签发 CSRF cookie（已存在则复用，避免多标签页拿到不同值） */
function issueCsrfToken(req, res) {
  const existing = _readCsrfCookie(req);
  if (existing) return existing;
  const token = crypto.randomBytes(32).toString('base64url');
  // Path=/ ：浏览器地址栏路径是 /api/v1/*，但前端 JS 需要在页面上下文里
  // 读取该 cookie 并回显 —— 收窄到 /api/v1 会让 document.cookie 读不到。
  _appendSetCookie(res, `${CSRF_COOKIE}=${token}; Path=/; Secure; SameSite=Lax`);
  return token;
}

/** 校验双提交令牌：cookie 与请求头必须一致（常数时间比较） */
function verifyCsrfToken(req, _res) {
  const cookieToken = _readCsrfCookie(req);
  const headerToken = req.headers?.[CSRF_HEADER] || req.headers?.['X-CSRF-Token'];
  if (!cookieToken || !headerToken) return false;
  return _timingSafeEqualStr(cookieToken, headerToken);
}

// ==================== Request Body Size ====================
const MAX_BODY_SIZE = 1024 * 1024; // 1 MB

/**
 * [P2-7 FIX] 请求体上限前置判定：
 *   原实现只在 req.body === undefined（即运行时还没解析 body）时才走
 *   parseBody 的流式上限——而 Vercel Node 运行时通常已经解析好 body，
 *   于是 1MB 上限形同虚设。现在无论 body 是否已解析都先按
 *   Content-Length 预检，已解析的再按序列化长度兜底。
 */
function isBodyTooLarge(req) {
  const declared = req.headers?.['content-length'];
  if (declared !== undefined && declared !== null && declared !== '') {
    const size = Number(declared);
    if (Number.isFinite(size) && size > MAX_BODY_SIZE) return true;
  }
  if (req.body !== undefined && req.body !== null) {
    try {
      const serialized = Buffer.byteLength(JSON.stringify(req.body) ?? '', 'utf8');
      if (serialized > MAX_BODY_SIZE) return true;
    } catch {
      // 无法序列化时不据此判定，交由后续解析路径处理
    }
  }
  return false;
}

// ==================== HTTP GET Helper ====================
const https = require('https');
function httpGet(url, headers = {}, retries = 3) {
  return new Promise((resolve, reject) => {
    const attempt = (remaining) => {
      const req = https.get(url, { headers, timeout: 15000 }, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            resolve(data);
          }
        });
      });
      req.on('error', (err) => {
        if (remaining > 0) {
          setTimeout(() => attempt(remaining - 1), 1000);
        } else {
          reject(err);
        }
      });
      req.on('timeout', () => {
        // destroy() also emits error; keep retry scheduling in one handler only.
        req.destroy(new Error('Upstream request timeout'));
      });
    };
    attempt(retries);
  });
}

// ==================== Data Sources ====================
// [AUDIT-FIX] 移除 fetchMetamaskPhishing()：eth-phishing-detect 的 blacklist 是
// 纯域名名单（实测 198,096 条中 0 个 ETH 地址，fuzzylist/whitelist 同样为域名），
// 该函数恒返回空数组，却每次缓存过期都下载 ~5MB 的 config.json——纯开销零收益。
// 历史上的链上地址风险数据实际只来自 getPresetAddresses()。
// 若未来需要地址级钓鱼源，应接入真正含 0x 地址的数据集后再恢复。

function getPresetAddresses() {
  return [
    {
      address: '0xdac17f958d2ee523a2206206994597c13d831ec7'.toLowerCase(),
      tag: 'USDT_Contract',
      source: 'FidesOrigin',
      risk: 'WHITELIST',
      category: 'Token',
      metadata: { reason: 'Official USDT contract' },
    },
  ];
}

// In-memory cache for risk data
let _riskDataCache = null;
let _riskDataFetchedAt = 0;

async function getRiskData(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && _riskDataCache && now - _riskDataFetchedAt < CACHE_TTL * 1000) {
    return _riskDataCache;
  }
  const all = getPresetAddresses();
  const map = new Map();
  const riskPriority = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0, WHITELIST: -1 };
  all.forEach((item) => {
    const addr = item.address.toLowerCase();
    const existing = map.get(addr);
    if (!existing || (riskPriority[item.risk] || 0) > (riskPriority[existing.risk] || 0)) {
      map.set(addr, item);
    }
  });
  _riskDataCache = { map, list: Array.from(map.values()) };
  _riskDataFetchedAt = now;
  return _riskDataCache;
}

// ==================== Risk Assessment Engine ====================
/**
 * [M-13 FIX] 移除伪造评分：
 * 原实现对未知地址返回 `hash(address) % 100` 的伪风险分与编造的交易统计，
 * 调用方若未检查 heuristicEstimate 字段会基于噪声做出 block/allow 决策。
 * 修复：未知地址显式返回 level='unknown'、score=0、confidence=0，
 * 不再输出任何虚构数值；已知地址的真实名单数据保持不变。
 */
function computeRiskScore(address, riskData) {
  const normalized = normalizeAddress(address);
  const known = riskData.map.get(normalized);

  if (!known) {
    return {
      score: 0,
      level: 'unknown',
      confidence: 0,
      knownAddress: false,
      flags: [
        {
          id: 'no-profile',
          name: 'No Risk Profile',
          category: 'Data',
          severity: 'info',
          description:
            'Address is not present in any configured risk data source. No assessment can be made.',
        },
      ],
      addressType: 'unknown',
    };
  }

  if (known.risk === 'CRITICAL') {
    return {
      score: 95,
      level: 'critical',
      confidence: 0.95,
      knownAddress: true,
      flags: [
        {
          id: 'known-critical',
          name: known.tag,
          category: known.category,
          severity: 'critical',
          description: known.metadata?.reason || 'Known critical risk address',
          metadata: known.metadata,
        },
      ],
      addressType: known.category === 'Token' ? 'contract' : 'wallet',
    };
  }
  if (known.risk === 'HIGH') {
    return {
      score: 85,
      level: 'high',
      confidence: 0.9,
      knownAddress: true,
      flags: [
        {
          id: 'known-high',
          name: known.tag,
          category: known.category,
          severity: 'high',
          description: known.metadata?.reason || 'Known high risk address',
          metadata: known.metadata,
        },
      ],
      addressType: 'wallet',
    };
  }
  if (known.risk === 'WHITELIST') {
    return {
      score: 5,
      level: 'low',
      confidence: 0.99,
      knownAddress: true,
      flags: [
        {
          id: 'whitelisted',
          name: known.tag,
          category: known.category,
          severity: 'low',
          description: known.metadata?.reason || 'Verified safe address',
          metadata: known.metadata,
        },
      ],
      addressType: 'contract',
    };
  }

  return {
    score: 0,
    level: 'unknown',
    confidence: 0,
    knownAddress: false,
    flags: [],
    addressType: 'unknown',
  };
}

function buildRiskCheckResult(address, chainId, riskData) {
  const chain = getChainName(chainId);
  const assessment = computeRiskScore(address, riskData);
  const now = new Date().toISOString();
  return {
    address: normalizeAddress(address),
    chain,
    overallScore: assessment.score,
    overallLevel: assessment.level,
    knownAddress: assessment.knownAddress,
    scores: [
      {
        score: assessment.score,
        level: assessment.level,
        confidence: assessment.confidence,
        category: 'overall',
      },
    ],
    flags: assessment.flags,
    addressType: assessment.addressType,
    timestamp: now,
    relatedEntities: assessment.flags.map((f) => ({
      id: f.id,
      name: f.name,
      category: f.category,
      riskLevel: f.severity,
      description: f.description,
    })),
    // [M-13 FIX] 未知地址不再返回编造的交易统计；真实统计数据待接入
    // 链上索引（Blockscout/subgraph）后填充
    transactionStats: assessment.knownAddress ? null : null,
  };
}

function buildAddressRisk(address, chainId, riskData) {
  const chain = getChainName(chainId);
  const assessment = computeRiskScore(address, riskData);
  const now = new Date().toISOString();
  return {
    address: normalizeAddress(address),
    chain,
    type: assessment.addressType,
    risk: {
      score: assessment.score,
      level: assessment.level,
      confidence: assessment.confidence,
      knownAddress: assessment.knownAddress,
      category: 'overall',
    },
    flags: assessment.flags,
    entities: assessment.flags.map((f) => ({
      id: f.id,
      name: f.name,
      category: f.category,
      riskLevel: f.severity,
      description: f.description,
    })),
    // [M-13 FIX] 不再输出编造统计（原实现：hash % 10000 的伪交易数/伪交易量）
    stats: null,
    assessedAt: now,
  };
}

// ==================== Rules Store (KV-backed, memory fallback) ====================
// [H-5 FIX] 规则存储接入 Vercel KV：
// 原实现为模块级内存对象——serverless 多实例下新建规则随机丢失、
// 互不可见，且实例回收后重置为默认规则。持久化优先 Vercel KV
// （@vercel/kv 已在 risk-sync.js 使用），未配置时降级内存并显著警告。
const RULES_KV_KEY = 'fidesorigin:rules:v1';
const RULES_KV_ID_KEY = 'fidesorigin:rules:nextid:v1';

let _kv = null;
try {
  const { kv } = require('@vercel/kv');
  _kv = kv;
} catch {
  // @vercel/kv 未安装 — 内存降级
}

// ============================================================================
// DEPRECATED — 下面这一整块 KV 规则存储（memoryRulesStore / _loadRules /
// _persistRules / _withRulesLock / getRules / addRule / updateRule / deleteRule /
// initDefaultRules / generateRuleId）不在任何请求路径上。
// ----------------------------------------------------------------------------
// [Audit 2026-12-07 #15 P3] 审计项 H-08「rules 写锁 + 所有权令牌」被记为已修复，
// 依据是本文件里的 _withRulesLock 实现（NX+EX、随机所有权令牌、带令牌校验的
// Lua 释放）。但该实现本身是正确的，却保护着一份【没有任何路由使用的存储】：
// api/v1/rules.js 与 api/v1/rules/[id].js 的读写全部代理到后端 PostgreSQL。
// 也就是说 H-08 的锁根本不在线上请求路径上，审计记录里的「已修复」并不成立。
// 这份存储的规则模型也与线上不同：generateRuleId() 生成 rule_<uuid>，
// 而后端与 OpenAPI 用的是整数 id。
// 正确做法是删除本块（连同 RULES_* 常量与导出），或者把 rules 路由改接过来。
// 本机的删除命令被策略拒绝，因此按要求标注 DEPRECATED。
// 注意：新增路由时【不要】调用这里的 getRules/addRule/updateRule/deleteRule ——
// 那会引入第二套与线上不一致的规则存储。
// ============================================================================
const memoryRulesStore = {
  rules: [],
  nextId: 1,
};

if (!_kv) {
  console.warn(
    '⚠️ [RULES] @vercel/kv unavailable — rules store falls back to in-memory. ' +
      'In serverless deployments rules will NOT persist across invocations/instances. ' +
      'Configure Vercel KV (KV_REST_API_URL / KV_REST_API_TOKEN) for production.'
  );
}

/* [AUDIT FIX 2026-09-18 R3-C1] 原 nextId 为实例内存计数器，多 serverless
   实例会分配出相同的 rule_N → KV 中重复 id，后续更新/删除只命中第一条。
   改用随机 ID 消除碰撞。 */
function generateRuleId() {
  return `rule_${crypto.randomUUID()}`;
}

async function _loadRules() {
  if (_kv) {
    // A stale memory snapshot must never silently become authoritative.
    const rules = await _kv.get(RULES_KV_KEY);
    if (Array.isArray(rules)) memoryRulesStore.rules = rules;
    const nextId = await _kv.get(RULES_KV_ID_KEY);
    if (Number.isInteger(nextId) && nextId > memoryRulesStore.nextId) {
      memoryRulesStore.nextId = nextId;
    }
  }
  return memoryRulesStore.rules;
}

async function _persistRules() {
  if (_kv) {
    // Persistence failures must reach the caller instead of returning false success.
    await _kv.set(RULES_KV_KEY, memoryRulesStore.rules);
    await _kv.set(RULES_KV_ID_KEY, memoryRulesStore.nextId);
  }
}

const RULES_WRITE_LOCK_KEY = 'fidesorigin:rules:write-lock:v1';
let memoryWriteChain = Promise.resolve();
async function _withRulesLock(fn) {
  if (!_kv) {
    const operation = memoryWriteChain.then(fn);
    memoryWriteChain = operation.catch(() => {});
    return operation;
  }
  const token = crypto.randomUUID();
  const acquired = await _kv.set(RULES_WRITE_LOCK_KEY, token, { nx: true, ex: 30 });
  if (!acquired) {
    // [Audit 2026-12-07 #15 P3] checkJs 打开后，Error 上不存在 statusCode 属性；
    // 用 JSDoc 交叉类型声明该属性（运行时行为不变）。
    const error = /** @type {Error & { statusCode?: number }} */ (
      new Error('Another rules update is in progress')
    );
    error.statusCode = 409;
    throw error;
  }
  try {
    return await fn();
  } finally {
    await _kv.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      [RULES_WRITE_LOCK_KEY],
      [token]
    );
  }
}

async function getRules() {
  return _loadRules();
}

async function addRule(rule) {
  return _withRulesLock(async () => {
    await _loadRules();
    memoryRulesStore.rules.push(rule);
    await _persistRules();
    return rule;
  });
}

async function updateRule(id, mutator) {
  return _withRulesLock(async () => {
    await _loadRules();
    const idx = memoryRulesStore.rules.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const updated = mutator(memoryRulesStore.rules[idx]);
    memoryRulesStore.rules[idx] = updated;
    await _persistRules();
    return updated;
  });
}

async function deleteRule(id) {
  return _withRulesLock(async () => {
    await _loadRules();
    const idx = memoryRulesStore.rules.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    memoryRulesStore.rules.splice(idx, 1);
    await _persistRules();
    return true;
  });
}

// [H-5 FIX R3] 默认规则初始化改为 KV 感知的异步流程：
// 原实现仅检查实例内存（冷实例必为空），导致每个冷启动都把 3 条默认规则
// 异步写回 KV，覆盖已持久化的自定义规则（与 deleteRule 的 _loadRules 竞态）。
async function initDefaultRules() {
  return _withRulesLock(async () => {
    await _loadRules();
    if (memoryRulesStore.rules.length === 0) {
      const now = new Date().toISOString();
      memoryRulesStore.rules.push(
        {
          id: generateRuleId(),
          name: 'Block Critical Risk Addresses',
          description: 'Automatically block transactions to addresses with critical risk score',
          status: 'active',
          priority: 100,
          conditions: [{ field: 'risk.score', operator: 'greater_than', value: 90 }],
          actions: [{ type: 'block', params: { reason: 'Critical risk score exceeded' } }],
          createdAt: now,
          updatedAt: now,
        },
        {
          id: generateRuleId(),
          name: 'Flag High Risk for Review',
          description: 'Flag transactions to high risk addresses for manual review',
          status: 'active',
          priority: 50,
          conditions: [{ field: 'risk.score', operator: 'greater_than', value: 70 }],
          actions: [{ type: 'review', params: { reason: 'High risk address requires review' } }],
          createdAt: now,
          updatedAt: now,
        },
        {
          id: generateRuleId(),
          name: 'Allow Whitelisted Addresses',
          description: 'Allow all transactions to known safe addresses',
          status: 'active',
          priority: 200,
          conditions: [{ field: 'risk.level', operator: 'equals', value: 'low' }],
          actions: [{ type: 'allow', params: { reason: 'Known safe address' } }],
          createdAt: now,
          updatedAt: now,
        }
      );
      await _persistRules();
    }
  });
}

// ==================== Middleware Wrapper ====================
// [M-12 FIX] 限流统一使用 middleware/rateLimit.js（Redis 后端 + 内存降级）。
// 该模块为惰性加载：v1 端点与 risk-sync 共享同一实现与配置。
let _rateLimit;
function getRateLimiter() {
  if (!_rateLimit) {
    try {
      _rateLimit = require('../_middleware/rateLimit');
    } catch {
      _rateLimit = null;
    }
  }
  return _rateLimit;
}

function withMiddleware(handler, requiredScope = SCOPE.READ) {
  return async function (req, res) {
    // 1. CORS（浏览器来源校验；服务端客户端放行）
    if (!checkOrigin(req, res)) return;
    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }
    // 2. Rate limit（Redis 后端统一实现）
    const limiter = getRateLimiter();
    if (limiter) {
      const allowed = await limiter.checkRateLimit(req, res);
      if (!allowed) return;
    }
    // 3. Auth（作用域分级）
    if (!checkApiKey(req, res, requiredScope)) return;
    /* [P2-7 FIX] 1MB 请求体上限：无论运行时是否已解析 body 都先判定。
       原实现仅在 req.body === undefined 时才走 parseBody 的流式上限，
       而 Vercel Node 运行时通常已解析 body → 上限形同虚设。 */
    if (STATE_CHANGING_METHODS.has(req.method) && isBodyTooLarge(req)) {
      return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    }
    // 4. JSON body parsing for POST/PUT/PATCH
    if (
      ['POST', 'PUT', 'PATCH'].includes(req.method) &&
      req.body === undefined &&
      req.headers['content-type']?.includes('application/json')
    ) {
      /* [AUDIT FIX 2026-09-18 R3-C2] parseBody 超限 reject 原在 try 之外 →
         未捕获 rejection，客户端拿不到 413（且 req.destroy 后表现为连接重置）。 */
      try {
        await parseBody(req);
      } catch (err) {
        if (err?.statusCode === 400) {
          return sendError(res, 400, 'BAD_REQUEST', 'Malformed JSON request body');
        }
        return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
      }
    }
    // 5. Run handler
    try {
      return await handler(req, res);
    } catch (err) {
      // 校验类错误映射为 400（而非笼统 500）
      if (err && (err.name === 'ValidationError' || err.statusCode === 400)) {
        return sendError(res, 400, 'BAD_REQUEST', err.message || 'Invalid request');
      }
      console.error('Handler error:', err);
      // [AUDIT FIX 2026-09-17 B2-013] 500 对外固定文案，err.message 仅落日志
      return sendError(res, 500, 'SERVER_ERROR', 'Internal server error');
    }
  };
}

// [Auth Fix] 管理端点鉴权包装器：CORS + 全局限流 + JWT(role=admin) 验签。
// 用于 dashboard 等纯管理通道——不再接受静态 API Key，
// 验签密钥（JWT_SECRET_KEY/SECRET_KEY）仅在服务端，绝不进入任何响应体。
function withAdminAuth(handler) {
  const { verifyAdminToken, isJwtVerifyConfigured } = require('./jwt');
  const { readAccessCookie } = require('./cookies');
  return async function (req, res) {
    // 1. CORS（浏览器来源校验；服务端客户端放行）
    if (!checkOrigin(req, res)) return;
    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }
    // 2. 全局限流（Redis 后端统一实现）
    const limiter = getRateLimiter();
    if (limiter) {
      const allowed = await limiter.checkRateLimit(req, res);
      if (!allowed) return;
    }
    // 3. [D1 Fix] 凭证提取：优先 httpOnly cookie（新前端），回退 Authorization Bearer
    //    （SDK/旧前端/服务端调用兼容）。cookie 路径下 JS 读不到 token，根治 XSS 窃取。
    const cookieToken = readAccessCookie(req);
    const auth = req.headers.authorization || '';
    const match = auth.match(/^Bearer\s+(.+)$/i);
    const token = cookieToken || (match ? match[1] : null);
    if (!token) {
      // [P2-5 FIX] 统一错误信封 {code, message}
      return sendError(res, 401, 'UNAUTHORIZED', 'Not authenticated');
    }
    /* [P2-1 FIX] cookie 鉴权通道的状态变更请求必须带双提交 CSRF 令牌。
       当前 withAdminAuth 下的路由全部是 GET-only，故此检查对现状为空操作；
       它保证将来新增的 cookie 鉴权写路由默认 fail-closed。 */
    if (cookieToken && STATE_CHANGING_METHODS.has(req.method)) {
      if (!verifyCsrfToken(req, res)) {
        return sendError(res, 403, 'CSRF_TOKEN_INVALID', 'Missing or invalid CSRF token');
      }
    }
    // 签发（若尚无）可读的 csrf_token cookie，供客户端在写请求中回显
    if (cookieToken) issueCsrfToken(req, res);
    if (isJwtVerifyConfigured()) {
      // 已配置密钥：网关本地验签（提前拦截无效 token，少打一次后端）
      const payload = verifyAdminToken(token);
      if (!payload) {
        return sendError(res, 401, 'UNAUTHORIZED', 'Not authenticated');
      }
      req.admin = payload;
    }
    // [D1 Fix] 统一把凭证还原成 Bearer 头，供下游 handler 经 forwardAuth 透传给后端。
    // 这样无论 token 来自 cookie 还是 Bearer，stats.js/events.js 都无需改动。
    req.headers.authorization = `Bearer ${token}`;
    // 未配置密钥：不在网关本地验签，凭 Bearer 转发给后端，
    // 由后端 get_current_user（持 SECRET_KEY）做权威验签 —— 见 stats.js/events.js 的 forwardAuth。
    // 4. Run handler
    try {
      return await handler(req, res);
    } catch (err) {
      console.error('Handler error:', err);
      // [AUDIT FIX 2026-09-17 B2-013] 500 对外固定文案，err.message 仅落日志
      return sendError(res, 500, 'SERVER_ERROR', 'Internal server error');
    }
  };
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    let settled = false;
    // [P2-7 FIX] MAX_BODY_SIZE 提到模块级（与 isBodyTooLarge 共用同一上限），
    // 并在读流之前先按 Content-Length 预检——超限直接拒绝，不必先收下 1MB+。
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    // [P2-7 FIX] Content-Length 预检：超限直接拒绝（413），不先读进内存
    const declared = req.headers?.['content-length'];
    if (declared !== undefined && declared !== null && declared !== '') {
      const declaredSize = Number(declared);
      if (Number.isFinite(declaredSize) && declaredSize > MAX_BODY_SIZE) {
        // [Audit 2026-12-07 #15 P3] 见 _withRulesLock：JSDoc 交叉类型，
        // 运行时行为不变。
        const error = /** @type {Error & { statusCode?: number }} */ (
          new Error('Request body too large')
        );
        error.statusCode = 413;
        return reject(error);
      }
    }
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        req.pause();
        return fail(new Error('Request body too large'));
      }
      body += chunk;
    });
    req.on('end', () => {
      if (settled) return;
      try {
        req.body = body ? JSON.parse(body) : {};
        settled = true;
        resolve();
      } catch {
        // [Audit 2026-12-07 #15 P3] 见 _withRulesLock：JSDoc 交叉类型，
        // 运行时行为不变。
        const error = /** @type {Error & { statusCode?: number }} */ (
          new Error('Malformed JSON request body')
        );
        error.statusCode = 400;
        fail(error);
      }
    });
    req.on('error', fail);
    req.on('aborted', () => fail(new Error('Request aborted')));
  });
}

// ==================== Exports ====================
module.exports = {
  ALLOWED_ORIGINS,
  SCOPE,
  checkOrigin,
  checkApiKey,
  isValidEthereumAddress,
  normalizeAddress,
  isValidChainId,
  getChainName,
  sendError,
  normalizeErrorBody,
  sendUpstreamError,
  issueCsrfToken,
  verifyCsrfToken,
  resolveChain,
  isBodyTooLarge,
  MAX_BODY_SIZE,
  CSRF_COOKIE,
  CSRF_HEADER,
  httpGet,
  getPresetAddresses,
  getRiskData,
  computeRiskScore,
  buildRiskCheckResult,
  buildAddressRisk,
  getRules,
  addRule,
  updateRule,
  deleteRule,
  generateRuleId,
  initDefaultRules,
  withMiddleware,
  withAdminAuth,
  parseBody,
};
