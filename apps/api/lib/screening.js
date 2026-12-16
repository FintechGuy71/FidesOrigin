const { validDecision } = require('./decision');
const { isValidEthereumAddress, isValidChainId, resolveChain } = require('../api/_lib/utils');

// Default Sepolia applies only to the legacy lookup. A transfer must never
// silently inherit a network or lose its asset in a proxy hop.
function screeningContext(input) {
  const { asset, operation, chain, chainId } = input || {};
  if ((chain !== undefined && (typeof chain !== 'string' || !chain.trim())) ||
      (chainId !== undefined && !isValidChainId(chainId))) {
    return { error: 'INVALID_CHAIN_ID', message: 'Expected one chain' };
  }
  const resolved = resolveChain({ chain, chainId });
  if (resolved.error) return resolved;
  if (operation !== undefined && !['screen', 'transfer'].includes(operation)) {
    return { error: 'INVALID_OPERATION', message: 'Expected screen or transfer' };
  }
  if (asset !== undefined && asset !== 'native' &&
      (typeof asset !== 'string' || !isValidEthereumAddress(asset))) {
    return { error: 'INVALID_ASSET', message: 'Expected native or an EVM asset address' };
  }
  if (operation === 'transfer' && (!asset || (!chain?.trim() && !String(chainId ?? '').trim()))) {
    return { error: 'MISSING_CONTEXT', message: 'Transfer screening requires a chain and asset' };
  }
  const fields = {
    ...(operation !== undefined ? { operation } : {}),
    ...(asset !== undefined ? { asset: asset.toLowerCase() } : {}),
  };
  return { ...resolved, fields, query: new URLSearchParams({ chain: resolved.chain, ...fields }).toString() };
}

function completeNoMatch(s, data) {
  const now = Date.now();
  const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0+$/i.test(value);
  return s.operation === 'screen' && s.quality === 'valid' && s.list_status === 'no_match' &&
    s.degraded === false && !data.error_code && Number.isFinite(data.risk_score) &&
    data.risk_score >= 0 && data.risk_score < 80 && s.registry_flag === false && s.community_listed === false &&
    Array.isArray(s.sources) && !s.sources.length && Array.isArray(s.reason_codes) && !s.reason_codes.length &&
    Array.isArray(s.covered_sources) && s.covered_sources.length > 0 &&
    ['ofac', 'hmt', 'openSanctions'].every(name => s.covered_sources.includes(name)) &&
    s.covered_sources.every(source => typeof source === 'string' && source.length > 0) &&
    [s.policy_version, s.data_version].every(value => typeof value === 'string' && value.length > 0) &&
    typeof s.evidence_at === 'string' && typeof s.expires_at === 'string' &&
    Date.parse(s.evidence_at) <= now && now < Date.parse(s.expires_at) &&
    Number.isSafeInteger(s.block_number) && s.block_number > 0 && hash(s.block_hash) && hash(s.root);
}

// During a rolling deployment the previous backend can answer unscoped reads.
// Require the echoed scope for any request that depends on the new protocol.
function matchesScope(data, address, context) {
  if (typeof data?.address !== 'string' || data.address.toLowerCase() !== address.toLowerCase() ||
      (data.chain !== undefined && data.chain !== context.chain)) return false;
  const s = data.screening;
  if (s === undefined) return Object.keys(context.fields).length === 0;
  if (!validDecision(s, data.risk_score)) return false;
  return data.chain === context.chain && s?.chain === context.chain &&
    (s.address === undefined || (typeof s.address === 'string' && s.address.toLowerCase() === address.toLowerCase())) &&
    s.operation === (context.fields.operation ?? 'screen') &&
    (s.asset === null ? context.fields.asset === undefined :
      typeof s.asset === 'string' && s.asset.toLowerCase() === context.fields.asset) &&
    s.transaction_authorized === false &&
    ['match', 'no_match', 'unknown'].includes(s.list_status) &&
    ['valid', 'stale', 'conflict', 'unavailable'].includes(s.quality) &&
    ['block', 'review', 'allow'].includes(s.action) &&
    (s.action !== 'allow' || completeNoMatch(s, data));
}

module.exports = { screeningContext, matchesScope };
