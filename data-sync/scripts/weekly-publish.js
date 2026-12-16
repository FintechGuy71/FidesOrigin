'use strict';

// Only an eligible, first-attempt Monday schedule can reach the signing step.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Wallet, Transaction, keccak256, isHexString, ZeroHash } = require('ethers');
const { OWNER } = require('../src/sepoliaPermissions');
const { ChainWriteLock } = require('../src/services/chainWriteLock');
const { authorizeCalls, sha } = require('../src/weeklyRelease');
const { authorize } = require('../src/weeklySchedule');
const { Unavailable } = require('../src/sepoliaRead');
const { checkStage, nextState, inclusion } = require('./weekly-state');
const { loadSnapshot, requireCheckpoint } = require('./weekly-checkpoint');

async function runBatches(snapshot, approval, io) {
  const authorized = () => authorizeCalls(snapshot, approval, io.env, io.now());
  const calls = authorized();
  const mined = [];
  let expected = snapshot.before;
  for (const [i, { rows, tx }] of calls.entries()) {
    const head = await io.check(snapshot.input, expected, calls, mined);
    // A newer main or another run may have appeared while awaiting a receipt.
    // Reconfirm the live context without extending the original permit.
    await io.recheck();
    await io.held();
    assert.deepEqual(authorized()[i].tx, tx);
    const intent = {
      kind: 'profiles',
      nonce: tx.nonce,
      dataHash: keccak256(tx.data),
      maximumWei: String(tx.gasLimit * tx.maxFeePerGas),
      attemptedAt: new Date(io.now()).toISOString(),
    };
    io.write('intent', { ...intent, head });
    const { hash, raw } = await io.sign(tx);
    assert(isHexString(hash, 32) && hash !== ZeroHash);
    const signed = { ...intent, hash };
    io.write('signed', signed);
    await io.held();
    assert.deepEqual(authorized()[i].tx, tx);
    let confirmed;
    try {
      await io.post(raw, hash);
      confirmed = await io.inclusion(signed);
    } catch (error) {
      // Only a missing final response can hand off to the mandatory read-only
      // check. Never continue signing, swallow a mismatch or retry a POST.
      if (!(error instanceof Unavailable) || i + 1 !== calls.length) throw error;
      await io.held();
      return { pending: hash, mined };
    }
    assert.equal(confirmed.hash, hash);
    io.write('mined', confirmed);
    expected = nextState(expected, rows, confirmed.timestamp);
    mined.push(confirmed);
  }
  const head = await io.check(snapshot.input, expected, calls, mined);
  return { head, mined };
}

// The only write RPC. Never retry a send, even when the response is lost.
async function post(raw, hash) {
  let payload;
  try {
    const response = await fetch('https://ethereum-sepolia-rpc.publicnode.com', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_sendRawTransaction',
        params: [raw],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error();
    payload = await response.json();
  } catch {
    throw new Unavailable('Missing submission reply');
  }
  assert(payload.id === 1 && !payload.error && payload.result === hash);
}

async function main(progress) {
  const env = process.env;
  const snapshot = loadSnapshot(env.RUNNER_TEMP);
  requireCheckpoint(snapshot, env);
  const approval = JSON.parse(
    fs.readFileSync(path.join(env.RUNNER_TEMP, 'weekly-permit.json'), 'utf8')
  );
  assert.equal(sha(approval), env.WEEKLY_PERMIT_HASH);
  authorizeCalls(snapshot, approval, env);
  // Atomically consume this run's handoff. A process restart cannot reuse it.
  fs.writeFileSync(path.join(env.RUNNER_TEMP, 'weekly-consumed'), approval.commitment, {
    flag: 'wx',
    flush: true,
  });
  const lock = new ChainWriteLock({ required: true, waitMs: 0 });
  await lock.runExclusive(async () => {
    const wallet = new Wallet(env.SEPOLIA_SIGNER);
    delete env.SEPOLIA_SIGNER;
    assert.equal(wallet.address, OWNER);
    const outcome = await runBatches(snapshot, approval, {
      env,
      now: Date.now,
      held: () => lock.assertHeld(),
      recheck: () => authorize(env),
      check: checkStage,
      post,
      inclusion,
      write(name, row) {
        fs.appendFileSync('logs/weekly-' + name + '.jsonl', JSON.stringify(row) + '\n', {
          flush: true,
        });
        console.log(name, row.nonce ?? row.block, row.hash ?? row.dataHash);
      },
      async sign(tx) {
        progress.attempted = true;
        const raw = await wallet.signTransaction(tx);
        const signed = Transaction.from(raw);
        assert.equal(signed.from, OWNER);
        assert.equal(signed.unsignedHash, Transaction.from(tx).unsignedHash);
        return { raw, hash: signed.hash };
      },
    });
    if (outcome.pending) {
      console.log('Awaiting independent reconciliation of the final hash', outcome.pending);
      return;
    }
    console.log(
      'Checked all profiles at',
      outcome.head.block,
      'after',
      outcome.mined.length,
      'batches'
    );
  });
}

if (require.main === module) {
  const progress = { attempted: false };
  main(progress).catch(() => {
    if (!progress.attempted && process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT, 'unsigned=true\n');
    }
    console.error(
      'Stopped the weekly release. Reconcile only the recorded hashes. Do not resubmit.'
    );
    process.exitCode = 1;
  });
}

module.exports = { runBatches };
