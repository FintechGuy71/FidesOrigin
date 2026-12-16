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

// During a rolling deployment the previous backend can answer unscoped reads.
// Require the echoed scope for any request that depends on the new protocol.
function matchesScope(data, address, context) {
  if (typeof data?.address !== 'string' || data.address.toLowerCase() !== address.toLowerCase() ||
      (data.chain !== undefined && data.chain !== context.chain)) return false;
  const s = data.screening;
  if (s === undefined) return Object.keys(context.fields).length === 0;
  return data.chain === context.chain && s?.chain === context.chain &&
    s.operation === (context.fields.operation ?? 'screen') &&
    (s.asset === null ? context.fields.asset === undefined :
      typeof s.asset === 'string' && s.asset.toLowerCase() === context.fields.asset) &&
    s.transaction_authorized === false &&
    ['match', 'no_match', 'unknown'].includes(s.list_status) &&
    ['valid', 'stale', 'conflict', 'unavailable'].includes(s.quality) &&
    ['block', 'review', 'allow'].includes(s.action) &&
    (s.action !== 'allow' || (s.quality === 'valid' && s.list_status === 'no_match' && !data.error_code));
}

module.exports = { screeningContext, matchesScope };
