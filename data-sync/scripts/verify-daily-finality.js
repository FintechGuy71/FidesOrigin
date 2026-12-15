'use strict';

// This step receives no wallet, signer credentials, or RPC URL from the sync step.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { Interface, Transaction, getAddress, isHexString, keccak256 } = require('ethers');
const { OWNER, RISK, MERKLE } = require('../src/sepoliaPermissions');

const nodes = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://sepolia.gateway.tenderly.co',
];
const methods = new Map([
  ['profiles', '0xff7cc7f6'],
  ['delist', '0x59ccf211'],
  ['merkle', '0x8ea6716b'],
]);
function check(ok, what) {
  if (!ok) throw new Error('Sepolia verification failed: ' + what);
}

async function rpc(url, method, params) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) {
        const { result } = await response.json();
        if (result != null) return result;
      }
    } catch {
      /* read-only endpoint unavailable */
    }
    if (attempt < 2) await sleep(2500);
  }
  throw new Error('Public node did not return ' + method);
}

const events = new Interface([
  'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
  'function updateRiskProfile(address,uint8,uint8,bytes32[],bool)',
  'function updateMerkleRootFromOracle(bytes32)',
  'event RiskProfileUpdated(address indexed account,uint256 score,uint8 tier,bool sanctioned)',
  'event BatchUpdateCompleted(uint256 count,uint256 gasUsed)',
  'event BatchUpdateSkipped(uint256 indexed index,address addr,string reason)',
  'event MerkleRootUpdated(bytes32 indexed oldRoot,bytes32 indexed newRoot,uint256 timestamp,string version)',
]);

function verifyEvents(tx, receipt, kind) {
  const decoded = receipt.logs
    .filter((log) => getAddress(log.address) === getAddress(tx.to))
    .map((log) => events.parseLog(log))
    .filter(Boolean);
  const args = events.parseTransaction({ data: tx.input }).args;
  if (kind === 'merkle') {
    const roots = decoded.filter((e) => e.name === 'MerkleRootUpdated');
    check(roots.length === 1 && roots[0].args.newRoot === args[0], 'root event');
    return;
  }
  const updates = decoded.filter((e) => e.name === 'RiskProfileUpdated');
  if (kind === 'delist') {
    check(
      updates.length === 1 &&
        updates[0].args.account === args[0] &&
        updates[0].args.score === 0n &&
        updates[0].args.tier === 0n &&
        !updates[0].args.sanctioned,
      'delist event'
    );
    return;
  }
  const [accounts, scores, tiers, flags] = args;
  const done = decoded.filter((e) => e.name === 'BatchUpdateCompleted');
  check(
    done.length === 1 &&
      Number(done[0].args.count) === accounts.length &&
      !decoded.some((e) => e.name === 'BatchUpdateSkipped') &&
      updates.length === accounts.length &&
      updates.every(
        ({ args: a }, i) =>
          a.account === accounts[i] &&
          a.score === scores[i] &&
          a.tier === tiers[i] &&
          a.sanctioned === flags[i]
      ),
    'profile events'
  );
}

function verifyTransaction(row, tx, receipt, block, operator = OWNER) {
  const contract = row.kind === 'merkle' ? MERKLE : RISK;
  check(
    tx.hash === row.hash &&
      receipt.transactionHash === row.hash &&
      receipt.status === '0x1' &&
      tx.blockHash === block.hash &&
      receipt.blockHash === block.hash &&
      tx.blockNumber === block.number &&
      receipt.blockNumber === block.number &&
      tx.transactionIndex === receipt.transactionIndex &&
      block.transactions[Number(tx.transactionIndex)] === row.hash,
    'canonical block'
  );
  check(
    BigInt(tx.chainId) === 11155111n &&
      Number(tx.type) === 2 &&
      BigInt(tx.value) === 0n &&
      getAddress(tx.to) === contract &&
      getAddress(receipt.to) === contract &&
      tx.input.startsWith(methods.get(row.kind)) &&
      keccak256(tx.input) === row.dataHash &&
      tx.accessList.length === 0,
    'operation'
  );
  const signed = Transaction.from({
    type: 2,
    chainId: 11155111n,
    nonce: Number(tx.nonce),
    to: tx.to,
    value: 0n,
    data: tx.input,
    gasLimit: BigInt(tx.gas),
    maxFeePerGas: BigInt(tx.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas),
    accessList: [],
    signature: { r: tx.r, s: tx.s, yParity: Number(tx.yParity ?? tx.v) },
  });
  check(
    signed.hash === row.hash &&
      signed.from === operator &&
      getAddress(tx.from) === operator &&
      getAddress(receipt.from) === operator &&
      signed.nonce === row.nonce,
    'operator signature'
  );
  const gas = BigInt(receipt.gasUsed);
  const price = BigInt(receipt.effectiveGasPrice);
  const expected = BigInt(block.baseFeePerGas) + signed.maxPriorityFeePerGas;
  check(
    gas > 0n &&
      gas <= signed.gasLimit &&
      price === (expected < signed.maxFeePerGas ? expected : signed.maxFeePerGas) &&
      signed.maxFeePerGas * signed.gasLimit === BigInt(row.maximumWei),
    'fee'
  );
  verifyEvents(tx, receipt, row.kind);
  return {
    hash: row.hash,
    kind: row.kind,
    block: Number(block.number),
    blockHash: block.hash,
    gasUsed: Number(gas),
    feeWei: String(gas * price),
    finalized: true,
  };
}

async function verifyAll(rows, read = rpc, { timeout = 25 * 60 * 1000 } = {}) {
  if (!rows.length) return [];
  check(
    new Set(rows.map((r) => r.hash)).size === rows.length &&
      rows.every(
        (r) =>
          isHexString(r.hash, 32) &&
          isHexString(r.dataHash, 32) &&
          methods.has(r.kind) &&
          /^[1-9][0-9]*$/.test(r.maximumWei)
      ),
    'journal'
  );
  const deadline = Date.now() + timeout;
  const results = await Promise.all(
    nodes.map(async (url) => {
      check(BigInt(await read(url, 'eth_chainId', [])) === 11155111n, 'chain');
      let highest = 0;
      for (const row of rows) {
        const r = await read(url, 'eth_getTransactionReceipt', [row.hash]);
        check(
          r.status === '0x1' && r.transactionHash === row.hash && Number(r.blockNumber) > 0,
          'receipt'
        );
        highest = Math.max(highest, Number(r.blockNumber));
      }
      while (true) {
        const final = await read(url, 'eth_getBlockByNumber', ['finalized', false]);
        if (Number(final.number) >= highest) break;
        check(Date.now() < deadline, 'not finalized within the time limit, do not resubmit');
        await sleep(45000);
      }
      const verified = [];
      for (const row of rows) {
        const tx = await read(url, 'eth_getTransactionByHash', [row.hash]);
        const receipt = await read(url, 'eth_getTransactionReceipt', [row.hash]);
        check(Number(receipt.blockNumber) <= highest, 'receipt moved beyond checked height');
        const block = await read(url, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
        verified.push(verifyTransaction(row, tx, receipt, block));
      }
      return verified;
    })
  );
  check(JSON.stringify(results[0]) === JSON.stringify(results[1]), 'public nodes disagree');
  return results[0];
}

function submissions(records) {
  const rows = [];
  for (let i = 0; i < records.length; i += 2) {
    const intent = records[i],
      sent = records[i + 1];
    check(sent, 'broadcast outcome unknown, reconcile by operator and nonce');
    check(
      intent.phase === 'intent' &&
        sent.phase === 'submitted' &&
        ['kind', 'dataHash', 'attemptedAt', 'maximumWei', 'nonce'].every(
          (key) => intent[key] === sent[key]
        ),
      'journal records disagree'
    );
    rows.push(sent);
  }
  return rows;
}

async function main() {
  const logs = path.resolve(__dirname, '../logs');
  const rows = fs
    .readFileSync(path.join(logs, 'sepolia-submissions.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const verified = await verifyAll(submissions(rows));
  fs.writeFileSync(
    path.join(logs, 'sepolia-finality.json'),
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        chainId: 11155111,
        operator: OWNER,
        verified,
      },
      null,
      2
    )
  );
  const lines = ['## Sepolia finality', '', 'Finalized transactions | ' + verified.length, ''];
  for (const row of verified) {
    lines.push(
      '- ' +
        row.kind +
        ' · [' +
        row.block +
        '](https://sepolia.etherscan.io/tx/' +
        row.hash +
        ') · ' +
        row.feeWei +
        ' wei'
    );
  }
  if (!verified.length) lines.push('No transactions submitted.');
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  console.log('Verified finalized transactions:', verified.length);
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      'Finality check failed. Inspect original hashes without replaying the sync.',
      error.message
    );
    process.exitCode = 1;
  });
module.exports = { verifyTransaction, verifyAll, submissions };
