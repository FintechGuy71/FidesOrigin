/**
 * 扩展聚合风险数据（cache/aggregated-risk-data.json -> cache/risk-database.json）
 *
 * [FIX 2026-12-08 P1] 原实现往风险库里塞了 5 条伪造/占位地址：
 *   0x1e2c4c43f19e2a3c4d5e6f7a8b9c0d1e2f3a4b5   (39 hex, 连续模式, 无对应实体)
 *   0x2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a   (39 hex)
 *   0x3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2   (39 hex)
 *   0x0000000000000000000000000000000000000001   (MEV Bot 占位)
 *   0x0000000000000000000000000000000000000002   (MEV Bot 占位)
 * 其中 3 条还被标成 BLACKLIST/100（可上链）—— 用伪造地址拉黑无辜地址。
 * 现改为：扩展内容统一取自规范地址表（src/adapters/canonicalAddresses.js），
 * 并在写盘前校验地址格式（畸形地址直接报错，不入库）。
 */

const fs = require('fs');
const path = require('path');

const {
  CANONICAL_SANCTIONED_ADDRESSES,
  assertValidAddress,
} = require('../src/adapters/canonicalAddresses');

// [FIX 2026-12-09 P3] 原子写：避免崩溃把基线 JSON 截断
const { writeJsonAtomic } = require('../src/utils/atomicWrite');

// 读取现有聚合数据
const aggFile = path.join(__dirname, '../cache/aggregated-risk-data.json');
const existing = fs.existsSync(aggFile) ? JSON.parse(fs.readFileSync(aggFile, 'utf8')) : [];

// 扩展更多已知风险地址 —— 全部来自规范地址表（单一权威来源）
const additionalAddresses = CANONICAL_SANCTIONED_ADDRESSES.map((entry) => ({
  address: entry.address,
  source: 'OFAC_SDN',
  category: entry.category || 'BLACKLIST',
  riskScore: Number.isFinite(entry.riskScore) ? entry.riskScore : 100,
  reason: entry.entity,
  tags: entry.tags || ['OFAC', 'SDN', 'Sanctioned'],
  sources: ['OFAC_SDN'],
}));

const all = [...existing];
const seen = new Set(existing.map(a => a.address?.toLowerCase()));

for (const item of additionalAddresses) {
  // [FIX] 畸形地址直接失败：既不静默丢行，也不入库
  assertValidAddress(item.address, 'expand-library address');
  const key = item.address.toLowerCase();
  if (!seen.has(key)) {
    all.push({
      address: key,
      source: 'Community_Curated',
      category: item.category,
      riskScore: item.riskScore,
      reason: item.reason,
      tags: item.tags,
      sources: ['OFAC_SDN'],
    });
    seen.add(key);
  }
}

// 写盘失败必须显式报错
const cacheDir = path.dirname(aggFile);
if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });

try {
  writeJsonAtomic(aggFile, all);
} catch (error) {
  console.error('写入 ' + aggFile + ' 失败: ' + error.message);
  process.exit(1);
}

const dailyFile = path.join(__dirname, '../cache/risk-database.json');
const dailyFormat = all.map(a => ({
  address: a.address,
  source: a.sources?.join(',') || a.source,
  riskScore: a.riskScore,
  tier: a.category === 'BLACKLIST' ? 3 : a.category === 'GRAYLIST' ? 2 : 0,
  reason: a.reason,
}));
try {
  writeJsonAtomic(dailyFile, dailyFormat);
} catch (error) {
  console.error('写入 ' + dailyFile + ' 失败: ' + error.message);
  process.exit(1);
}

console.log('Expanded to ' + all.length + ' addresses');
