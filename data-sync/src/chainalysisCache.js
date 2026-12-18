'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isAddress, ZeroAddress } = require('ethers');
const { SOURCE_AUTHORITY, isLowConfidence } = require('./riskGrading');
const { parseEvidenceJson } = require('./services/evidenceJson');

const defaultFile = path.join(__dirname, '../cache/chainalysis-sanctions.json');
const MAX_AGE_MS = 48 * 60 * 60 * 1000;
const MAX_BYTES = 16 * 1024 * 1024;

function readCache(file = defaultFile, expectedSha256, requireDigest = false) {
  let bytes;
  let data;
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size > MAX_BYTES) return { status: 'invalid' };
    if (requireDigest && (typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedSha256))) {
      return { status: 'unverified' };
    }
    bytes = fs.readFileSync(file);
    if (bytes.length !== info.size) return { status: 'invalid' };
    if (expectedSha256 && createHash('sha256').update(bytes).digest('hex') !== expectedSha256.toLowerCase()) {
      return { status: 'digest-mismatch' };
    }
    data = parseEvidenceJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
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
  const addresses = new Map();
  let positive = 0;
  for (const row of data.results) {
    if (typeof row?.isSanctioned !== 'boolean' || typeof row.address !== 'string' ||
        Object.keys(row).length !== 2 || !row.address.startsWith('0x') ||
        !isAddress(row.address) || row.address === ZeroAddress) {
      return { status: 'invalid' };
    }
    const address = row.address.toLowerCase();
    if (addresses.has(address)) return { status: 'invalid' };
    // Explicit negatives count toward coverage. Missing results never do.
    addresses.set(address, row.isSanctioned);
    if (row.isSanctioned) positive++;
  }
  return {
    status: 'ok', fetchedAt, screened: data.results.length,
    positive, addresses,
    ...(expectedSha256 ? { bytes } : {}),
  };
}

const liveSources = new Set(['OFAC_SDN_ADVANCED', 'HMT_OFSI', 'OPEN_SANCTIONS']);

function independentListings(sources) {
  const listings = new Map();
  if (!Array.isArray(sources)) return listings;
  for (const row of sources.flat()) {
    const { address, provenance, riskScore } = row ?? {};
    // The fetchers emit source, validateBatch emits sources. Require one
    // independent origin before any merged history or vendor labels enter.
    const source = row?.source ?? row?.sources?.[0];
    if (row?.sources !== undefined &&
        (!Array.isArray(row.sources) || row.sources.length !== 1 || row.sources[0] !== source)) continue;
    if (!liveSources.has(source) || provenance?.authority !== SOURCE_AUTHORITY[source] ||
        provenance.category !== 'sanction' || provenance.degraded !== false || row.degraded ||
        provenance.lowConfidence || isLowConfidence(provenance) || isLowConfidence(row) ||
        (row.tags !== undefined && (!Array.isArray(row.tags) || row.tags.includes('low_confidence'))) ||
        !Number.isSafeInteger(riskScore) || riskScore < 0 || riskScore > 100 ||
        typeof address !== 'string' || !address.startsWith('0x') || !isAddress(address) || address === ZeroAddress) continue;
    const key = address.toLowerCase();
    if (!listings.has(key)) listings.set(key, riskScore);
  }
  return listings;
}

function scopeDigest(addresses) {
  return createHash('sha256').update(JSON.stringify([...addresses].sort())).digest('hex');
}

function corroborate(sanctionSources, file, { expectedSha256 } = {}) {
  // Structure-only inspection is confined to the offline CLI on every host.
  // The caller explicitly passes null when no authorized delivery exists.
  const { addresses, bytes, ...summary } = file === null
    ? { status: 'missing' } : readCache(file, expectedSha256, true);
  const listings = independentListings(sanctionSources);
  const matches = [];
  summary.digestVerified = Boolean(bytes);
  summary.eligible = listings.size;
  summary.scopeSha256 = scopeDigest(listings.keys());
  summary.coverageComplete = false;
  if (addresses) {
    summary.documentSha256 = expectedSha256.toLowerCase();
    summary.covered = 0;
    for (const address of listings.keys()) if (addresses.has(address)) summary.covered++;
    summary.missing = listings.size - summary.covered;
    summary.extra = addresses.size - summary.covered;
    // A trusted file attests to its own batch only. Accept the entire
    // current scope or none of it, including when counts happen to match.
    if (!listings.size) summary.status = 'no-eligible';
    else if (summary.extra) summary.status = 'scope-mismatch';
    else if (summary.missing) summary.status = 'partial-coverage';
    else {
      summary.coverageComplete = true;
      for (const [address, riskScore] of listings) {
        if (addresses.get(address) !== true) continue;
        matches.push({
          address, riskScore, source: 'Chainalysis', reason: 'Chainalysis screening',
          provenance: { fetchedAt: summary.fetchedAt, authority: SOURCE_AUTHORITY.Chainalysis },
        });
      }
      if (!matches.length) summary.status = 'no-match';
    }
  }
  summary.matched = matches.length;
  summary.matchedSha256 = scopeDigest(matches.map(row => row.address));
  summary.gap = !summary.coverageComplete || !matches.length;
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

module.exports = { corroborate, withoutChainalysis, MAX_AGE_MS };

// 交接仅接受来自独立可信通道的摘要，原样保存已验证的字节和原始时间。
// 使用新目录，杜绝覆盖已有批次。正式缓存和工作流均不在此处更新。
function stageCache(file, digest, directory, ...extra) {
  if (!file || !directory || extra.length || !/^[a-f0-9]{64}$/i.test(digest)) {
    return { status: 'invalid-arguments' };
  }
  const { bytes, addresses, ...summary } = readCache(file, digest.toLowerCase());
  if (!addresses) return summary;
  const destination = path.join(directory, path.basename(defaultFile));
  const tmp = destination + '.tmp';
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    return { status: error.code === 'EEXIST' ? 'destination-exists' : 'stage-failed' };
  }
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(tmp, destination);
  } catch {
    try { fs.rmSync(tmp, { force: true }); fs.rmdirSync(directory); } catch { /* keep original error */ }
    return { status: 'stage-failed' };
  }
  return { ...summary, status: 'staged' };
}

// 默认仍只离线检查，不输出地址、不读取凭证。
if (require.main === module) {
  const { addresses, ...summary } = process.argv[2] === '--stage'
    ? stageCache(...process.argv.slice(3)) : readCache(process.argv[2]);
  console.log(JSON.stringify(summary));
  if (summary.status !== 'ok' && summary.status !== 'staged') process.exitCode = 1;
}
