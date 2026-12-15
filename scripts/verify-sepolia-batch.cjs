'use strict';

// Read an existing type-2 RiskRegistry batch. No wallet, signing or broadcast.
const assert = require('node:assert/strict');
const { Interface, Transaction } = require('./lib/deps').requireDep('ethers');
const { RiskRegistry } = require('../packages/config/deployments.json').networks.sepolia.current;
const abi = new Interface([
  'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
  'event RiskProfileUpdated(address indexed account,uint256 score,uint8 tier,bool sanctioned)',
  'event BatchUpdateCompleted(uint256 count,uint256 gasUsed)',
  'event BatchUpdateSkipped(uint256 indexed index,address addr,string reason)',
]);
const tiers = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

async function post(url, body) {
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Read failed (HTTP ${response.status})`);
  return response.json();
}

const { readPair, readOnly } = require('../data-sync/src/sepoliaRead');

async function indexedUpdates(ids) {
  // AddressTagged creates rows in the same entity. Select only RiskProfileUpdated log IDs.
  const { data, errors } = await post('https://api.studio.thegraph.com/query/1749664/fidesorigin-sepolia/version/latest', {
    query: `query Batch($ids: [ID!]!) {
      _meta { block { number } hasIndexingErrors }
      riskProfileUpdates(first: 1000, where: { id_in: $ids }) {
        id account riskScore tier blockNumber transactionHash
      }
    }`,
    variables: { ids },
  });
  if (errors?.length || !data) throw new Error('Subgraph batch query failed');
  return data;
}

function verifyReceipt(hash, tx, receipt, block, finalized) {
  assert.equal(Number(tx.chainId), 11155111, 'Wrong chain');
  assert.equal(Number(tx.type), 2, 'Expected EIP-1559 batch');
  assert.equal(tx.to.toLowerCase(), RiskRegistry.toLowerCase(), 'Unexpected registry');
  assert.equal(BigInt(tx.value), 0n, 'Unexpected transfer');
  const signed = Transaction.from({
    type: 2, chainId: 11155111, to: tx.to, nonce: Number(tx.nonce), data: tx.input,
    gasLimit: tx.gas, maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    value: 0n, accessList: tx.accessList, signature: { r: tx.r, s: tx.s, yParity: Number(tx.yParity ?? tx.v) },
  });
  assert.equal(signed.hash, hash, 'Transaction hash mismatch');
  assert.equal(signed.from.toLowerCase(), tx.from.toLowerCase(), 'Signature mismatch');
  assert.equal(tx.hash, hash);
  assert.equal(receipt.transactionHash, hash);
  assert.equal(receipt.to.toLowerCase(), tx.to.toLowerCase());
  assert.equal(receipt.from.toLowerCase(), tx.from.toLowerCase());
  assert.equal(Number(receipt.status), 1, 'Transaction reverted');
  assert.equal(block.hash, tx.blockHash);
  assert.equal(receipt.blockHash, block.hash);
  assert.equal(receipt.blockNumber, block.number);
  assert.equal(tx.blockNumber, block.number);
  assert.equal(block.transactions[Number(receipt.transactionIndex)], hash);
  assert.ok(BigInt(block.number) <= BigInt(finalized.number), 'Not finalized yet');

  const [accounts, scores, levels, flags] = abi.decodeFunctionData('batchUpdateRiskProfiles', tx.input);
  const events = receipt.logs.filter(log => log.address.toLowerCase() === tx.to.toLowerCase())
    .map(log => ({ log, event: abi.parseLog(log) }));
  const done = events.filter(item => item.event?.name === 'BatchUpdateCompleted');
  const updates = events.filter(item => item.event?.name === 'RiskProfileUpdated');
  assert.equal(done.length, 1);
  assert.ok(accounts.length > 0 && Number(done[0].event.args.count) === accounts.length, 'Incomplete batch');
  assert.ok(!events.some(item => item.event?.name === 'BatchUpdateSkipped'), 'Skipped update');
  assert.equal(updates.length, accounts.length);
  return updates.map(({ log, event }, i) => {
    assert.equal(log.transactionHash, hash);
    assert.equal(log.blockHash, block.hash);
    assert.equal(log.removed, false);
    assert.deepEqual(Array.from(event.args), [accounts[i], scores[i], levels[i], flags[i]], 'Event and input differ');
    return { id: `${hash}-${BigInt(log.logIndex)}`, account: accounts[i].toLowerCase(),
      riskScore: String(scores[i]), tier: tiers[Number(levels[i])], blockNumber: String(BigInt(block.number)), transactionHash: hash };
  });
}

function verifyIndex(expected, data) {
  const meta = data._meta;
  assert.equal(meta.hasIndexingErrors, false, 'Indexing error');
  assert.ok(meta.block.number >= Number(expected[0].blockNumber), 'Subgraph behind receipt');
  const rows = new Map(data.riskProfileUpdates.map(r => [r.id, r]));
  assert.equal(data.riskProfileUpdates.length, expected.length, 'Unexpected indexed row count');
  assert.equal(rows.size, expected.length, 'Duplicate indexed update');
  assert.equal(new Set(expected.map(r => r.id)).size, expected.length, 'Duplicate log index');
  for (const row of expected) assert.deepEqual(rows.get(row.id), row, 'Indexed record differs from receipt');
}

async function readBatch(hash, read) {
  assert.equal(Number(await read('eth_chainId', [])), 11155111, 'Expected Sepolia RPC');
  const [tx, receipt, finalized] = await Promise.all([
    read('eth_getTransactionByHash', [hash]), read('eth_getTransactionReceipt', [hash]),
    read('eth_getBlockByNumber', ['finalized', false]),
  ]);
  const block = await read('eth_getBlockByNumber', [receipt.blockNumber, false]);
  const rows = verifyReceipt(hash, tx, receipt, block, finalized);
  return { rows, block, finalized };
}

async function verifyBatch(hash, read, index = indexedUpdates) {
  assert.match(hash, /^0x[0-9a-f]{64}$/, 'Pass one public transaction hash');
  const [first, second] = read
    ? [await readBatch(hash, read)]
    : await readPair(url => readBatch(hash, (method, params) => readOnly(url, method, params)));
  const { rows, block, finalized } = first;
  if (second) {
    assert.equal(block.hash, second.block.hash, 'Sepolia block mismatch');
    assert.deepEqual(rows, second.rows, 'Sepolia batch mismatch');
  }
  const data = await index(rows.map(row => row.id));
  verifyIndex(rows, data);
  return { hash, block: Number(block.number), finalized: Math.min(Number(finalized.number), Number(second?.finalized.number ?? finalized.number)), signatureVerified: true,
    updated: rows.length, indexed: data.riskProfileUpdates.length, indexHeight: data._meta.block.number };
}

if (require.main === module) {
  verifyBatch(process.argv[2] || '').then(report => console.log(JSON.stringify(report))).catch(error => {
    console.error(error.message.split('\n')[0]);
    process.exitCode = 1;
  });
}

module.exports = { verifyBatch, verifyReceipt, verifyIndex };
