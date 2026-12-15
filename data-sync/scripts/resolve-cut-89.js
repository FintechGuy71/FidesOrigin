'use strict';

// Temporary execution entry point for the reviewed resolution of finding 89.
// No arguments, alternate destinations, key output, retries or resume mode.
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { Wallet, Transaction, keccak256 } = require('ethers');
const { readOnly } = require('../src/sepoliaRead');
const { calls, owner, nodes, validateNonce, validateEvents, verify } = require('./verify-cut-89');
const repo = 'FintechGuy71/FidesOrigin';
const maxFeePerGas = 1000000000n;
const priority = 10000000n;
const expires = Date.parse('2026-12-15T22:00:00Z');

function context(env) {
  assert.ok(
    env.GITHUB_REPOSITORY === repo &&
      env.GITHUB_EVENT_NAME === 'push' &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/sepolia-89.yml@refs/heads/main' &&
      env.GITHUB_RUN_ATTEMPT === '1' &&
      env.GITHUB_ACTOR === 'FintechGuy71' &&
      env.PRIOR_MAIN === 'de0f647460f35461ed6af34c5d052d875132c769' &&
      Date.now() < expires,
    'outside approved run'
  );
}

async function prepare(stage, minimum) {
  const { height, snapshot } = await verify(stage, 'latest', minimum);
  const req = calls[stage];
  const nonces = await Promise.all(
    nodes.map(async (url) => {
      const read = (method, p) => readOnly(url, method, p);
      const [last, next, balance, block, final] = await Promise.all([
        read('eth_getTransactionCount', [owner, 'latest']),
        read('eth_getTransactionCount', [owner, 'pending']),
        read('eth_getBalance', [owner, 'pending']),
        read('eth_getBlockByNumber', ['latest', false]),
        read('eth_getTransactionCount', [owner, 'finalized']),
      ]);
      assert.equal(BigInt(last), BigInt(final), 'unfinalized operator activity');
      assert.ok(Number(block.number) >= height && Number(block.number) <= height + 4);
      assert.ok(BigInt(block.baseFeePerGas) * 2n + priority <= maxFeePerGas, 'network fee');
      assert.ok(
        BigInt(balance) >=
          calls.slice(stage).reduce((v, c) => v + BigInt(c.gas) * maxFeePerGas, 0n),
        'remaining budget'
      );
      const result = await read('eth_call', [req, 'latest']);
      assert.equal(result, '0x', 'last simulation');
      return validateNonce(stage, Number(last), Number(next));
    })
  );
  assert.equal(nonces[0], nonces[1]);
  return {
    tx: {
      to: req.to,
      data: req.data,
      value: 0n,
      chainId: 11155111,
      type: 2,
      nonce: nonces[0],
      gasLimit: BigInt(req.gas),
      maxFeePerGas,
      maxPriorityFeePerGas: priority,
    },
    snapshot,
  };
}

async function broadcast(wallet, tx) {
  context(process.env);
  const signed = await wallet.signTransaction(tx);
  const hash = keccak256(signed);
  const result = Transaction.from(signed);
  assert.ok(result.from === owner && result.unsignedHash === Transaction.from(tx).unsignedHash);
  console.log('Intent', new Date().toISOString(), hash, 'nonce', tx.nonce);
  const response = await fetch(nodes[0], {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'eth_sendRawTransaction',
      params: [signed],
    }),
    signal: AbortSignal.timeout(20000),
  });
  assert.ok(response.ok && (await response.json()).result === hash, 'uncertain delivery');
  console.log('Submitted', new Date().toISOString(), hash);
  return hash;
}

async function finalized(stage, hash, tx) {
  // A null receipt while awaiting inclusion is normal. Never retry a write.
  const deadline = Date.now() + 26 * 60 * 1000;
  await sleep(12000);
  const [a, b] = await Promise.all(
    nodes.map(async (url) => {
      const read = (m, p) => readOnly(url, m, p);
      let receipt;
      do {
        assert.ok(Date.now() < deadline, 'inclusion timeout');
        receipt = await readOnly(url, 'eth_getTransactionReceipt', [hash], {
          pendingReceipt: true,
        });
        if (!receipt) await sleep(15000);
      } while (receipt === null);
      assert.equal(receipt.transactionHash, hash);
      assert.equal(BigInt(receipt.status), 1n);
      assert.equal(receipt.from.toLowerCase(), owner.toLowerCase());
      assert.equal(receipt.to.toLowerCase(), tx.to);
      assert.ok(
        BigInt(receipt.gasUsed) <= tx.gasLimit && BigInt(receipt.effectiveGasPrice) <= maxFeePerGas
      );
      validateEvents(stage, receipt.logs);
      for (;;) {
        const tip = await read('eth_getBlockByNumber', ['finalized', false]);
        if (BigInt(tip.number) >= BigInt(receipt.blockNumber)) break;
        assert.ok(Date.now() < deadline, 'finality timeout');
        await sleep(30000);
      }
      const canonical = await read('eth_getBlockByNumber', [receipt.blockNumber, false]);
      const mined = await read('eth_getTransactionByHash', [hash]);
      const finalReceipt = await read('eth_getTransactionReceipt', [hash]);
      assert.match(receipt.blockHash, /^0x[0-9a-f]{64}$/);
      assert.ok(BigInt(receipt.blockNumber) > 12344151n);
      assert.equal(canonical.number, receipt.blockNumber);
      assert.equal(mined.blockNumber, receipt.blockNumber);
      assert.equal(mined.transactionIndex, receipt.transactionIndex);
      assert.equal(canonical.hash, receipt.blockHash);
      assert.equal(canonical.transactions[Number(receipt.transactionIndex)], hash);
      assert.equal(mined.hash, hash);
      assert.equal(mined.blockHash, canonical.hash);
      assert.equal(mined.input, tx.data);
      assert.equal(mined.from.toLowerCase(), owner.toLowerCase());
      assert.equal(mined.to.toLowerCase(), tx.to);
      assert.equal(BigInt(mined.value), 0n);
      assert.equal(Number(mined.chainId), 11155111);
      assert.equal(Number(mined.nonce), tx.nonce);
      assert.deepEqual(finalReceipt, receipt);
      return {
        hash,
        block: Number(receipt.blockNumber),
        blockHash: canonical.hash,
        feeWei: String(BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice)),
      };
    })
  );
  assert.deepEqual(a, b);
  console.log('Finalized', JSON.stringify(a));
  return a;
}

async function sequence(preflight, send, confirm, inspect) {
  let minimum = 0;
  for (const stage of [0, 1]) {
    const { tx, snapshot } = await preflight(stage, minimum);
    const hash = await send(tx);
    const record = await confirm(stage, hash, tx);
    minimum = record.block;
    const after = await inspect(stage + 1, 'finalized', minimum);
    assert.deepEqual(after.snapshot, snapshot, 'application state changed');
  }
}
async function main() {
  context(process.env);
  const wallet = new Wallet(process.env.SEPOLIA_SIGNER);
  delete process.env.SEPOLIA_SIGNER;
  assert.equal(wallet.address, owner);
  assert.ok(calls.reduce((sum, c) => sum + BigInt(c.gas) * maxFeePerGas, 0n) <= 10000000000000000n);
  await sequence(prepare, (tx) => broadcast(wallet, tx), finalized, verify);
}
if (require.main === module)
  main().catch(() => {
    console.error(
      'Stopped. Reconcile the printed hash and nonce before taking any action. Never rerun.'
    );
    process.exitCode = 1;
  });
module.exports = { context, sequence, prepare };
