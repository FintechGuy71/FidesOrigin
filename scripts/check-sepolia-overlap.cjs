'use strict';

// Compare only the two public proposals recorded in finding 89. No signer.
const { requireDep } = require('./lib/deps');
const { Interface, keccak256 } = requireDep('ethers');
const { diamond, proposals: recorded, getter, proposalState, onHold } = require('../apps/contracts/scripts/lib/sepolia-overlap.cjs');
const abi = new Interface([
  'event DiamondCutProposed(bytes32 indexed proposalHash, uint256 executeAfter)',
  'function proposeDiamondCut((address facetAddress,uint8 action,bytes4[] functionSelectors)[],address,bytes)',
  getter,
]);

const { readPair, readOnly } = require('../data-sync/src/sepoliaRead');
const assert = require('node:assert/strict');

async function inspect({ txHash, hash: expected }, block, read) {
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
  if (hash !== expected) throw new Error('Recorded proposal hash mismatch');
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
    state: proposalState(after, status),
    unlockUTC: new Date(Number(event.args.executeAfter) * 1000).toISOString(),
  };
}

function compare(a, b) {
  const overlap = [...a.selectors].filter(selector => b.selectors.has(selector)).length;
  const conflict = overlap > 0 && a.hash !== b.hash && a.state === 'pending' && b.state === 'pending';
  return { overlap, conflict };
}

async function checkAt(read, at) {
  if (Number(await read('eth_chainId')) !== 11155111) throw new Error('Expected Sepolia');
  const block = at ?? await read('eth_blockNumber');
  const proposals = await Promise.all(recorded.map(entry => inspect(entry, block, read)));
  return {
    block: Number(block),
    ...compare(...proposals),
    hold: onHold(proposals.map(p => p.state)),
    proposals: proposals.map(({ selectors, ...rest }) => ({ ...rest, count: selectors.size })),
  };
}

async function check(read) {
  if (read) return checkAt(read);
  const tips = await readPair(url => readOnly(url, 'eth_getBlockByNumber', ['finalized', false]));
  const number = '0x' + Math.min(...tips.map(b => Number(b.number))).toString(16);
  const [a, b] = await readPair(async url => {
    const rpc = (method, params) => readOnly(url, method, params);
    const tip = await rpc('eth_getBlockByNumber', ['finalized', false]);
    assert.ok(BigInt(tip.number) >= BigInt(number), 'Node not finalized yet');
    const block = await rpc('eth_getBlockByNumber', [number, false]);
    assert.equal(BigInt(block.number), BigInt(number));
    assert.match(block.hash, /^0x[0-9a-f]{64}$/);
    return { blockHash: block.hash, ...await checkAt(rpc, number) };
  });
  assert.deepEqual(a, b, 'Sepolia proposal readers disagree');
  return a;
}

if (require.main === module) {
  check().then(report => {
    console.log(JSON.stringify(report, null, 2));
    if (report.hold) process.exitCode = 2;
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { check, compare };
