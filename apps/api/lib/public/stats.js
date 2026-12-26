// GET /v1/public/stats — 公开只读聚合统计（官网首页指标带数据源）
//
// 面向 fidesorigin.com 构建期 fetch（scripts/fetch-metrics.mjs）与前端直读。
// 防护组合与 public/risk-check 一致：CORS 白名单（withMiddleware）
//   + 全局 60/min/IP 限流 + 本端点 20/min/IP 更严限流 + 强制 GET-only。
// 只读代理到后端 /api/v1/public/stats（聚合计数，无任何地址级明细）。
const { proxyToBackend } = require('../../api/_lib/proxy');
const { aggregateCache, sendAggregate } = require('./aggregate-cache');
const { checkRateLimit } = require('../../api/_middleware/rateLimit');
const { withMiddleware, sendError, SCOPE } = require('../../api/_lib/utils');

// 端点级配额：20 req/min/IP（独立计数桶）
const PUBLIC_LIMIT = { max: 20, window: 60, prefix: 'ratelimit:public-stats' };

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function instant(value) {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value) || !Number.isFinite(Date.parse(value))
      // Date.parse normalizes invalid days such as February 30. Check the local calendar fields too.
      || !new Date(value.slice(0, 19) + 'Z').toISOString().startsWith(value.slice(0, 19))) {
    throw new Error('Invalid statistics timestamp');
  }
  return Date.parse(value);
}

// v1 included the frozen archive in the total. Validate v2 before caching
// and explicitly select public fields at each level.
function publicStatistics(data) {
  if (data?.methodology !== 'sepolia-attributed-v2') throw new Error('Unexpected statistics methodology');
  const { ofac, uksl, opensanctions, scam_sniffer } = data.sources ?? {};
  const sources = { ofac, uksl, opensanctions, scam_sniffer };
  const { source, status, address_count, updated_at, checked_at, sha256 } = data.archive ?? {};
  if (source !== 'scam_sniffer' || status !== 'historical' || !Number.isSafeInteger(address_count) || address_count < 1
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('Invalid archive attribution');
  }
  const archive = { source, status, address_count, updated_at, checked_at, sha256 };
  const { evidence_at, expires_at, generated_at } = data;
  const generated = instant(generated_at);
  const evidence = instant(evidence_at);
  const checked = checked_at === null ? null : instant(checked_at);
  if (evidence > generated || instant(expires_at) <= evidence || instant(updated_at) > (checked ?? evidence)
      || (checked !== null && checked > evidence)) {
    throw new Error('Inconsistent statistics timestamps');
  }
  const counts = {
    risk_addresses_total: data.risk_addresses_total,
    risk_addresses_high: data.risk_addresses_high,
    sanctions_addresses: data.sanctions_addresses,
    phishing_addresses: data.phishing_addresses,
    overlap_addresses: data.overlap_addresses,
    monitored_transactions: data.monitored_transactions,
    blocked_today: data.blocked_today,
  };
  if (![...Object.values(counts), ...Object.values(sources)].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Invalid statistics counts');
  }
  const { sanctions_addresses: sanctions } = counts;
  if (Math.max(ofac, uksl, opensanctions) > sanctions || sanctions > ofac + uksl + opensanctions
      || counts.phishing_addresses !== 0 || scam_sniffer !== 0 || counts.overlap_addresses !== 0
      || counts.risk_addresses_total !== sanctions
      || counts.risk_addresses_high > counts.risk_addresses_total) {
    throw new Error('Inconsistent statistics counts');
  }
  // During a rolling deployment, older v2 producers omit each extension
  // entirely. Never reconstruct the breakdown by adding overlapping sources.
  const result = { methodology: data.methodology, ...counts, sources, archive, evidence_at, expires_at, generated_at };
  const { official_list_addresses: official, review_required_addresses: review } = data;
  if (official !== undefined || review !== undefined) {
    if (!Number.isSafeInteger(official) || official < 0 || official > ofac + uksl
        || !Number.isSafeInteger(review) || review < 0
        || official + review !== counts.risk_addresses_total) {
      throw new Error('Inconsistent statistics attribution');
    }
    Object.assign(result, { official_list_addresses: official, review_required_addresses: review });
  }
  const { data_version, block_number, root } = data;
  if (data_version !== undefined || block_number !== undefined || root !== undefined) {
    if (typeof data_version !== 'string' || !/^[a-f0-9]{64}$/.test(data_version) || /^0+$/.test(data_version)
        || !Number.isSafeInteger(block_number) || block_number <= 0
        || typeof root !== 'string' || !/^0x[a-fA-F0-9]{64}$/.test(root) || /^0x0+$/.test(root)) {
      throw new Error('Invalid statistics release identity');
    }
    Object.assign(result, { data_version, block_number, root });
  }
  return result;
}

// Only relay an intersection computed by the backend from the same two
// verified sets. Independent cached versions can briefly disagree on rotation.
async function riskUnion(base, union) {
  if (!union || !base.data_version || union.methodology !== 'evm-address-union-v1') return null;
  const { methodology, screening, total, issuer_addresses, issuer_labels, overlap,
    issuer_root, issuer_block, issuer_generated_at, expires_at } = union;
  if (![screening, total, issuer_addresses, issuer_labels, overlap].every(n => Number.isSafeInteger(n) && n >= 0)
      || screening !== base.risk_addresses_total || overlap > Math.min(screening, issuer_addresses)
      || total !== screening + issuer_addresses - overlap) return null;
  try {
    const manifest = await require('./intelligence').readIssuerManifest();
    const active = manifest?.issuer_labels;
    if (!active?.anchor || active.root !== issuer_root || active.active !== issuer_labels
        || active.addresses !== issuer_addresses || active.as_of_block !== issuer_block
        || instant(issuer_generated_at) !== instant(manifest.generated)
        || instant(base.evidence_at) > Date.now() || instant(expires_at) <= Date.now()
        || instant(expires_at) !== Math.min(instant(active.expires_at),
          instant(active.anchor.valid_until), instant(base.expires_at))) return null;
    return { methodology, screening, total, issuer_addresses, issuer_labels, overlap,
      issuer_root, issuer_block, issuer_generated_at, expires_at };
  } catch {
    return null;
  }
}

const readStats = aggregateCache(async () => {
  // A 28s cold start used to interrupt the first request. Keep the 51s total budget.
  const response = await proxyToBackend('/api/v1/public/stats?methodology=sepolia-attributed-v2', {
    headers: { 'X-FidesOrigin-Risk-Union': 'evm-v1' },
    timeoutMs: 35000,
    retries: 1,
    retryDelayMs: 1000,
    retryTimeoutMs: 15000,
  });
  if (!response.ok) {
    throw Object.assign(new Error('Statistics unavailable'), { status: response.status });
  }
  if (response.status !== 200) throw new Error('Unexpected statistics status');
  const upstream = await response.json().catch(() => null);
  const stats = publicStatistics(upstream);
  const combined = await riskUnion(stats, upstream.risk_union);
  return combined ? { ...stats, risk_union: combined } : stats;
});

async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'BAD_REQUEST', 'Method not allowed');
  }

  if (!(await checkRateLimit(req, res, PUBLIC_LIMIT))) return;

  try {
    const result = await readStats();
    const union = result.value.risk_union;
    if (!union) return sendAggregate(res, result);
    const remaining = Math.min(result.expiresAt, Date.parse(union.expires_at)) - Date.now();
    const ttl = Math.max(0, Math.floor(remaining / 1000));
    res.setHeader('Cache-Control', 'public, max-age=' + ttl);
    res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=' + ttl);
    if (remaining > 0) return res.status(200).json(result.value);
    return res.status(200).json(publicStatistics(result.value));
  } catch (error) {
    res.setHeader('Cache-Control', 'no-store');
    if (Number.isInteger(error.status) && error.status >= 400 && error.status < 600) {
      return sendError(res, error.status, 'PUBLIC_STATS_FAILED', 'Statistics unavailable');
    }
    console.error('[public/stats] Proxy error:', error.message);
    return sendError(res, 502, 'PROXY_ERROR', 'Backend unavailable');
  }
}

module.exports = withMiddleware(handler, SCOPE.PUBLIC);
