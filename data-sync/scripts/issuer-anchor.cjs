'use strict';

// No RPC, gas, value, signer, calldata or destination is supplied by a caller.
// This process handles only the independent Sepolia issuer commitment.
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { appendFileSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { Wallet, Transaction, Interface, getCreateAddress, ZeroHash } = require('ethers');
const { readPair, readOnly } = require('../src/sepoliaRead');
const artifact = require('../../ops/intelligence/registry.json');

const OWNER = '0x5F6Ae278e7a62E64F9F467a91B693f372b84a374';
const CONTRACT = '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7';
const CHAIN = 11155111;
const START = 4002;
const REPO = 'FintechGuy71/FidesOrigin';
const ENDPOINT = 'https://ethereum-sepolia-rpc.publicnode.com';
const ABI = new Interface([
  'function snapshot() view returns(bytes32,uint64,uint64,uint32)',
  'function publish(bytes32,uint64,uint64,uint32)',
]);
const CAP = 40000000n; // 0.04 gwei, at most 0.00022 Sepolia ETH for creation
const RESERVE = 10n ** 18n;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const seconds = () => Math.floor(Date.now() / 1000);
function guard(condition, why) {
  if (!condition) throw new Error(why);
}
function admit(env, input, now) {
  guard(
    env.GITHUB_REPOSITORY === REPO &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_RUN_ATTEMPT === '1' &&
      env.GITHUB_WORKFLOW_REF === REPO + '/.github/workflows/intelligence.yml@refs/heads/main' &&
      env.GITHUB_JOB === 'issuer-anchor' &&
      /^\d+$/.test(input.run) &&
      input.run === env.GITHUB_RUN_ID &&
      (env.GITHUB_EVENT_NAME === 'push' ||
        env.GITHUB_EVENT_NAME === 'schedule' ||
        (env.GITHUB_EVENT_NAME === 'repository_dispatch' &&
          env.WAKE_ACTION === 'intelligence-wake')),
    'unexpected release context'
  );
  guard(
    typeof input.root === 'string' &&
      /^0x[a-f0-9]{64}$/.test(input.root) &&
      input.root !== ZeroHash &&
      [input.count, input.block, input.generated, input.expires].every(Number.isSafeInteger) &&
      input.count > 0 &&
      input.count <= 100000 &&
      input.block > 0 &&
      input.generated <= now &&
      now - input.generated < 1800 &&
      input.expires > now + 1200 &&
      input.expires <= input.generated + 10800,
    'invalid or expired proposal'
  );
}
function deployment() {
  const source = readFileSync(
    resolve(__dirname, '../../apps/contracts/contracts/IssuerRestrictionRoot.sol'),
    'utf8'
  ).replaceAll('\r\n', '\n');
  guard(
    hash(source) === artifact.source_sha256 &&
      hash(Buffer.from(artifact.creation, 'hex')) ===
        '8cd201b5234ff785e48f335137684d7606f3f95be4cecc47703a6f244bdb79ec',
    'unexpected compiler artifact'
  );
  return '0x' + artifact.creation;
}
function checkPair(rows) {
  guard(rows.length === 2, 'two independent readers required');
  const [{ baseFee: first, ...a }, { baseFee: second, ...b }] = rows;
  guard(isDeepStrictEqual(a, b), 'inconsistent Sepolia readers');
  return { ...a, baseFee: first > second ? first : second };
}
function plan(input, node) {
  guard(
    node.chain === CHAIN && node.nonce === node.finalized && node.pending === node.nonce,
    'ambiguous nonce'
  );
  const args = [input.root, input.block, input.generated + 35 * 3600, input.count];
  const deploy = node.code === '0x';
  if (deploy) {
    guard(
      !node.state &&
        node.nonce === START &&
        getCreateAddress({ from: OWNER, nonce: START }).toLowerCase() === CONTRACT,
      'unexpected deployment'
    );
  } else {
    guard(
      hash(Buffer.from(node.code.slice(2), 'hex')) === artifact.runtime_sha256 &&
        node.nonce > START &&
        node.state,
      'wrong contract'
    );
    if (node.state.root === input.root && node.state.until > input.generated + 12 * 3600)
      return null;
    guard(input.block > node.state.block, 'non-increasing source block');
    guard(
      Math.abs(input.count - node.state.count) <= Math.max(100, node.state.count * 0.1),
      'unusual membership change'
    );
  }
  const gasLimit = deploy ? 5500000n : 500000n;
  const maxPriorityFeePerGas = 1000000n;
  const maxFeePerGas = node.baseFee * 2n + maxPriorityFeePerGas;
  guard(
    node.baseFee >= 0n && maxFeePerGas <= CAP && node.amount >= RESERVE + maxFeePerGas * gasLimit,
    'fee or reserve limit'
  );
  const data = deploy
    ? deployment() +
      new Interface(['constructor(bytes32,uint64,uint64,uint32)']).encodeDeploy(args).slice(2)
    : ABI.encodeFunctionData('publish', args);
  return {
    chainId: CHAIN,
    type: 2,
    nonce: node.nonce,
    to: deploy ? null : CONTRACT,
    value: 0n,
    data,
    gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas,
  };
}
function minedReference(tx, receipt) {
  const block = Number(receipt.blockNumber);
  guard(
    receipt.transactionHash === tx &&
      /^0x[0-9a-f]{64}$/.test(tx) &&
      /^0x[0-9a-f]{64}$/.test(receipt.blockHash) &&
      Number.isSafeInteger(block) && block > 0 &&
      receipt.blockNumber === '0x' + block.toString(16) &&
      receipt.status === '0x1' &&
      (receipt.contractAddress || receipt.to)?.toLowerCase() === CONTRACT,
    'receipt mismatch'
  );
  return { tx, block, hash: receipt.blockHash };
}
module.exports = { OWNER, CONTRACT, admit, plan, checkPair, deployment, preflight, minedReference };

async function observe(url) {
  const read = (method, ...args) => readOnly(url, method, args);
  const [chain, nonce, pending, finalized, amount, account, code, finalCode, latest] =
    await Promise.all([
      read('eth_chainId'),
      read('eth_getTransactionCount', OWNER, 'latest'),
      read('eth_getTransactionCount', OWNER, 'pending'),
      read('eth_getTransactionCount', OWNER, 'finalized'),
      read('eth_getBalance', OWNER, 'latest'),
      read('eth_getCode', OWNER, 'latest'),
      read('eth_getCode', CONTRACT, 'latest'),
      read('eth_getCode', CONTRACT, 'finalized'),
      read('eth_getBlockByNumber', 'latest', false),
    ]);
  guard(
    code === finalCode && account === '0x' && Math.abs(seconds() - Number(latest.timestamp)) < 180,
    'unsettled chain'
  );
  let state = null;
  if (code === '0x') {
    guard(
      BigInt(await read('eth_getTransactionCount', CONTRACT, 'latest')) === 0n,
      'occupied contract account'
    );
  } else {
    const request = { to: CONTRACT, data: ABI.encodeFunctionData('snapshot') };
    const data = await read('eth_call', request, 'latest');
    guard(data === (await read('eth_call', request, 'finalized')), 'unsettled root');
    const [root, block, until, count] = ABI.decodeFunctionResult('snapshot', data);
    state = { root, block: Number(block), until: Number(until), count: Number(count) };
  }
  return {
    nonce: Number(nonce),
    pending: Number(pending),
    finalized: Number(finalized),
    amount: BigInt(amount),
    code,
    state,
    baseFee: BigInt(latest.baseFeePerGas),
    chain: Number(chain),
  };
}

async function preflight(input) {
  const before = checkPair(await readPair(observe));
  const tx = plan(input, before);
  if (!tx) return null;
  const call = { from: OWNER, data: tx.data, gas: '0x' + tx.gasLimit.toString(16), value: '0x0' };
  if (tx.to) call.to = tx.to;
  const simulated = await readPair((url) => readOnly(url, 'eth_call', [call, 'latest']));
  for (const result of simulated) {
    guard(
      tx.to
        ? result === '0x'
        : hash(Buffer.from(result.slice(2), 'hex')) === artifact.runtime_sha256,
      'simulation failed'
    );
  }
  return tx;
}

async function broadcast(signed, txHash) {
  // Send the exact signed bytes once. On transport ambiguity rely on nonce and
  // finalized state checks on a later run, never a second send in this run.
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_sendRawTransaction',
      params: [signed],
    }),
  });
  const answer = await response.json();
  guard(
    response.ok && !answer.error && answer.id === 1 && answer.result === txHash,
    'submission unconfirmed'
  );
}

async function execute(input) {
  const env = process.env;
  admit(env, input, seconds());
  const { ChainWriteLock } = require('../src/services/chainWriteLock');
  const lock = new ChainWriteLock({ required: true, waitMs: 0 });
  await lock.runExclusive(async () => {
    const request = await preflight(input);
    if (!request) {
      appendFileSync(env.GITHUB_OUTPUT, 'already_current=true\n');
      console.log('Current commitment is still valid');
      return;
    }
    const signer = new Wallet(env.SEPOLIA_SIGNER);
    guard(signer.address === OWNER, 'wrong publisher');
    admit(env, input, seconds());
    await lock.assertHeld();
    const signed = await signer.signTransaction(request);
    const tx = Transaction.from(signed);
    guard(
      tx.from === OWNER &&
        tx.chainId === BigInt(CHAIN) &&
        tx.value === 0n &&
        tx.nonce === request.nonce &&
        (tx.to?.toLowerCase() ?? null) === request.to &&
        tx.data === request.data &&
        tx.gasLimit === request.gasLimit &&
        tx.maxFeePerGas === request.maxFeePerGas &&
        tx.maxPriorityFeePerGas === request.maxPriorityFeePerGas,
      'signed envelope mismatch'
    );
    console.log(
      'Sepolia issuer commitment',
      tx.hash,
      'nonce',
      tx.nonce,
      'root',
      input.root,
      'fee ceiling wei',
      String(tx.gasLimit * tx.maxFeePerGas)
    );
    await lock.assertHeld();
    await broadcast(signed, tx.hash);
    for (let i = 0; i < 20; i++) {
      await pause(6000);
      const receipt = await readOnly(ENDPOINT, 'eth_getTransactionReceipt', [tx.hash], {
        pendingReceipt: true,
      });
      if (!receipt) continue;
      const mined = minedReference(tx.hash, receipt);
      appendFileSync(env.GITHUB_OUTPUT, 'mined=' + JSON.stringify(mined) + '\n');
      console.log(
        'Mined, two finalized readers still required',
        Number(receipt.blockNumber),
        String(BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice))
      );
      return;
    }
    throw Error('pending commitment');
  });
}

if (require.main === module) {
  Promise.resolve()
    .then(async () => {
      const input = JSON.parse(process.env.ISSUER_PROPOSAL);
      if (process.argv[2] === '--check') {
        admit(process.env, input, seconds());
        const tx = await preflight(input);
        console.log(tx ? 'Two independent simulations passed' : 'Already current');
        return;
      }
      guard(
        process.argv.length === 3 && process.argv[2] === '--submit',
        'explicit submit required'
      );
      await execute(input);
    })
    .catch(() => {
      // Third-party errors may include URLs, request bodies or signed data.
      console.error(
        'Issuer commitment failed. Inspect public transaction and finalized state before any retry.'
      );
      process.exitCode = 1;
    });
}
