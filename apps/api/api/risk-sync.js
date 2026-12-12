const https = require('https');

const { checkRateLimit } = require('./_middleware/rateLimit');

// 配置：当前数据源无需 Etherscan key，不保留无消费方的环境变量或空校验。
const CACHE_TTL = 3600;

class ApiConfigError extends Error {}
ApiConfigError.prototype.name = 'ApiConfigError';

// ==================== 安全增强：CORS 白名单 + API Key 认证 ====================
/* [P2-6 FIX] 本文件此前自带一份 checkOrigin / checkApiKey 副本，策略比
   api/_lib/utils.js 更弱：CORS 白名单缺少生产备份站
   https://repo-opal-mu.vercel.app、来源用严格相等（Referer 为
   https://fidesorigin.com/sync 的同源请求被 403）、并用 NODE_ENV 嗅探切换鉴权。
   现统一复用 _lib/utils.js 的实现：
     - CORS：与 v1 路由同一张白名单，且允许带路径的同源 Referer；
     - 鉴权：SCOPE.READ_SYNC —— 只接受 RISK_SYNC_API_KEY（不接受管理 key），
       服务端 key 未配置时 fail-closed（503）。本地开发用显式开关
       AUTH_REQUIRED=false 关闭鉴权，不再依赖 NODE_ENV 嗅探。 */
const { checkOrigin, checkApiKey, SCOPE, sendError } = require('./_lib/utils');

// ==================== 速率限制（Redis-backed，自动降级到内存）====================
// 已迁移到 apps/api/middleware/rateLimit.js
// 配置：REDIS_URL 环境变量；默认 60 req/min per IP，sliding window 算法

// ==================== Vercel KV 缓存（如果可用）====================
let kvCache = null;
try {
  const { kv } = require('@vercel/kv');
  kvCache = kv;
} catch (e) {
  // 未安装 @vercel/kv，使用内存缓存
}

// 内存缓存（仅当 KV 不可用时）
// [L-17 FIX] 移除模块级 setInterval：serverless 冻结模型下挂住事件循环
// 且实例复用带来的是成本而非收益。缓存过期改为读取时惰性判定。
let memoryCache = null;

function isMemoryCacheValid() {
  return memoryCache && Date.now() - memoryCache.timestamp < CACHE_TTL * 1000;
}

// HTTP请求工具 - 带超时和重试
function httpGet(url, headers = {}, retries = 3) {
  return new Promise((resolve, reject) => {
    const attempt = (remainingRetries) => {
      const req = https.get(url, { headers, timeout: 15000 }, (res) => {
        // [AUDIT FIX 2026-09-18 R3] 原不校验状态码：GitHub 限流/404 的 HTML
        // 错误页被当数据解析 → 钓鱼名单静默清零。非 2xx 按失败重试。
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          if (remainingRetries > 0) {
            console.warn(`HTTP ${res.statusCode}, retrying... (${remainingRetries} retries left)`);
            setTimeout(() => attempt(remainingRetries - 1), 1000);
          } else {
            reject(new Error(`HTTP ${res.statusCode} from upstream`));
          }
          return;
        }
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
        if (remainingRetries > 0) {
          console.warn(`HTTP request failed, retrying... (${remainingRetries} retries left)`);
          setTimeout(() => attempt(remainingRetries - 1), 1000);
        } else {
          reject(err);
        }
      });
      req.on('timeout', () => {
        // destroy() also emits error; retry only there so one timeout can never
        // schedule two independent upstream requests.
        req.destroy(new Error('Upstream request timeout'));
      });
    };
    attempt(retries);
  });
}

// 数据源适配器

// 1. Metamask 钓鱼地址库
async function fetchMetamaskPhishing() {
  try {
    const data = await httpGet(
      'https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/master/src/config.json'
    );

    if (data.blacklist && Array.isArray(data.blacklist)) {
      return data.blacklist
        .filter((addr) => addr.startsWith('0x') && addr.length === 42)
        .map((addr) => ({
          address: addr,
          tag: 'Phishing',
          source: 'Metamask',
          risk: 'HIGH',
          category: 'Phishing',
          metadata: { list: 'eth-phishing-detect' },
        }));
    }
    return [];
  } catch (error) {
    // [AUDIT FIX 2026-09-18 R3] 原静默返回 [] 且结果被写入 1 小时缓存——
    // 数据源故障对外表现为「无风险地址」。抛错让上层返回 502，不污染缓存。
    console.error('Metamask fetch error:', error);
    throw error;
  }
}

// 2. 预设地址
function getPresetAddresses() {
  return [
    // [AUDIT FIX 2026-09-18 R3] 原含 0x1234...7890 测试占位地址，作为 CRITICAL
    // 制裁数据进入生产响应 → 消费者把占位地址当真。已剔除。
    {
      address: '0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B',
      tag: 'Known_Hacker',
      source: 'FidesOrigin',
      risk: 'CRITICAL',
      category: 'Hack',
      metadata: { reason: 'Known exploit contract' },
    },
    {
      address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
      tag: 'USDT_Contract',
      source: 'FidesOrigin',
      risk: 'WHITELIST',
      category: 'Token',
      metadata: { reason: 'Official USDT contract' },
    },
  ];
}

// 主处理函数
module.exports = async function handler(req, res) {
  // 1. CORS 检查
  if (!checkOrigin(req, res)) return;
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 2. 速率限制（Redis-backed，自动降级到内存）
  if (!(await checkRateLimit(req, res))) return;

  // 3. API Key 认证（独立只读 key：仅接受 RISK_SYNC_API_KEY）
  if (!checkApiKey(req, res, SCOPE.READ_SYNC)) return;

  // 4. 强制刷新参数
  /* [AUDIT FIX 2026-09-18 R3-C5] 原 ?refresh=true 无条件绕过缓存，每次触发
     从 GitHub 拉取 ~5MB → 认证调用方可循环放大出站流量（费用/配额 DoS）。
     加 60 秒全局冷却（多实例下以 KV 为准，内存为降级）。 */
  let forceRefresh = req.query?.refresh === 'true';
  if (forceRefresh) {
    if (kvCache) {
      try {
        const acquired = await kvCache.set('risk-sync-refresh-lock', Date.now(), {
          nx: true,
          ex: 60,
        });
        forceRefresh = Boolean(acquired);
      } catch (error) {
        console.warn('Refresh lock unavailable, using cached data:', error.message);
        forceRefresh = false;
      }
    } else {
      const nowMs = Date.now();
      if (nowMs - (global._riskSyncLastRefresh || 0) < 60000) {
        forceRefresh = false;
      } else {
        global._riskSyncLastRefresh = nowMs;
      }
    }
  }

  // 5. 检查缓存（[L-17 FIX] 过期判定为读取时惰性判定，无定时器）
  const now = Date.now();
  if (!forceRefresh) {
    if (kvCache) {
      try {
        const cached = await kvCache.get('risk-sync-cache');
        if (cached && now - cached.timestamp < CACHE_TTL * 1000) {
          return res.json({
            success: true,
            source: 'cache',
            cachedAt: new Date(cached.timestamp).toISOString(),
            data: cached.data,
          });
        }
      } catch (e) {
        console.warn('KV cache read failed:', e.message);
      }
    } else if (isMemoryCacheValid()) {
      return res.json({
        success: true,
        source: 'cache',
        cachedAt: new Date(memoryCache.timestamp).toISOString(),
        data: memoryCache.data,
      });
    }
  }

  // 6. 如果是特定地址查询，验证输入
  if (req.url?.includes('/address/')) {
    const addressMatch = req.url.match(/\/address\/(0x[a-fA-F0-9]{40})\/risk/);
    if (!addressMatch) {
      // [P2-5 FIX] 统一错误信封 {code, message, details?}
      return sendError(
        res,
        400,
        'INVALID_ADDRESS',
        'Invalid Ethereum address format. Must be 0x followed by 40 hex characters.'
      );
    }
  }

  try {
    // 获取数据
    const [metamaskData, presetData] = await Promise.allSettled([
      fetchMetamaskPhishing(),
      Promise.resolve(getPresetAddresses()),
    ]);

    // 合并结果
    const allAddresses = [
      ...(metamaskData.status === 'fulfilled' ? metamaskData.value : []),
      ...(presetData.status === 'fulfilled' ? presetData.value : []),
    ];

    // 按地址去重（优先级合并）
    const addressMap = new Map();
    const riskPriority = {
      CRITICAL: 4,
      HIGH: 3,
      MEDIUM: 2,
      LOW: 1,
      UNKNOWN: 0,
      WHITELIST: -1,
    };

    allAddresses.forEach((item) => {
      const addr = item.address.toLowerCase();
      const existing = addressMap.get(addr);
      if (!existing || (riskPriority[item.risk] || 0) > (riskPriority[existing.risk] || 0)) {
        addressMap.set(addr, item);
      }
    });

    const uniqueAddresses = Array.from(addressMap.values());

    const stats = {
      total: uniqueAddresses.length,
      critical: uniqueAddresses.filter((a) => a.risk === 'CRITICAL').length,
      high: uniqueAddresses.filter((a) => a.risk === 'HIGH').length,
      whitelist: uniqueAddresses.filter((a) => a.risk === 'WHITELIST').length,
      sources: {
        metamask: metamaskData.status === 'fulfilled' ? metamaskData.value.length : 0,
        preset: presetData.status === 'fulfilled' ? presetData.value.length : 0,
      },
    };

    const result = { stats, addresses: uniqueAddresses.slice(0, 100) };

    // 7. 更新缓存
    const cacheEntry = { data: result, timestamp: now };
    if (kvCache) {
      try {
        await kvCache.set('risk-sync-cache', cacheEntry, { ex: CACHE_TTL });
      } catch (e) {
        console.warn('KV cache write failed:', e.message);
      }
    } else {
      memoryCache = cacheEntry;
    }

    return res.json({
      success: true,
      // [AUDIT FIX 2026-09-18 R3] 上游数据源失败时如实标注 degraded
      source: metamaskData.status === 'fulfilled' ? 'live' : 'degraded',
      ...(metamaskData.status !== 'fulfilled' ? { degradedSources: ['metamask-phishing'] } : {}),
      fetchedAt: new Date(now).toISOString(),
      data: result,
    });
  } catch (error) {
    console.error('Handler error:', error);
    // [Medium Fix #10] Don't leak internal error details to client.
    // [P2-5 FIX] 统一错误信封 {code, message, details?}
    return sendError(res, 500, 'SERVER_ERROR', 'Internal server error. Please try again later.');
  }
};
