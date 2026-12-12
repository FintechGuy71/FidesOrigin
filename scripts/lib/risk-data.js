'use strict';

/**
 * scripts/lib/risk-data.js
 *
 * 两个风险数据生成器（scripts/fetch-free-risk-data.js 与
 * scripts/fetch-free-risk-data-fast.js）共用的 schema 与清洗逻辑。
 *
 * 修复前的问题：
 *   - 两个脚本写同一批文件名，但一个写 { generatedAt, ..., addresses: [...] }，
 *     另一个写裸数组 —— 后跑的静默破坏先跑的，读取方无从判断；
 *   - "fast" 版的地址校验会静默丢弃格式错误的条目（41/42 位十六进制），
 *     同时把并不存在的地址标成 source: 'Etherscan'；
 *   - "fast" 版的 master 用 [...black, ...gray] 拼接，跨表没有去重。
 *
 * 现在两个脚本共用本模块，因此产物 schema 由构造保证一致。
 */

const { isZeroAddress } = require('./ops');

const SCHEMA_VERSION = '1.0.0';
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const TIER_BLACK = 'BLACK';
const TIER_GRAY = 'GRAY';
const TIER_UNKNOWN = 'UNKNOWN';

const RISK_SCORE_BY_TIER = {
  BLACK: 100,
  GRAY: 60,
  UNKNOWN: 0,
};

/**
 * 严格地址校验 + 小写归一化。
 * @param {*} addr
 * @returns {string|null} 合法时返回小写地址，否则 null
 */
function normalizeAddress(addr) {
  if (typeof addr !== 'string') return null;
  const trimmed = addr.trim();
  if (!EVM_ADDRESS_RE.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

/**
 * 归一化单条记录为统一条目形状。
 * @param {object} item
 * @param {string} address 已归一化的地址
 * @returns {object}
 */
function normalizeEntry(item, address) {
  const rawTags = Array.isArray(item.tags) ? item.tags : [];
  const rawSources = Array.isArray(item.sources)
    ? item.sources
    : (item.source ? [item.source] : []);

  const sources = [...new Set(rawSources.map((s) => s || 'Unknown'))];
  if (sources.length === 0) sources.push('Unknown');

  const tier = item.riskTier || item.tier || TIER_UNKNOWN;

  return {
    address,
    entity: item.entity || 'Unknown',
    tags: [...new Set(rawTags)],
    sources,
    reason: item.reason || '',
    riskScore: Number(item.riskScore !== undefined ? item.riskScore : item.score) || 0,
    riskTier: tier,
    lastUpdated: item.lastUpdated || new Date().toISOString(),
  };
}

/**
 * 清洗一个原始列表：格式校验 + 归一化 + 表内去重，并记录被剔除的条目。
 *
 * 不再「静默丢弃」：每一条被剔除的记录都会出现在 rejected 里，
 * 由调用方打印并写入统计报告。
 *
 * @param {Array} rawList
 * @param {string} listName
 * @returns {{entries: Array<object>, rejected: Array<object>}}
 */
function sanitizeEntries(rawList, listName) {
  const entries = [];
  const rejected = [];
  const seen = new Set();

  for (const item of rawList || []) {
    if (!item || typeof item !== 'object') {
      rejected.push({ list: listName, address: null, kind: 'malformed', reason: '条目不是对象' });
      continue;
    }
    if (typeof item.address !== 'string') {
      rejected.push({ list: listName, address: null, kind: 'malformed', reason: '缺少 address 字段' });
      continue;
    }
    const address = normalizeAddress(item.address);
    if (!address) {
      rejected.push({
        list: listName,
        address: item.address,
        kind: 'invalid-address',
        reason: '地址格式非法（期望 0x + 40 位十六进制）',
      });
      continue;
    }
    if (isZeroAddress(address)) {
      rejected.push({ list: listName, address: item.address, kind: 'zero-address', reason: '零地址不是有效风险地址' });
      continue;
    }
    if (seen.has(address)) {
      rejected.push({ list: listName, address: item.address, kind: 'duplicate', reason: '同一列表内重复' });
      continue;
    }
    seen.add(address);
    entries.push(normalizeEntry(item, address));
  }

  return { entries, rejected };
}

/**
 * 跨表合并主索引：同一地址同时出现在黑名单与灰名单时黑名单优先，
 * 并合并 tags / sources，不降级风险等级。
 *
 * @param {Array<object>} blacklist
 * @param {Array<object>} graylist
 * @returns {Array<object>}
 */
function mergeEntries(blacklist, graylist) {
  const map = new Map();

  for (const entry of blacklist || []) {
    map.set(entry.address, { ...entry });
  }

  for (const entry of graylist || []) {
    const existing = map.get(entry.address);
    if (!existing) {
      map.set(entry.address, { ...entry });
      continue;
    }
    existing.tags = [...new Set([...existing.tags, ...entry.tags])];
    existing.sources = [...new Set([...existing.sources, ...entry.sources])];
    existing.riskTier = TIER_BLACK;
    existing.riskScore = Math.max(existing.riskScore, entry.riskScore);
    if (!existing.reason) existing.reason = entry.reason;
  }

  return [...map.values()].sort((a, b) => a.address.localeCompare(b.address));
}

/**
 * 构造单个名单文件（黑名单 / 灰名单）。
 * @param {object} options
 * @param {string} options.description
 * @param {Array<object>} options.entries
 * @param {string} [options.generatedAt]
 * @returns {object}
 */
function buildListFile(options) {
  const entries = options.entries || [];
  return {
    generatedAt: options.generatedAt || new Date().toISOString(),
    schemaVersion: SCHEMA_VERSION,
    description: options.description || '',
    count: entries.length,
    addresses: entries,
  };
}

/**
 * 构造主索引文件。
 * @param {object} options
 * @param {string} options.description
 * @param {Array<object>} options.entries
 * @param {number} options.blacklistCount
 * @param {number} options.graylistCount
 * @param {string} [options.generatedAt]
 * @returns {object}
 */
function buildMasterFile(options) {
  const entries = options.entries || [];
  return {
    generatedAt: options.generatedAt || new Date().toISOString(),
    schemaVersion: SCHEMA_VERSION,
    description: options.description || '',
    totalUnique: entries.length,
    blacklistCount: options.blacklistCount || 0,
    graylistCount: options.graylistCount || 0,
    addresses: entries,
  };
}

/**
 * 为灰名单 / 黑名单补齐统一的 tier 与 score。
 * @param {Array<object>} entries
 * @param {string} tier
 * @returns {Array<object>}
 */
function applyTier(entries, tier) {
  return (entries || []).map((entry) => ({
    ...entry,
    riskTier: tier,
    riskScore: RISK_SCORE_BY_TIER[tier] !== undefined
      ? RISK_SCORE_BY_TIER[tier]
      : Number(entry.riskScore) || 0,
  }));
}

module.exports = {
  SCHEMA_VERSION,
  EVM_ADDRESS_RE,
  TIER_BLACK,
  TIER_GRAY,
  TIER_UNKNOWN,
  RISK_SCORE_BY_TIER,
  normalizeAddress,
  normalizeEntry,
  sanitizeEntries,
  mergeEntries,
  buildListFile,
  buildMasterFile,
  applyTier,
};
