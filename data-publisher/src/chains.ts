/**
 * Chain identity — single source of truth for chain-name <-> chain-id mapping.
 *
 * [Audit 2026-12-07 #12 P1] The publisher used a hard-coded 9-entry map that
 * missed 84532/421614/11155420/43114/250/25/534352/314/1101 … For any CHAIN_ID
 * outside that map the queue gate rejected EVERY message with the misleading
 * "does not match configured chain undefined", so the queue -> chain path was
 * completely dead on those deployments.
 *
 * Both the gate and every produced message now derive the chain name from
 * config.publisher.chainId through this table, so there is exactly one place
 * that maps a chain id to a name.
 */

/** Canonical chain name per chain id (used for messages we publish). */
export const CHAIN_NAME_BY_ID: Record<number, string> = {
  1: 'ethereum',
  10: 'optimism',
  25: 'cronos',
  30: 'rootstock',
  56: 'bsc',
  100: 'gnosis',
  137: 'polygon',
  250: 'fantom',
  314: 'filecoin',
  324: 'zksync',
  1101: 'polygon-zkevm',
  1284: 'moonbeam',
  5000: 'mantle',
  8453: 'base',
  17000: 'holesky',
  34443: 'mode',
  42161: 'arbitrum',
  42220: 'celo',
  43114: 'avalanche',
  59144: 'linea',
  84532: 'base-sepolia',
  421614: 'arbitrum-sepolia',
  11155111: 'sepolia',
  11155420: 'optimism-sepolia',
  534352: 'scroll',
};

/**
 * Accepted aliases per chain id. A message may legitimately use a different
 * spelling than our canonical name ("mainnet" vs "ethereum", "avalanche-c-chain"
 * vs "avalanche"); the gate compares chain ids, not raw strings.
 */
const CHAIN_ALIASES: Record<number, string[]> = {
  1: ['ethereum', 'mainnet', 'homestead', 'eth'],
  10: ['optimism', 'optimism-mainnet', 'op-mainnet'],
  25: ['cronos'],
  30: ['rootstock', 'rsk'],
  56: ['bsc', 'bnb', 'bnb-smart-chain', 'binance-smart-chain'],
  100: ['gnosis', 'xdai'],
  137: ['polygon', 'matic', 'polygon-mainnet'],
  250: ['fantom', 'ftm'],
  314: ['filecoin'],
  324: ['zksync', 'zksync-era'],
  1101: ['polygon-zkevm', 'polygon-zkevm-mainnet', 'zkevm'],
  1284: ['moonbeam'],
  5000: ['mantle'],
  8453: ['base', 'base-mainnet'],
  17000: ['holesky'],
  34443: ['mode', 'mode-mainnet'],
  42161: ['arbitrum', 'arbitrum-one', 'arbitrum-mainnet'],
  42220: ['celo'],
  43114: ['avalanche', 'avax', 'avalanche-c-chain'],
  59144: ['linea'],
  84532: ['base-sepolia'],
  421614: ['arbitrum-sepolia'],
  11155111: ['sepolia'],
  11155420: ['optimism-sepolia'],
  534352: ['scroll', 'scroll-sepolia'],
};

const CHAIN_ID_BY_NAME: Record<string, number> = (() => {
  const table: Record<string, number> = {};
  for (const [chainId, names] of Object.entries(CHAIN_ALIASES)) {
    const numericId = Number(chainId);
    for (const name of names) table[name] = numericId;
  }
  return table;
})();

/** Canonical chain name for a chain id, or undefined when the id is unknown. */
export function chainIdToName(chainId: number): string | undefined {
  return CHAIN_NAME_BY_ID[chainId];
}

/**
 * Chain id for a chain name (alias aware). Returns undefined for names this
 * build does not know — callers must then treat the name as "unverifiable"
 * instead of treating it as a mismatch.
 */
export function chainNameToId(name: string): number | undefined {
  if (typeof name !== 'string') return undefined;
  const key = name.trim().toLowerCase();
  if (!key) return undefined;
  return CHAIN_ID_BY_NAME[key];
}

/**
 * Chain name used for messages this publisher produces. Unknown chain ids get
 * a deterministic synthetic name so the message still carries the real chain.
 */
export function resolveChainName(chainId: number): string {
  return CHAIN_NAME_BY_ID[chainId] ?? `chain-${chainId}`;
}
