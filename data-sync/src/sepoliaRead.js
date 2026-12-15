'use strict';

// A missing/pruned RPC response can move to a third reader. A validation failure
// must propagate, even if another node might report a more favourable result.
const { setTimeout: sleep } = require('node:timers/promises');
const nodes = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://sepolia.gateway.tenderly.co',
  'https://sepolia.drpc.org',
];
const methods = new Set([
  'eth_chainId',
  'eth_blockNumber',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
  'eth_getBlockByNumber',
  'eth_getCode',
  'eth_getStorageAt',
  'eth_getProof',
  'eth_call',
  'eth_getBalance',
  'eth_getTransactionCount',
  'eth_simulateV1',
]);
class Unavailable extends Error {}

async function readOnly(url, method, params = [], { pendingReceipt = false } = {}) {
  if (!methods.has(method) || !nodes.includes(url))
    throw Error('Expected a read-only Sepolia request');
  for (let attempt = 0; attempt < 3; attempt++) {
    let payload;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) payload = await response.json();
    } catch {
      /* timeout or unavailable endpoint */
    }
    if (payload?.error && /revert/i.test(payload.error.message ?? '')) {
      throw Error('Sepolia call reverted');
    }
    if (
      pendingReceipt &&
      method === 'eth_getTransactionReceipt' &&
      payload?.result === null &&
      !payload.error &&
      payload.id === 1
    )
      return null;
    if (payload?.result != null && !payload.error) return payload.result;
    if (/pruned|history unavailable/i.test(payload?.error?.message ?? '')) break;
    if (attempt < 2) await sleep(1200);
  }
  throw new Unavailable('Public node did not return ' + method);
}

async function readPair(operation) {
  const settled = await Promise.all(
    nodes.slice(0, 2).map(async (url) => {
      try {
        return { value: await operation(url) };
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        return { error };
      }
    })
  );
  const results = settled.filter((item) => !item.error).map((item) => item.value);
  if (!results.length) throw settled[0].error;
  if (results.length === 1) results.push(await operation(nodes[2]));
  return results;
}

module.exports = { readPair, readOnly, Unavailable };
