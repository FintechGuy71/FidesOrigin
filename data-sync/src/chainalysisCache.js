'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isAddress, ZeroAddress } = require('ethers');
const { SOURCE_AUTHORITY } = require('./riskGrading');

const defaultFile = path.join(__dirname, '../cache/chainalysis-sanctions.json');
const MAX_AGE_MS = 48 * 60 * 60 * 1000;

function readCache(file = defaultFile) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  if (data?.source !== 'Chainalysis' || data.complete !== true ||
      !Array.isArray(data.results) || !data.results.length ||
      Object.keys(data).some(k => !['source', 'complete', 'fetchedAt', 'results'].includes(k))) {
    return { status: 'invalid' };
  }
  // Actions 恢复文件时可能刷新 mtime，只从批次的原始筛查时间计算。
  const { fetchedAt } = data;
  const timestamp = typeof fetchedAt === 'string' ? Date.parse(fetchedAt) : NaN;
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== fetchedAt) {
    return { status: 'invalid' };
  }
  const age = Date.now() - timestamp;
  if (age < 0) return { status: 'future', fetchedAt };
  if (age > MAX_AGE_MS) return { status: 'stale', fetchedAt };

  // 一条未完成、歧义或重复的查询就使整批失效，不能只挑成功部分。
  const seen = new Set();
  const addresses = new Set();
  for (const row of data.results) {
    if (typeof row?.isSanctioned !== 'boolean' || typeof row.address !== 'string' ||
        Object.keys(row).length !== 2 || !row.address.startsWith('0x') ||
        !isAddress(row.address) || row.address === ZeroAddress) {
      return { status: 'invalid' };
    }
    const address = row.address.toLowerCase();
    if (seen.has(address)) return { status: 'invalid' };
    seen.add(address);
    if (row.isSanctioned) addresses.add(address);
  }
  return {
    status: 'ok', fetchedAt, screened: data.results.length,
    positive: addresses.size, addresses,
  };
}

function corroborate(sanctionSources, file) {
  const { addresses, ...summary } = readCache(file);
  const matches = [];
  if (addresses) {
    for (const { address, riskScore, provenance } of sanctionSources.flat()) {
      if (provenance?.category !== 'sanction' || provenance.degraded !== false ||
          provenance.lowConfidence || !['official', 'aggregator'].includes(provenance.authority)) {
        continue;
      }
      if (!addresses.delete(address)) continue;
      matches.push({
        address, riskScore, source: 'Chainalysis', reason: 'Chainalysis screening',
        provenance: { fetchedAt: summary.fetchedAt, authority: SOURCE_AUTHORITY.Chainalysis },
      });
    }
    if (!matches.length) summary.status = 'no-match';
  }
  summary.matched = matches.length;
  return { matches, summary };
}

// 昨日合并库和静态文件不能替本轮筛查提供归因。旧版 reasons 没有逐源映射，
// 混合记录只保留能独立归属的来源和时间，标签由 mergeData 重新生成。
function withoutChainalysis(records) {
  return records.flatMap(record => {
    const sources = record.sources?.length ? record.sources : [record.source];
    if (!sources.includes('Chainalysis')) return [record];
    const remaining = sources.filter(source => source !== 'Chainalysis');
    if (!remaining.length) return [];
    const evidence = record.provenance?.sources?.filter(item => remaining.includes(item.source));
    return [{
      address: record.address,
      riskScore: record.riskScore,
      sources: remaining,
      provenance: { fetchedAt: evidence?.[0]?.fetchedAt, sources: evidence },
    }];
  });
}

module.exports = { corroborate, withoutChainalysis };

// 离线诊断只报告批次状态和计数，不输出地址、不读取凭证、不更新文件。
if (require.main === module) {
  const { addresses, ...summary } = readCache(process.argv[2]);
  console.log(JSON.stringify(summary));
  if (!addresses) process.exitCode = 1;
}
