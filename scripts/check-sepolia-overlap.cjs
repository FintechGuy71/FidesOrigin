'use strict';

// Compare only the two public proposals recorded in finding 89. No signer.
const { requireDep } = require('./lib/deps');
const { Interface, keccak256 } = requireDep('ethers');
const diamond = '0xdf36a8b16f064308eede21a740fac4e87b724f0e';
const transactions = [
  '0x43a47eaaefca593348baa31ad3a97849777e065a31ad72e28b5a9feece24787a',
  '0x89c9c756dffbc6e7bc6766e777c1ac262fbd72b83b6dc9ab065045a0d3bfcd45',
];
const abi = new Interface([
  'event DiamondCutProposed(bytes32 indexed proposalHash, uint256 executeAfter)',
  'function proposeDiamondCut((address facetAddress,uint8 action,bytes4[] functionSelectors)[],address,bytes)',
  'function diamondCutProposals(bytes32) view returns (uint256 executeAfter,uint8 status)',
]);

async function rpc(method, params = []) {
  const res = await fetch('https://ethereum-sepolia-rpc.publicnode.com', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`${method} HTTP ${res.status}`);
  const payload = await res.json();
  if (payload.error || payload.result == null) throw new Error(`${method} failed`);
  return payload.result;
}

async function inspect(txHash, block, read) {
  const [tx, receipt] = await Promise.all([
    read('eth_getTransactionByHash', [txHash]),
    read('eth_getTransactionReceipt', [txHash]),
  ]);
  if (tx.hash !== txHash || receipt.transactionHash !== txHash || tx.to?.toLowerCase() !== diamond
    || Number(receipt.status) !== 1 || tx.blockHash !== receipt.blockHash || BigInt(receipt.blockNumber) > BigInt(block)) {
    throw new Error('Unexpected proposal receipt');
  }
  const [cuts] = abi.decodeFunctionData('proposeDiamondCut', tx.input);
  const hash = keccak256('0x' + tx.input.slice(10));
  const event = receipt.logs.filter(log => log.address.toLowerCase() === diamond)
    .map(log => abi.parseLog(log)).find(log => log?.name === 'DiamondCutProposed' && log.args.proposalHash === hash);
  if (!event) throw new Error('Input does not match the proposal event');
  const data = abi.encodeFunctionData('diamondCutProposals', [hash]);
  const response = await read('eth_call', [{ to: diamond, data }, block]);
  const [after, status] = abi.decodeFunctionResult('diamondCutProposals', response);
  if (status > 1n || (after !== 0n && after !== event.args.executeAfter)) {
    throw new Error('Unexpected proposal state');
  }
  const selectors = new Set(cuts.flatMap(cut => [...cut.functionSelectors]));
  if (!selectors.size) throw new Error('No selectors in proposal');
  return {
    txHash, hash, selectors,
    state: after === 0n ? 'absent' : status === 1n ? 'cancelled' : 'pending',
    unlockUTC: new Date(Number(event.args.executeAfter) * 1000).toISOString(),
  };
}

function compare(a, b) {
  const overlap = [...a.selectors].filter(selector => b.selectors.has(selector)).length;
  const conflict = overlap > 0 && a.hash !== b.hash && a.state === 'pending' && b.state === 'pending';
  return { overlap, conflict };
}

async function check(read = rpc) {
  if (Number(await read('eth_chainId')) !== 11155111) throw new Error('Expected Sepolia');
  const block = await read('eth_blockNumber');
  const proposals = await Promise.all(transactions.map(hash => inspect(hash, block, read)));
  return {
    block: Number(block),
    ...compare(...proposals),
    proposals: proposals.map(({ selectors, ...rest }) => ({ ...rest, count: selectors.size })),
  };
}

if (require.main === module) {
  check().then(report => {
    console.log(JSON.stringify(report, null, 2));
    if (report.conflict) process.exitCode = 2;
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { check, compare };
