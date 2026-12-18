import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile, fork } from 'node:child_process';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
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
    const proofs = await demo.present(call, left.open(call));
    const checks = await Promise.all([left.check(call, proofs), right.check(call, proofs)]);
    assert.equal(reads, 2);
    assert.equal(checks.filter(item => item.eligible).length, 1);
    assert.ok(checks.every(item => item.transactionAuthorized === false));
    assert.equal(peer.prepare('SELECT count(*) AS n FROM challenge').get().n, 0);
    const later = demo.call({ nonce: '4' });
    const pending = await demo.present(later, right.open(later));
    const tables = peer.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all();
    const allowedTables = [
      'challenge', 'issuance_claim', 'issuer_pin', 'pilot_closed', 'pilot_pending', 'qualification', 'retired', 'retired_issuer',
    ];
    assert.deepEqual(tables.map(item => item.name), allowedTables);
    for (const name of allowedTables) {
      for (const row of peer.prepare('SELECT * FROM ' + name).all()) {
        for (const [key, value] of Object.entries(row)) {
          if (key === 'status') assert.equal(value, 'active');
          else if (['revision', 'issued', 'expires', 'checked'].includes(key)) assert.ok(Number.isSafeInteger(value));
          else {
            assert.ok(['nonce', 'account', 'target', 'handle', 'pair', 'slot', 'issuer', 'domain', 'grant_slot'].includes(key));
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
    const awaiting = await demo.present(fresh, demo.wallet().open(fresh));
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

test('lifecycle CLI prints fixed offline checks only and never grants transaction authority', async () => {
  const script = fileURLToPath(new URL('./rehearse-credential-pilot.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script, '--lifecycle'], {
    env: {}, windowsHide: true, timeout: 45_000,
  });
  assert.deepEqual(JSON.parse(stdout), {
    synthetic: true, transactionAuthorized: false,
    checks: {
      noSubdelegation: true, unsignedOnly: true, intentBound: true, separateConsent: true,
      payerWithdrawal: true, recipientWithdrawal: true, freshConsent: true,
      inFlightRotation: true, oldIssuerRetired: true, spentNoncePreserved: true, replacementAccepted: true,
      expiredPairErased: true, onePartyStale: true, oldProofBlocked: true, delegationClosed: true,
    },
  });
});

test('a canonical PilotAsset request consumes two independent proofs and one local payer nonce', async t => {
  const demo = await scenario();
  t.after(demo.close);
  const wallet = demo.wallet();
  const call = demo.call();
  assert.equal(call.data.slice(0, 10), '0x643cc0f7');
  const proofs = await demo.present(call, wallet.open(call));
  const checks = await Promise.all([wallet.check(call, proofs), wallet.check(call, proofs)]);
  assert.equal(checks.filter(result => result.eligible).length, 1);
  assert.ok(checks.every(result => result.transactionAuthorized === false));
  const restarted = demo.wallet();
  assert.deepEqual(await restarted.check(call, proofs), denied);
  assert.equal(restarted.open(demo.call({ amount: '99' })), null);
  const next = demo.call({ nonce: '1' });
  assert.deepEqual(await restarted.check(next, await demo.present(next, restarted.open(next))), allowed);
});

test('a local proposal may not carry a transaction signature or an extra delegation', async t => {
  const demo = await scenario();
  t.after(demo.close);
  const wallet = demo.wallet();
  for (const signed of [demo.call({ payerSignature: '0xab' }), demo.call({ issuerSignature: '0xcd' })]) {
    assert.equal(wallet.open(signed), null);
  }
  const call = demo.call();
  const pair = await demo.present(call, wallet.open(call));
  assert.deepEqual(await wallet.check(call, { ...pair, delegate: true }), denied);
  assert.deepEqual(await wallet.check(call, pair), allowed);
});

test('holders independently confirm their own exact terms and can withhold consent', async t => {
  const reviewed = [];
  let payerAllows = false;
  let recipientAllows = false;
  const demo = await scenario({ approvals: {
    payer: terms => { reviewed.push(terms); return payerAllows; },
    recipient: terms => { reviewed.push(terms); return recipientAllows; },
  } });
  t.after(demo.close);
  const wallet = demo.wallet();
  const call = demo.call();
  const pair = wallet.open(call);
  assert.equal(await demo.payer(demo.call({ amount: '99' }), pair.payer), null);
  assert.equal(await demo.recipient(call, pair.payer), null);
  assert.equal(await demo.payer(call, { ...pair.payer, delegate: true }), null);
  assert.equal(reviewed.length, 0);
  assert.equal(await demo.payer(call, pair.payer), null);
  assert.equal(await demo.recipient(call, pair.recipient), null);
  assert.deepEqual(reviewed.map(item => item.role), ['payer', 'recipient']);
  for (const terms of reviewed) {
    assert.equal(Object.isFrozen(terms), true);
    assert.equal(terms.amount, '100');
    assert.equal(terms.to, '0x' + '3'.repeat(40));
    assert.equal(terms.executor, '0x' + '4'.repeat(40));
    assert.equal(terms.deadline, String(instant / 1000 + 240));
    assert.equal(terms.transactionAuthorized, false);
    for (const key of ['handle', 'subject', 'holder', 'signature', 'proof']) assert.equal(key in terms, false);
  }
  payerAllows = true;
  const payer = await demo.payer(call, pair.payer);
  assert.deepEqual(await wallet.check(call, { payer }), denied);
  recipientAllows = true;
  const recipient = await demo.recipient(call, pair.recipient);
  assert.deepEqual(await wallet.check(call, { payer, recipient }), allowed);
});

test('a challenge opened on another root or block gets neither consent nor withdrawal from either holder', async t => {
  let prompts = 0;
  const confirm = () => { prompts++; return true; };
  const demo = await scenario({ approvals: { payer: confirm, recipient: confirm } });
  t.after(demo.close);
  const call = demo.call();
  for (const field of ['root', 'block_hash']) {
    const swapped = { ...release, [field]: '0x' + 'f'.repeat(64) };
    const foreign = demo.wallet({ release: swapped });
    const pair = foreign.open(call);
    assert.ok(pair);
    for (const role of ['payer', 'recipient']) {
      assert.equal(Boolean(await demo[role](call, pair[role])), false);
      assert.equal(Boolean(await demo.cancel(role, call, pair[role])), false);
    }
  }
  assert.equal(prompts, 0);
  const wallet = demo.wallet();
  const fresh = await demo.present(call, wallet.open(call));
  assert.equal(prompts, 2);
  assert.deepEqual(await wallet.check(call, fresh), allowed);
});

test('either holder can withdraw pending consent without granting execution or changing another tenant', async t => {
  for (const role of ['payer', 'recipient']) {
    const demo = await scenario({ temporaryFile: true });
    t.after(demo.close);
    const other = await demo.enrolTenant('other', 'wallet_B');
    const call = demo.call();
    const wallet = demo.wallet();
    const pair = wallet.open(call);
    const approved = await demo.present(call, pair);
    const competing = await demo.present(call, wallet.open(call));
    const independentlyApproved = await other.present(call, other.wallet().open(call));
    const withdrawal = await demo.cancel(role, call, pair[role]);
    const refused = { cancelled: false, transactionAuthorized: false };
    assert.deepEqual(await wallet.cancel(call, pair, role, approved[role]), refused);
    const substituted = { ...pair, [role]: { ...pair[role], revision: pair[role].revision + 1 } };
    assert.deepEqual(await wallet.cancel(call, substituted, role, withdrawal), refused);
    assert.deepEqual(await wallet.cancel(demo.call({ amount: '99' }), pair, role, withdrawal), refused);
    assert.deepEqual(await other.wallet().cancel(call, pair, role, withdrawal), refused);
    assert.deepEqual(await wallet.check(call, { ...approved, [role]: withdrawal }), denied);
    let cancelled;
    const checking = demo.wallet({ async read(request) {
      cancelled = await wallet.cancel(call, pair, role, withdrawal);
      return responseFor(request);
    } });
    assert.deepEqual(await checking.check(call, approved), denied);
    assert.deepEqual(cancelled, { cancelled: true, transactionAuthorized: false });
    demo.restart();
    assert.deepEqual(await demo.wallet().check(call, approved), denied);
    assert.deepEqual(await demo.wallet().check(call, competing), denied);
    assert.deepEqual(await demo.wallet().cancel(call, pair, role, withdrawal), refused);
    assert.deepEqual(await other.wallet().check(call, independentlyApproved), allowed);
    const fresh = demo.call({ nonce: '1' });
    assert.deepEqual(await demo.wallet().check(fresh, await demo.present(fresh, demo.wallet().open(fresh))), allowed);
  }
});

test('an unchanged intent cannot combine presentations from separate challenges', async t => {
  const demo = await scenario();
  t.after(demo.close);
  const wallet = demo.wallet();
  const call = demo.call();
  const first = await demo.present(call, wallet.open(call));
  const second = await demo.present(call, wallet.open(call));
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
  const left = await first.present(call, a.open(call));
  const right = await second.present(call, b.open(call));
  assert.deepEqual(await b.check(call, left), denied);
  assert.deepEqual(await a.check(call, right), denied);
  assert.deepEqual(await a.check(call, left), allowed);
  assert.deepEqual(await b.check(call, right), denied);
  a.revoke();
  const next = first.call({ nonce: '2' });
  assert.deepEqual(await b.check(next, await second.present(next, b.open(next))), allowed);
});

test('cleanup erases expired sessions, preserves tombstones and cannot revive a spent nonce', async t => {
  const demo = await scenario({ temporaryFile: true });
  t.after(demo.close);
  const db = demo.connect();
  const wallet = demo.wallet();
  const call = demo.call();
  const count = () => [
    db.prepare('SELECT count(*) AS n FROM challenge').get().n,
    db.prepare('SELECT count(*) AS n FROM pilot_pending').get().n,
  ];
  const pair = wallet.open(call);
  const proofs = await demo.present(call, pair);
  for (const side of ['payer', 'recipient']) {
    assert.equal(db.prepare('SELECT 1 FROM challenge WHERE nonce=?').get(pair[side].nonce), undefined);
    assert.equal(db.prepare('SELECT 1 FROM qualification WHERE handle=?').get(proofs[side].handle), undefined);
  }
  assert.ok(wallet.open(demo.call({ amount: '99' })));
  assert.deepEqual(count(), [4, 2]);
  assert.deepEqual(await wallet.check(call, proofs), allowed);
  assert.deepEqual(count(), [0, 0]);
  const next = demo.call({ nonce: '1' });
  const pending = await demo.present(next, wallet.open(next));
  assert.ok(wallet.open(demo.call({ nonce: '2', deadline: instant / 1000 + 10 })));
  demo.advance(10);
  wallet.prune();
  assert.deepEqual(count(), [2, 1]);
  demo.advance(50);
  wallet.prune();
  assert.deepEqual(count(), [0, 0]);
  assert.deepEqual(await wallet.check(next, pending), denied);
  demo.advance(240);
  wallet.prune();
  assert.equal(db.prepare('SELECT count(*) AS n FROM qualification WHERE handle IS NOT NULL').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM retired').get().n, 2);
  demo.restart();
  assert.deepEqual(await demo.wallet({ clock: () => instant }).check(next, pending), denied);
  assert.equal(await demo.retryGrant(), false);
  const rotated = await demo.rotateIssuer();
  const validAfter = instant / 1000 + 300;
  const fresh = { validAfter, deadline: validAfter + 240 };
  assert.equal(rotated.wallet().open(demo.call(fresh)), null);
  const newCall = demo.call({ ...fresh, nonce: '2' });
  assert.deepEqual(await rotated.wallet().check(newCall, await rotated.present(newCall, rotated.wallet().open(newCall))), allowed);
});

test('in-flight issuer rotation denies old connections and cannot reset trust after restart', async t => {
  const demo = await scenario({ temporaryFile: true });
  t.after(demo.close);
  const independent = await demo.enrolTenant('issuer_B', 'wallet_B');
  const peer = demo.wallet({ db: demo.connect() });
  const call = demo.call();
  const old = await demo.present(call, peer.open(call));
  const other = demo.call({ nonce: '2' });
  const valid = await independent.present(other, independent.wallet().open(other));
  let successor;
  const rotating = demo.wallet({ async read(request) {
    successor = await demo.rotateIssuer();
    return responseFor(request);
  } });
  assert.deepEqual(await rotating.check(call, old), denied);
  assert.equal(peer.open(call), null);
  assert.deepEqual(await peer.check(call, old), denied);
  demo.restart();
  assert.equal(demo.wallet().open(call), null);
  assert.equal(await demo.retryGrant(10), false);
  assert.deepEqual(await successor.wallet().check(call, old), denied);
  const fresh = await successor.present(call, successor.wallet().open(call));
  assert.deepEqual(await successor.wallet().check(call, fresh), allowed);
  successor.retireIssuer();
  demo.restart();
  assert.equal(successor.wallet().open(other), null);
  assert.equal(await successor.retryGrant(11), false);
  assert.deepEqual(await independent.wallet().check(other, valid), allowed);
});

test('the holder cannot change the tenant, audience, issuer, versions, call envelope or named parties', async t => {
  const demo = await scenario();
  t.after(demo.close);
  const wallet = demo.wallet();
  const call = demo.call();
  const proofs = await demo.present(call, wallet.open(call));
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
  assert.deepEqual(await original.check(call, await demo.present(call, original.open(call))), allowed);
  const next = demo.call({ nonce: '1' });
  const proofs = await demo.present(next, original.open(next));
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
    const proofs = await demo.present(call, wallet.open(call));
    assert.deepEqual(await wallet.check(call, proofs), denied);
    assert.equal(withdrawn, true);
    assert.deepEqual(await demo.wallet().check(call, proofs), denied);
    const fresh = demo.wallet();
    if (mode === 'delegation') assert.equal(fresh.open(demo.call({ nonce: '2' })), null);
    else assert.deepEqual(await fresh.check(call, await demo.present(call, fresh.open(call))), denied);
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
  const proofs = await demo.present(call, wallet.open(call));
  now += 59_000;
  assert.deepEqual(await wallet.check(call, proofs), denied);
  assert.equal(now, instant + 60_000);
  // The source check crossed the retention deadline. An old clock cannot recover this pair.
  assert.deepEqual(await demo.wallet().check(call, proofs), denied);
});
