import assert from 'node:assert/strict';
import test from 'node:test';
import { fork } from 'node:child_process';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { rehearse, scenario } from './rehearse-credential-pilot.mjs';
import { instant, release, responseFor } from './credential-pilot/synthetic-health.mjs';
import { authority } from './credential-pilot/credential.mjs';

const allowed = { eligible: true, transactionAuthorized: false };
const denied = { eligible: false, transactionAuthorized: false };

test('two processes race one transfer and a new process rejects replay after the winner exits abruptly', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'fo-replay-'));
  const waiting = new Set();
  function run(mode, input) {
    return new Promise(resolve => {
      const child = fork(new URL('./credential-pilot/replay-worker.mjs', import.meta.url), [], {
        cwd: directory, env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        timeout: 20_000, killSignal: 'SIGKILL', serialization: 'advanced',
      });
      let result;
      let failed = false;
      child.on('error', () => { failed = true; });
      child.on('message', message => {
        if (message === 'ready') {
          waiting.add(child);
          if (waiting.size === 2) for (const peer of waiting) peer.send('consume');
        } else result = message;
      });
      // Await actual exit, including the intentionally unclean one, before any reopen or cleanup.
      child.once('close', code => resolve({ code: failed ? null : code, result }));
      child.send({ mode, input });
    });
  }
  try {
    const setup = await run('setup');
    assert.equal(setup.code, 0);
    const { issuerKey, first } = setup.result;
    const checks = await Promise.all([run('race', { issuerKey, first }), run('race', { issuerKey, first })]);
    assert.equal(waiting.size, 2);
    assert.deepEqual(checks.sort((a, b) => a.code - b.code), [
      { code: 0, result: denied }, { code: 86, result: allowed },
    ]);
    assert.deepEqual(await run('reopen', setup.result), {
      code: 0,
      result: {
        replay: denied, sameNonceBlocked: true, sameRevisionBlocked: true, next: allowed, repeat: denied, noPending: true,
      },
    });
  } finally {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      const file = join(directory, 'state.sqlite' + suffix);
      if (existsSync(file)) unlinkSync(file);
    }
    rmdirSync(directory);
  }
});

test('separate SQLite connections race one grant, then a cold reopen retains claims and withdrawals', async () => {
  const demo = await scenario({ temporaryFile: true });
  let directory;
  try {
    const peer = demo.connect();
    const file = peer.prepare('PRAGMA database_list').get().file;
    assert.ok(file && existsSync(file));
    directory = dirname(file);
    const call = demo.call();
    // Force both handles past proof verification before either can reserve.
    let reads = 0;
    let ready;
    const barrier = new Promise(resolve => { ready = resolve; });
    const read = async request => {
      if (++reads === 2) ready();
      await barrier;
      return responseFor(request);
    };
    const left = demo.wallet({ read });
    const right = demo.wallet({ db: peer, read });
    const proofs = await demo.present(left.open(call));
    const checks = await Promise.all([left.check(call, proofs), right.check(call, proofs)]);
    assert.equal(reads, 2);
    assert.equal(checks.filter(item => item.eligible).length, 1);
    assert.ok(checks.every(item => item.transactionAuthorized === false));
    assert.equal(peer.prepare('SELECT count(*) AS n FROM challenge').get().n, 0);
    const later = demo.call({ nonce: '4' });
    const pending = await demo.present(right.open(later));
    const tables = peer.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all();
    const allowedTables = [
      'challenge', 'issuance_claim', 'pilot_closed', 'pilot_pending', 'qualification', 'retired',
    ];
    assert.deepEqual(tables.map(item => item.name), allowedTables);
    for (const name of allowedTables) {
      for (const row of peer.prepare('SELECT * FROM ' + name).all()) {
        for (const [key, value] of Object.entries(row)) {
          if (key === 'status') assert.equal(value, 'active');
          else if (['revision', 'issued', 'expires', 'checked'].includes(key)) assert.ok(Number.isSafeInteger(value));
          else {
            assert.ok(['nonce', 'account', 'target', 'handle', 'pair', 'slot'].includes(key));
            assert.ok(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value));
          }
        }
      }
    }
    demo.restart();
    assert.throws(() => peer.prepare('SELECT 1'));
    assert.deepEqual(await demo.wallet().check(call, proofs), denied);
    assert.equal(demo.wallet().open(demo.call({ amount: '99' })), null);
    assert.equal(await demo.retryGrant(), false);
    assert.deepEqual(await demo.wallet().check(later, pending), allowed);
    const fresh = demo.call({ nonce: '5' });
    const awaiting = await demo.present(demo.wallet().open(fresh));
    demo.withdraw();
    demo.restart();
    assert.equal(demo.connect().prepare('SELECT count(*) AS n FROM retired').get().n, 1);
    assert.deepEqual(await demo.wallet().check(fresh, awaiting), denied);
    demo.wallet().revoke();
    demo.restart();
    assert.equal(demo.wallet().open(fresh), null);
  } finally {
    demo.close();
  }
  assert.equal(existsSync(directory), false);
  assert.throws(() => demo.connect());
  assert.throws(() => demo.restart());
  assert.equal(existsSync(directory), false);
});

test('explicit temporary-file mode reopens the local database after each terminal event', async () => {
  const verdict = await rehearse({ temporaryFile: true });
  assert.equal(verdict.coldReopen, true);
  assert.equal(verdict.transactionAuthorized, false);
  assert.equal(verdict.eligible.current, true);
  assert.equal(verdict.eligible.replay, false);
  assert.equal(verdict.eligible.withdrawnRecipient, false);
  assert.equal(verdict.eligible.withdrawnDelegation, false);
});

test('rehearsal exposes only fixed case names and advisory outcomes', async () => {
  assert.deepEqual(await rehearse(), {
    synthetic: true, transactionAuthorized: false,
    eligible: {
      current: true, replay: false, wrongTenant: false, sourceStopped: false,
      disconnected: false, withdrawnRecipient: false, withdrawnDelegation: false,
    },
  });
});

test('a canonical PilotAsset request consumes two independent proofs and one local payer nonce', async t => {
  const demo = await scenario();
  t.after(demo.close);
  const wallet = demo.wallet();
  const call = demo.call();
  assert.equal(call.data.slice(0, 10), '0x643cc0f7');
  const proofs = await demo.present(wallet.open(call));
  const checks = await Promise.all([wallet.check(call, proofs), wallet.check(call, proofs)]);
  assert.equal(checks.filter(result => result.eligible).length, 1);
  assert.ok(checks.every(result => result.transactionAuthorized === false));
  const restarted = demo.wallet();
  assert.deepEqual(await restarted.check(call, proofs), denied);
  assert.equal(restarted.open(demo.call({ amount: '99' })), null);
  const next = demo.call({ nonce: '1' });
  assert.deepEqual(await restarted.check(next, await demo.present(restarted.open(next))), allowed);
});

test('an unchanged intent cannot combine presentations from separate challenges', async t => {
  const demo = await scenario();
  t.after(demo.close);
  const wallet = demo.wallet();
  const call = demo.call();
  const first = await demo.present(wallet.open(call));
  const second = await demo.present(wallet.open(call));
  assert.deepEqual(await wallet.check(call, { payer: first.payer, recipient: second.recipient }), denied);
  assert.deepEqual(await wallet.check(call, first), allowed);
});

test('two approved tenants stay isolated but cannot independently spend the same asset nonce', async t => {
  const first = await scenario();
  t.after(first.close);
  const second = await first.enrolTenant('issuer_B', 'wallet_B');
  const a = first.wallet();
  const b = second.wallet();
  const call = first.call();
  const left = await first.present(a.open(call));
  const right = await second.present(b.open(call));
  assert.deepEqual(await b.check(call, left), denied);
  assert.deepEqual(await a.check(call, right), denied);
  assert.deepEqual(await a.check(call, left), allowed);
  assert.deepEqual(await b.check(call, right), denied);
  a.revoke();
  const next = first.call({ nonce: '2' });
  assert.deepEqual(await b.check(next, await second.present(b.open(next))), allowed);
});

test('the holder cannot change the tenant, audience, issuer, versions, call envelope or named parties', async t => {
  const demo = await scenario();
  t.after(demo.close);
  const wallet = demo.wallet();
  const call = demo.call();
  const proofs = await demo.present(wallet.open(call));
  const other = '0x' + '8'.repeat(40);
  for (const request of [
    { ...call, chainId: 1 }, { ...call, value: 1 }, { ...call, from: other }, { ...call, to: other },
    { ...call, data: call.data + '00' }, { ...call, operation: 'delegatecall' },
    { ...call, calls: [call] }, { ...call, authorizationList: [] },
    demo.call({ to: other }), demo.call({ from: other }), demo.call({ executor: other }),
    demo.call({ issuerEpoch: 2 }), demo.call({ amount: '101' }),
    demo.call({ policyVersion: 8 }), demo.call({ dataVersion: 9 }),
  ]) assert.equal(wallet.open(request), null);
  for (const change of [
    { tenant: 'issuer_B' }, { audience: 'wallet_B' }, { issuerKey: (await authority()).publicKey },
    { release: { ...release, data_version: 'f'.repeat(64) } },
    { release: { ...release, policy_version: 'f'.repeat(64) } },
    { release: { ...release, root: '0x' + 'f'.repeat(64) } },
  ]) assert.deepEqual(await demo.wallet(change).check(call, proofs), denied);
  assert.deepEqual(await wallet.check(demo.call({ amount: '99' }), proofs), denied);
  assert.deepEqual(await wallet.check(demo.call({ nonce: '1' }), proofs), denied);
  assert.deepEqual(await wallet.check(call, { payer: proofs.recipient, recipient: proofs.payer }), denied);
  assert.deepEqual(await wallet.check(call, proofs), allowed);
});

test('a prior good health receipt, partial collection, timeout or changed call cannot authorize another use', async t => {
  const demo = await scenario();
  t.after(demo.close);
  let old;
  const original = demo.wallet({ read(request) {
    old = responseFor(request);
    return old.clone();
  } });
  const call = demo.call();
  assert.deepEqual(await original.check(call, await demo.present(original.open(call))), allowed);
  const next = demo.call({ nonce: '1' });
  const proofs = await demo.present(original.open(next));
  let reads = 0;
  for (const read of [
    () => old.clone(),
    request => responseFor(request, { source_complete: false }),
    request => responseFor(request, { attempt_status: 'started' }),
    request => responseFor(request, { attempt_status: 'failed' }),
    () => { throw new Error('offline'); },
    () => new Response(null, { status: 504 }),
    request => {
      next.data = demo.call({ nonce: '2' }).data;
      return responseFor(request);
    },
  ]) {
    const probe = demo.wallet({ read: request => {
      reads++;
      return read(request);
    } });
    assert.deepEqual(await probe.check(next, proofs), denied);
  }
  assert.equal(reads, 7);
  assert.deepEqual(await demo.wallet().check(demo.call({ nonce: '1' }), proofs), allowed);
});

test('withdrawal of the recipient or delegation during the live check survives reopening the wallet', async t => {
  for (const mode of ['qualification', 'delegation']) {
    const demo = await scenario();
    t.after(demo.close);
    const call = demo.call();
    let withdrawn = false;
    const wallet = demo.wallet({ read(request) {
      if (mode === 'qualification') demo.withdraw();
      else demo.wallet().revoke();
      withdrawn = true;
      return responseFor(request);
    } });
    const proofs = await demo.present(wallet.open(call));
    assert.deepEqual(await wallet.check(call, proofs), denied);
    assert.equal(withdrawn, true);
    assert.deepEqual(await demo.wallet().check(call, proofs), denied);
    const fresh = demo.wallet();
    if (mode === 'delegation') assert.equal(fresh.open(demo.call({ nonce: '2' })), null);
    else assert.deepEqual(await fresh.check(call, await demo.present(fresh.open(call))), denied);
  }
});

test('both challenges must remain fresh until the source check completes', async t => {
  const demo = await scenario();
  t.after(demo.close);
  const call = demo.call();
  let now = instant;
  const wallet = demo.wallet({ clock: () => now, read(request) {
    now += 1000;
    return responseFor(request, { checked_at: new Date(now).toISOString() });
  } });
  const proofs = await demo.present(wallet.open(call));
  now += 59_000;
  assert.deepEqual(await wallet.check(call, proofs), denied);
  assert.equal(now, instant + 60_000);
});
