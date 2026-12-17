import assert from 'node:assert/strict';
import test from 'node:test';
import { rehearse, scenario } from './rehearse-credential-pilot.mjs';
import { instant, release, responseFor } from './credential-pilot/synthetic-health.mjs';
import { authority } from './credential-pilot/credential.mjs';

const allowed = { eligible: true, transactionAuthorized: false };
const denied = { eligible: false, transactionAuthorized: false };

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
