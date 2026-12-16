'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const e = require('ethers');
const {
  PilotRefusal,
  check,
  policy,
  checkContext,
  checkChain,
  checkNonce,
  preflight,
  preview,
  plan,
  recover,
} = require('./lib/pilot-sepolia.cjs');

const emit = (value) => fs.writeSync(1, JSON.stringify(value) + '\n');

function journal(directory) {
  const file = (name) => path.join(directory, name + '.json');
  function save(name, payload) {
    const fd = fs.openSync(file(name), 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(payload) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  const load = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  return {
    begin(record) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      check(!fs.readdirSync(directory).length, 'journal already exists');
      save('plan', record);
    },
    record(i, hash) {
      save('tx-' + i, { hash });
    },
    read() {
      const record = load('plan'),
        hashes = [];
      for (const i of [0, 1]) {
        if (!fs.existsSync(file('tx-' + i))) continue;
        check(i === hashes.length, 'invalid journal');
        hashes.push(load('tx-' + i).hash);
      }
      return { record, hashes };
    },
    complete(result) {
      save('verified', result);
    },
  };
}

async function withRecordedHash(log, i, hash, report, send) {
  check(e.isHexString(hash, 32), 'invalid hash');
  log.record(i, hash);
  report({ phase: 'reserved', index: i, hash });
  const returned = await send();
  check(returned === hash, 'broadcast outcome unknown');
}

const readMethods = new Set([
  'eth_chainId',
  'eth_getCode',
  'eth_getTransactionCount',
  'eth_getBalance',
  'eth_getBlockByNumber',
  'eth_estimateGas',
  'eth_call',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
]);

// Authenticate the original public transaction at the transport boundary. Never trust an
// endpoint's from, hash or signatureVerified field and never return signature components.
function authenticatedTransaction(row, expectedHash) {
  try {
    const {
      hash,
      from,
      type,
      chainId,
      nonce,
      to,
      gas,
      value,
      input,
      accessList,
      maxFeePerGas,
      maxPriorityFeePerGas,
      blockNumber,
      blockHash,
      r,
      s,
      v,
      yParity,
    } = row;
    const parity = BigInt(yParity ?? v);
    const bit = parity === 27n || parity === 28n ? parity - 27n : parity;
    check(
      BigInt(type) === 2n &&
        (bit === 0n || bit === 1n) &&
        (v == null || BigInt(v) === bit || BigInt(v) === bit + 27n),
      'invalid parity'
    );
    const signed = e.Transaction.from({
      type: 2,
      chainId: BigInt(chainId),
      nonce: Number(BigInt(nonce)),
      to,
      gasLimit: BigInt(gas),
      value: BigInt(value),
      data: input,
      accessList,
      maxFeePerGas: BigInt(maxFeePerGas),
      maxPriorityFeePerGas: BigInt(maxPriorityFeePerGas),
      signature: { r: e.toBeHex(BigInt(r), 32), s: e.toBeHex(BigInt(s), 32), yParity: Number(bit) },
    });
    if (
      hash === expectedHash &&
      signed.hash === expectedHash &&
      signed.from === e.getAddress(from)
    ) {
      return {
        hash,
        from: signed.from,
        type,
        chainId,
        nonce,
        to,
        gas,
        value,
        input,
        accessList,
        maxFeePerGas,
        maxPriorityFeePerGas,
        blockNumber,
        blockHash,
        signatureVerified: true,
      };
    }
  } catch {
    // Sanitized error below covers malformed and missing components.
  }
  throw new PilotRefusal('transaction signature mismatch');
}

function transport(endpoint, submit, request = fetch, pause = delay) {
  const url = new URL(endpoint);
  check(
    url.protocol === 'https:' && !url.username && !url.password && !url.hash,
    'invalid RPC endpoint'
  );
  let serial = 0;
  return async (method, params) => {
    check(
      readMethods.has(method) || (submit && method === 'eth_sendRawTransaction'),
      'RPC method denied'
    );
    const id = ++serial;
    // A transport timeout after submission is an unknown broadcast outcome.
    // Only allowlisted reads are idempotent. Never retry an RPC error or
    // reinterpret a state mismatch as a temporary transport failure.
    const attempts = readMethods.has(method) ? 3 : 1;
    let response;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        response = await request(url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(30000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
      } catch {
        response = undefined;
      }
      if (response?.ok) break;
      if (response && ![408, 429, 500, 502, 503, 504].includes(response.status)) break;
      if (attempt + 1 < attempts) {
        await response?.body?.cancel();
        await pause(1500 * (attempt + 1));
      }
    }
    check(response?.ok, 'RPC unavailable');
    const body = await response.json();
    check(body.jsonrpc === '2.0' && body.id === id, 'invalid RPC response');
    if (body.error) {
      const data = body.error.data;
      throw Object.assign(new PilotRefusal('RPC refused ' + method), {
        code: body.error.code,
        unsupportedOverride:
          /too many arguments|state overrides?.{0,24}(?:disabled|unsupported|not supported)/i.test(
            String(body.error.message)
          ),
        data: data?.data ?? data?.result ?? data,
      });
    }
    check(Object.hasOwn(body, 'result'), 'invalid RPC response');
    if (method === 'eth_getTransactionByHash')
      return authenticatedTransaction(body.result, params[0]);
    return body.result;
  };
}

async function waitForOriginal(log, rpc) {
  const { record, hashes } = log.read();
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    const status = await recover(record, hashes, rpc);
    if (status.status !== 'unconfirmed') return status;
    await delay(12000);
  }
  throw new PilotRefusal('confirmation timed out');
}

function deployerKey(raw) {
  const { assertDeployerKey } = require('./lib/deployer-key.cjs');
  return assertDeployerKey(
    typeof raw === 'string' && /^[A-Fa-f0-9]{64}$/.test(raw) ? '0x' + raw : raw
  );
}

async function submit(env, scope, bundle, rpc, log) {
  const { ChainWriteLock } = require('../../../data-sync/src/services/chainWriteLock.js');
  const lock = new ChainWriteLock({ required: true, waitMs: 0, env });
  return lock.runExclusive(async () => {
    const { record, transactions } = bundle;
    let wallet, outcome;
    for (const [i, tx] of transactions.entries()) {
      await preflight(scope, transactions, i, rpc);
      if (i === 0) {
        wallet = new e.Wallet(deployerKey(env.ADMIN_PRIVATE_KEY));
        check(wallet.address === scope.deployer, 'unexpected signer');
        log.begin(record);
      }
      await checkChain(rpc);
      await checkNonce(scope, i, rpc);
      await lock.assertHeld();
      const raw = await wallet.signTransaction(tx);
      const signed = e.Transaction.from(raw);
      check(
        signed.from === scope.deployer &&
          signed.hash === e.keccak256(raw) &&
          signed.unsignedSerialized === e.Transaction.from(tx).unsignedSerialized,
        'signed envelope mismatch'
      );
      await withRecordedHash(log, i, signed.hash, emit, async () => {
        await lock.assertHeld();
        return rpc('eth_sendRawTransaction', [raw]);
      });
      outcome = await waitForOriginal(log, rpc);
      check(outcome.contracts.length === i + 1, 'incomplete confirmation');
      emit({ phase: 'confirmed', ...outcome.contracts[i] });
    }
    check(outcome.status === 'verified-frozen', 'incomplete confirmation');
    log.complete(outcome);
    return outcome;
  });
}

async function run(args, env, readRpc) {
  const mode = args[0] ?? '--plan';
  check(args.length <= 1 && ['--plan', '--submit', '--recover'].includes(mode), 'invalid mode');
  const sending = mode === '--submit';
  if (sending) {
    checkContext(env);
    check(!readRpc, 'invalid RPC override');
  }
  const rpc = readRpc ?? transport(env.SEPOLIA_RPC, sending);
  const log = journal(env.PILOT_JOURNAL_DIR ?? path.resolve(__dirname, '../cache/pilot-sepolia'));
  if (mode === '--recover') {
    const { record, hashes } = log.read();
    check(
      [undefined, 'false', 'true'].includes(env.PILOT_REQUIRE_FINALIZED),
      'invalid finality mode'
    );
    return recover(record, hashes, rpc, env.PILOT_REQUIRE_FINALIZED === 'true');
  }
  const scope = policy(env);
  const bundle = plan(scope);
  if (sending) return submit(env, scope, bundle, rpc, log);
  const estimates = await preview(scope, bundle.transactions, rpc);
  return {
    status: 'planned',
    chainId: bundle.record.chainId,
    addresses: scope.addresses,
    maximumWei: bundle.record.maximumWei,
    ...estimates,
  };
}

if (require.main === module) {
  run(process.argv.slice(2), process.env)
    .then((result) => {
      emit(result);
      if (!['verified-frozen', 'planned'].includes(result.status)) process.exitCode = 2;
    })
    .catch((error) => {
      // Neither upstream errors nor transaction requests can safely be serialized to Actions logs.
      emit({
        status: 'stopped',
        reason: error instanceof PilotRefusal ? error.message : 'configuration or RPC failure',
        next: 'If a hash was reserved, use --recover only.',
      });
      process.exitCode = 1;
    });
}
module.exports = {
  transport,
  run,
  journal,
  withRecordedHash,
  deployerKey,
  authenticatedTransaction,
};
