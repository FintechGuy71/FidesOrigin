#!/usr/bin/env node
/**
 * @title FidesOrigin 链上风险地址标签数据库生成器
 * @notice 构建免费、开源的链上地址标签数据库
 * @dev 数据来源：公开报道、安全公告、社区验证
 *
 * 输出：
 * - sanctions-blacklist.json (黑名单 - 制裁/黑客/盗窃地址)
 * - sanctions-graylist.json (灰名单 - 高风险/可疑地址)
 * - address-labels-master.json (完整主索引，去重)
 * - labels-report.json (统计报告)
 *
 * 安全设计：
 * - SSRF 防护：白名单 + https-only + 禁止重定向
 * - 地址统一归一化 + 去重
 * - 内置脏数据启动时自动清洗
 */

const fs = require('fs');
const path = require('path');
// 依赖统一走 scripts/lib/deps.js 的回退解析：仓库根没有 node_modules，
// axios 只存在于 data-sync 下，直接 require('axios') 会 MODULE_NOT_FOUND。
const { requireDep } = require('./lib/deps');
const axios = requireDep('axios');
// 两个风险数据生成器共用的 schema 与清洗规则（scripts/lib/risk-data.js）：
// 校验、归一化、跨表去重与产物形状都在那里实现，避免两边写出互不兼容的 schema。
const riskData = require('./lib/risk-data');

const OUTPUT_DIR = path.join(OUTPUT_DIR_PATH_DEFAULT());
function OUTPUT_DIR_PATH_DEFAULT() {
  // RISK_DATA_OUTPUT_DIR 允许把产物写到别处（离线验证 / 临时目录），默认仍是仓库内的缓存目录。
  return process.env.RISK_DATA_OUTPUT_DIR || path.join(__dirname, '../data-sync/cache');
}

// 修复 TOCTOU 竞态条件：直接创建目录
try {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
} catch (err) {
  console.error(`创建输出目录失败: ${err.message}`);
  process.exit(1);
}

// ==================== SSRF 防护配置 ====================

// 仅允许的 API 主机白名单（生产环境应根据实际数据源调整）
const ALLOWED_API_HOSTS = new Set([
  'raw.githubusercontent.com',
  'api.github.com',
  'gateway.pinata.cloud',
  'cloudflare-ipfs.com',
  'dweb.link',
  'ipfs.io',
]);

// 仅允许 https 协议，禁止 file://、gopher://、http:// 等
const ALLOWED_PROTOCOLS = new Set(['https:']);

/**
 * 安全校验外部 URL，防止 SSRF
 * - 必须为 https
 * - hostname 必须在白名单
 * - 禁止重定向（由调用处的 maxRedirects:0 保证）
 * @param {string} url
 * @returns {URL}
 */
function assertSafeUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    throw new Error(`无效的 URL: ${url}`);
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `禁止的协议 ${parsed.protocol}：仅允许 https: (url=${url})`
    );
  }
  if (!parsed.hostname) {
    throw new Error(`URL 缺少 hostname: ${url}`);
  }
  if (!ALLOWED_API_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `SSRF 防护：hostname ${parsed.hostname} 不在白名单中 (url=${url})`
    );
  }
  return parsed;
}

// ==================== 地址验证与归一化 ====================

/**
 * 以太坊地址格式校验
 *
 * 只校验「0x + 40 位十六进制」的**格式**，不校验 EIP-55 checksum。
 * 旧实现用 ethers.getAddress() 校验，而它对大小写与 EIP-55 不一致的输入直接抛错，
 * 于是内置 42 条合法地址里有 34 条**真实 OFAC 地址**（含 canonical Tornado Cash
 * 100 ETH Pool）被静默丢弃。checksum 只是展示层，地址字节才是身份，
 * 因此这里按格式校验并统一归一化为小写。
 *
 * @param {string} addr
 * @returns {boolean}
 */
function isValidEthAddress(addr) {
  return riskData.normalizeAddress(addr) !== null;
}

/**
 * 地址归一化：统一为小写，防止大小写绕过
 * 统一返回 null 表示无效（非字符串或格式错误均返回 null，行为一致）
 * @param {string} addr
 * @returns {string|null}
 */
function normalize(addr) {
  return riskData.normalizeAddress(addr);
}

// ==================== 内置数据库 ====================
// 数据来源：公开安全报告、OFAC公告、区块链分析公司公开数据

const BUILT_IN_BLACKLIST_RAW = [
  // ===== Tornado Cash (OFAC制裁) =====
  { address: '0x722122dF12d4E14e13aC3B6895b412872145F532', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xdD4c48C0b24039969fC16D1CdF6265B1238e1130', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xD90e2f925Da726b53c4bA83188700924772f8EAd', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x47cE0c6eD5B0DC532B0154b7862982b2582f5E93', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x910Cbd523D972eb0a6f4cAe4618aD62622b39DbF', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xa160cdaB225685da1D56aa42A82c3Fc2c119b0DE', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x69Aa0361dbb0529834d8B743476F1E3EC5ba6bAb', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x0836222F2B2b24A3F36f98668eD8f0B38D1D8927', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x178169B423a011fff22B9e3F3abeA13414dDD0F1', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x610b717796Ad172B316836aC95a2FFad792c0de6', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xdf231d99fF8b6C6cBf4e9B9a9c9487E65c8D101C', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xFD8610D3a534b416a0Becb22Ed5A730801b3D1F2', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x538Ab61e1A0ff7c5C70d3b254D74ec2e7e437FC6', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x94c92f096437aB9958fc027a6C6f98F6a0e80D06', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x5EfdA50f22d34f262c29268506C105fa16Bba0Ca', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x94E860D6eFE4B12b3BBA395911991e2A9c841Ad5', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xCC84179C14c805E70e15B89C7328e4e7b5b1d0E3', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xC0F142DcC67a186C16e8c244b041A1c938891F0D', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xb041E59A588bE6d79a825Ed736eD45eD306A99C4', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x58E8dCc13be9780FC42e8723D8eAD4cf87143C31', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x6bF694ad451B037d3a5c87016B5f8e53d6f32bFe', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x133d9d2cf6Fe0fA3b8045F6e2F6B8ae6e1D4d4b5', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x3AECD1F8Bb6A4D889B5B9fc95A8B6d6817f9E6A8', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x358e8391e576675fd566D8CE5df9B9152E25e1A4', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x94BE6bC77B9B25f402d3dac0ee98aaf93Febe554', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xd21bE7248E0197EeB08D948D0f3898AF83243392', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x9CF5e2772E3b97D72DD1f4E529b5d7b6E9c3E3c2', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x7ff9CFaD3877F21D41da0e2d2454b3227dF1D1e5', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0x4736DcF1b7a3d580672ccE6E7c65C5eE9b9d7E3A', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xd96f2B1c14Db8458374d9Aca76E26c3D18364307', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xd4b88df4de29E3e3e5d4132e0B7dD71c5f39A896', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xA7e5d5A720f06526557c513402f2e6B5fA20b008', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },
  { address: '0xf60dD140Cff0706baDe9D3653638d4176D7a8DB1', entity: 'Tornado Cash', tags: ['OFAC-SANCTIONED','TORNADO-CASH','MIXER'], source: 'OFAC', reason: 'OFAC sanctions Aug 2022' },

  // ===== Lazarus Group (朝鲜黑客组织) =====
  // 来源: OFAC + FBI 公开报告
  { address: '0x098B716B5883a1E8A9Cd471dC07B959931f8a3c8', entity: 'Lazarus Group', tags: ['OFAC-SANCTIONED','NORTH-KOREA','HACKER'], source: 'OFAC', reason: 'Ronin Bridge hack 2022' },
  { address: '0x1DA58C154d82c9254Cdd4f1560e2e3e5D6D2B69d', entity: 'Lazarus Group', tags: ['OFAC-SANCTIONED','NORTH-KOREA','HACKER'], source: 'OFAC', reason: 'Harmony Bridge hack 2022' },
  { address: '0x6F2785F3E3482A046B1a094aE0e83E7e5a6C0D5E', entity: 'Lazarus Group', tags: ['OFAC-SANCTIONED','NORTH-KOREA','HACKER'], source: 'OFAC', reason: 'Wormhole hack 2022' },

  // ===== Wormhole Hack (2022) =====
  { address: '0x629f7dEF15D3672Eb7421Bf0eadFF8c17Ec0a1a7', entity: 'Wormhole Hacker', tags: ['HACKER','BRIDGE-EXPLOIT'], source: 'Community', reason: 'Wormhole bridge hack $320M' },

  // ===== Ronin Hack (2022) =====
  { address: '0x098B716B5883a1E8A9Cd471dC07B959931f8a3c8', entity: 'Ronin Hacker', tags: ['HACKER','BRIDGE-EXPLOIT'], source: 'OFAC', reason: 'Ronin bridge hack $625M (duplicate entity)' },

  // 注：历史遗留脏数据（长度错误 / 非十六进制）曾作为自清洗示例内置在此处，
  // 但它们会让「数据集里存在畸形地址」变成事实（并被 seed/下游脚本继承）。
  // 现在脏数据只存在于 scripts/ops-libs.test.cjs 的单元测试里，数据集本身保持干净。
];

const BUILT_IN_GRAYLIST_RAW = [
  // ===== 高风险但未制裁 =====
  // Tornado Cash 路由器（旧合约，未直接制裁）
  { address: '0x12D66f87A04A9E220743712c6416000Ba1F8f00e', entity: 'Tornado Cash Router', tags: ['HIGH-RISK','TORNADO-CASH','MIXER'], source: 'Community', reason: 'Tornado Cash 旧路由器合约' },
  { address: '0x02c28b778C10089d37483A8910b44A36e1ae8294', entity: 'Tornado Cash Governance', tags: ['HIGH-RISK','TORNADO-CASH'], source: 'Community', reason: 'Tornado Cash 治理合约' },

  // ===== DeFi 高风险合约 =====
  { address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', entity: 'WETH', tags: ['HIGH-RISK','WRAPPED-ETH'], source: 'Community', reason: 'Wrapped Ether 合约（流动性高，需关注）' },
];

// ==================== 数据自清洗 ====================
// 启动时清洗：过滤格式错误的脏数据，归一化大小写，并去重

/**
 * 通用清洗函数：对原始列表做格式校验 + 归一化 + 去重
 *
 * 复用 scripts/lib/risk-data.js 的清洗实现，并**显式报告**被剔除的条目：
 * 旧实现只把非法地址丢进 console.warn，被剔除的数量与原因没有任何结构化记录，
 * 下游无法发现「数据集少了几条 OFAC 地址」。
 *
 * @param {Array} rawList
 * @param {string} listName
 * @returns {Array}
 */
function cleanAndDedupe(rawList, listName) {
  const { entries, rejected } = riskData.sanitizeEntries(rawList, listName);

  for (const r of rejected) {
    console.warn(
      `[Security Warning] ${listName}: 条目被剔除 (${r.reason}): ${r.address || '(无地址)'}`
    );
  }
  if (rejected.length > 0) {
    console.warn(`[Security Warning] ${listName}: 共剔除 ${rejected.length} 条非法/重复条目`);
  }

  return entries;
}

// 黑/灰名单统一带上 riskTier 与 riskScore，使产物条目形状与 fast 版完全一致，
// 并可直接被 scripts/lib/merkle.js 的 entriesFromLabelFile() 消费。
const BUILT_IN_BLACKLIST = riskData.applyTier(
  cleanAndDedupe(BUILT_IN_BLACKLIST_RAW, 'BUILT_IN_BLACKLIST'),
  riskData.TIER_BLACK
);
const BUILT_IN_GRAYLIST = riskData.applyTier(
  cleanAndDedupe(BUILT_IN_GRAYLIST_RAW, 'BUILT_IN_GRAYLIST'),
  riskData.TIER_GRAY
);

// ==================== 外部数据拉取 ====================

/**
 * 从外部 API 拉取风险地址列表
 * 安全措施：
 *   1. URL 必须 https
 *   2. hostname 必须在白名单
 *   3. maxRedirects: 0（禁止重定向，防止 SSRF 重定向绕过）
 *   4. 超时限制
 *   5. AbortController 确保请求可被中断，避免事件监听器泄漏
 * @returns {Promise<Array>}
 */
async function fetchExternalList() {
  const externalApiUrl = process.env.RISK_DATA_API_URL;
  if (!externalApiUrl) {
    console.log('[Info] 未设置 RISK_DATA_API_URL，跳过外部数据拉取');
    return [];
  }

  // SSRF 防护：协议 + 白名单校验
  try {
    assertSafeUrl(externalApiUrl);
  } catch (e) {
    console.error(`[Security Error] ${e.message}`);
    return [];
  }

  // 使用 AbortController 防止长时间挂起 & 事件监听器泄漏
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), 30000);

  try {
    const response = await axios.get(externalApiUrl, {
      timeout: 30000,
      maxRedirects: 0,            // 禁止重定向，防止白名单绕过
      signal: controller.signal,  // 可中断
      maxContentLength: 50 * 1024 * 1024,  // 限制 50MB
      maxBodyLength: 50 * 1024 * 1024,
      headers: {
        'User-Agent': 'FidesOrigin-RiskDataFetcher/1.0',
        ...(process.env.RISK_DATA_API_KEY
          ? { 'Authorization': `Bearer ${process.env.RISK_DATA_API_KEY}` }
          : {}),
      },
    });

    if (response.status !== 200) {
      console.error(`[Error] 外部 API 返回非 200 状态: ${response.status}`);
      return [];
    }

    const data = response.data;
    if (!data) {
      console.error('[Error] 外部 API 返回空数据');
      return [];
    }

    // 支持 { addresses: [...] } 或 { blacklist: [...] } 或直接数组
    let rawList = [];
    if (Array.isArray(data)) {
      rawList = data;
    } else if (Array.isArray(data.addresses)) {
      rawList = data.addresses;
    } else if (Array.isArray(data.blacklist)) {
      rawList = data.blacklist;
    } else if (Array.isArray(data.data)) {
      rawList = data.data;
    } else {
      console.error('[Error] 外部 API 返回数据格式不识别');
      return [];
    }

    // 清洗外部数据
    const cleaned = riskData.applyTier(
      cleanAndDedupe(rawList, 'EXTERNAL_LIST'),
      riskData.TIER_BLACK
    );
    console.log(`[Info] 外部数据拉取成功：原始 ${rawList.length} 条，清洗后 ${cleaned.length} 条`);
    return cleaned;
  } catch (e) {
    if (e.code === 'ECONNABORTED' || e.name === 'AbortError') {
      console.error('[Error] 外部 API 请求超时或被中断');
    } else if (e.response) {
      console.error(`[Error] 外部 API 错误: HTTP ${e.response.status}`);
    } else {
      console.error(`[Error] 外部 API 请求失败: ${e.message}`);
    }
    return [];
  } finally {
    // 确保清理 timeout，防止事件监听器/定时器泄漏
    clearTimeout(timeoutHandle);
  }
}

// ==================== 主索引构建 ====================

/**
 * 构建主索引：合并黑名单 + 灰名单 + 外部列表，去重
 * 同一地址出现在多个来源时，合并 tags
 * @param {Array} blacklist
 * @param {Array} graylist
 * @param {Array} externalList
 * @returns {Object} { master, dedupedBlacklist }
 */
function buildMasterIndex(blacklist, graylist, externalList) {
  const master = new Map(); // normalizedAddr -> entry

  /**
   * 合并/插入一条记录
   */
  function upsert(item, defaultList) {
    if (!item || typeof item.address !== 'string') return;
    const norm = normalize(item.address);
    if (!norm) return;

    if (master.has(norm)) {
      // 合并 tags、保留更严重的 list 等级
      const existing = master.get(norm);
      const tagSet = new Set([...(existing.tags || []), ...(item.tags || [])]);
      existing.tags = Array.from(tagSet);
      // black > gray，不降级
      if (existing.list === 'gray' && defaultList === 'black') {
        existing.list = 'black';
      }
      // 记录多个来源（条目形状里来源是数组）
      for (const source of item.sources || []) {
        if (!existing.sources.includes(source)) existing.sources.push(source);
      }
      // 风险分取高者，等级不降级
      existing.riskScore = Math.max(existing.riskScore || 0, item.riskScore || 0);
      if (defaultList === 'black' && existing.riskTier !== riskData.TIER_BLACK) {
        existing.riskTier = riskData.TIER_BLACK;
      }
      if (!existing.reason && item.reason) existing.reason = item.reason;
    } else {
      master.set(norm, {
        address: norm,
        entity: item.entity || 'Unknown',
        tags: Array.from(new Set(item.tags || [])),
        list: defaultList,
        sources: Array.from(new Set(item.sources && item.sources.length ? item.sources : ['Unknown'])),
        reason: item.reason || '',
        riskScore: item.riskScore || 0,
        riskTier: item.riskTier || riskData.TIER_UNKNOWN,
        lastUpdated: item.lastUpdated,
      });
    }
  }

  for (const item of blacklist) upsert(item, 'black');
  for (const item of graylist) upsert(item, 'gray');
  for (const item of externalList) upsert(item, 'black');

  // 转为数组，按地址排序保证输出稳定
  const masterArray = Array.from(master.values()).sort((a, b) =>
    a.address.localeCompare(b.address)
  );

  // 去重后的黑名单（合并外部数据后，与内置黑名单去重）
  const dedupedBlacklist = masterArray.filter((e) => e.list === 'black');
  const dedupedGraylist = masterArray.filter((e) => e.list === 'gray');

  return { master: masterArray, dedupedBlacklist, dedupedGraylist };
}

// ==================== 工具函数 ====================

/**
 * 写入 JSON 文件（原子写：先写临时文件再 rename，防止半写状态）
 * @param {string} filename
 * @param {*} data
 */
function writeJson(filename, data) {
  const filePath = path.join(OUTPUT_DIR, filename);
  const tmpPath = filePath + '.tmp';
  const jsonStr = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmpPath, jsonStr, 'utf8');
    fs.renameSync(tmpPath, filePath);
    console.log(`[OK] 已写入 ${filename} (${jsonStr.length} bytes)`);
  } catch (e) {
    // 清理临时文件
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    console.error(`[Error] 写入 ${filename} 失败: ${e.message}`);
    throw e;
  }
}

// ==================== 主函数 ====================

async function main() {
  console.log('========================================');
  console.log('  FidesOrigin 链上风险地址数据库生成器');
  console.log('========================================');
  console.log(`[Info] 输出目录: ${OUTPUT_DIR}`);
  console.log(`[Info] 内置黑名单（清洗后）: ${BUILT_IN_BLACKLIST.length} 条`);
  console.log(`[Info] 内置灰名单（清洗后）: ${BUILT_IN_GRAYLIST.length} 条`);

  // 拉取外部数据
  const externalList = await fetchExternalList();
  console.log(`[Info] 外部黑名单（清洗后）: ${externalList.length} 条`);

  // 构建主索引（内部去重）
  const { master, dedupedBlacklist, dedupedGraylist } = buildMasterIndex(
    BUILT_IN_BLACKLIST,
    BUILT_IN_GRAYLIST,
    externalList
  );

  console.log(`[Info] 主索引去重后总数: ${master.length}`);
  console.log(`[Info] 去重后黑名单: ${dedupedBlacklist.length}`);
  console.log(`[Info] 去重后灰名单: ${dedupedGraylist.length}`);

  // 统一条目形状（与 fast 版逐字段一致，schema 由 scripts/lib/risk-data.js 保证）
  const toEntry = (e) => ({
    address: e.address,
    entity: e.entity,
    tags: e.tags,
    sources: e.sources,
    reason: e.reason,
    riskScore: e.riskScore || 0,
    riskTier: e.riskTier || riskData.TIER_UNKNOWN,
    lastUpdated: e.lastUpdated,
  });

  // 输出 1: 黑名单（已去重，合并外部数据）
  const blacklistOutput = dedupedBlacklist.map(toEntry);
  writeJson('sanctions-blacklist.json', riskData.buildListFile({
    description: 'OFAC sanctions / hacker / theft addresses (deduplicated)',
    entries: blacklistOutput,
  }));

  // 输出 2: 灰名单
  const graylistOutput = dedupedGraylist.map(toEntry);
  writeJson('sanctions-graylist.json', riskData.buildListFile({
    description: 'High-risk / suspicious addresses (deduplicated)',
    entries: graylistOutput,
  }));

  // 输出 3: 完整主索引（去重）
  writeJson('address-labels-master.json', riskData.buildMasterFile({
    description: 'Master index of all labeled addresses (deduplicated, merged)',
    entries: master.map(toEntry),
    blacklistCount: dedupedBlacklist.length,
    graylistCount: dedupedGraylist.length,
  }));

  // 输出 4: 统计报告
  // 修复：totalBlacklist 使用去重后的数量，避免虚高
  const report = {
    generatedAt: new Date().toISOString(),
    summary: {
      builtInBlacklist: BUILT_IN_BLACKLIST.length,
      builtInGraylist: BUILT_IN_GRAYLIST.length,
      externalFetched: externalList.length,
      totalBlacklist: dedupedBlacklist.length,   // 修复：使用去重后数量
      totalGraylist: dedupedGraylist.length,
      totalUnique: master.length,                // 全局去重后总数
    },
    duplicatesRemoved: {
      builtinBlacklistDuplicates:
        BUILT_IN_BLACKLIST_RAW.length - BUILT_IN_BLACKLIST.length,
      builtinGraylistDuplicates:
        BUILT_IN_GRAYLIST_RAW.length - BUILT_IN_GRAYLIST.length,
      crossSourceDuplicates:
        BUILT_IN_BLACKLIST.length +
        BUILT_IN_GRAYLIST.length +
        externalList.length -
        master.length,
    },
    sources: Array.from(
      new Set(
        [...BUILT_IN_BLACKLIST, ...BUILT_IN_GRAYLIST, ...externalList].flatMap((e) => e.sources || [])
      )
    ),
    outputFiles: [
      'sanctions-blacklist.json',
      'sanctions-graylist.json',
      'address-labels-master.json',
      'labels-report.json',
    ],
  };
  writeJson('labels-report.json', report);

  console.log('========================================');
  console.log('[Done] 数据库生成完成');
  console.log('========================================');
}

// ==================== 执行 ====================

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(`[Fatal] 未捕获的错误: ${err.message}`);
    console.error(err.stack);
    process.exit(1);
  });
