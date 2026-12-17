const { matchesScope } = require('./decision');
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

module.exports = { screeningContext, matchesScope };
