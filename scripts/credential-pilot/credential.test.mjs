import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { authority, issue, present, targetDigest, Verifier } from './credential.mjs';

const keys = await authority();
const holder = generateKeyPairSync('ed25519');
const scope = {
  tenant: 'issuer_A', audience: 'wallet_A', chainId: 31337,
  asset: '0x' + 'a'.repeat(40), wallet: '0x' + 'b'.repeat(40), action: 'transfer',
};
const target = { ...scope, policy: 'policy-1', data: 'data-1', intent: '0x' + 'f'.repeat(64) };
const start = 1800000000;
const subject = randomBytes(32).toString('hex');
const claim = await issue(keys, holder.publicKey, scope, subject, start);
const db = new DatabaseSync(':memory:');
let now = start;
const verifier = new Verifier(db, keys.publicKey, () => now);
verifier.pinIssuer(scope);
const refresh = (serial, status = 'active') => verifier.update(scope, claim.handle, serial, status, now);
refresh(1);

test('single-holder targets retain v1 and never silently discard a supplied snapshot', () => {
  const input = ['qualification-request-v1', scope.tenant, scope.audience, scope.chainId, scope.asset,
    scope.wallet, scope.action, target.policy, target.data, target.intent];
  const original = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  assert.equal(targetDigest(target), original);
  assert.notEqual(targetDigest({ ...target, snapshot: 'a'.repeat(64) }), original);
  assert.throws(() => targetDigest({ ...target, snapshot: null }));
});

test('real BBS proof hides the local subject and can only satisfy the issued challenge once', async () => {
  const challenge = verifier.challenge(target);
  const proof = await present(claim, holder.privateKey, challenge);
  assert.equal(JSON.stringify(proof).includes(subject), false);
  assert.equal(Object.hasOwn(proof, 'messages'), false);
  assert.notEqual(proof.proof, (await present(claim, holder.privateKey, challenge)).proof);
  const both = await Promise.all([verifier.check(target, proof), verifier.check(target, proof)]);
  assert.equal(both.filter(r => r.eligible).length, 1);
  assert.ok(both.every(r => r.transactionAuthorized === false));
  assert.equal((await new Verifier(db, keys.publicKey, () => now).check(target, proof)).eligible, false);
});

test('intent, chain, tenant, verifier, proof, wallet and policy are bound', async () => {
  const p = await present(claim, holder.privateKey, verifier.challenge(target));
  for (const [key, value] of Object.entries({
    tenant: 'issuer_B', wallet: scope.asset, asset: scope.wallet, audience: 'wallet_B',
    intent: '0x' + '0'.repeat(64), chainId: 11155111, policy: 'policy-2', data: 'data-2',
  })) assert.equal((await verifier.check({ ...target, [key]: value }, p)).eligible, false);
  for (const change of [{ handle: subject }, { proof: 'deadbeef' }, { nonce: subject }, { bypass: true }]) {
    assert.equal((await verifier.check(target, { ...p, ...change })).eligible, false);
  }
  const wrong = await present(claim, generateKeyPairSync('ed25519').privateKey, verifier.challenge(target));
  assert.equal((await verifier.check(target, wrong)).eligible, false);
  const outsider = new Verifier(db, (await authority()).publicKey, () => now);
  assert.equal((await outsider.check(target, p)).eligible, false);
  assert.equal((await verifier.check(target, p)).eligible, true);
});

test('two qualifications and local delegation are consumed together or rolled back together', async t => {
  const store = new DatabaseSync(':memory:');
  t.after(() => store.close());
  const paired = new Verifier(store, keys.publicKey, () => start);
  paired.pinIssuer(scope);
  const receiving = { ...scope, wallet: '0x' + 'c'.repeat(40) };
  const receiver = generateKeyPairSync('ed25519');
  const card = await issue(keys, receiver.publicKey, receiving, randomBytes(32).toString('hex'), start);
  paired.update(scope, claim.handle, 1, 'active', start);
  paired.update(receiving, card.handle, 1, 'active', start);
  const to = { ...target, ...receiving };
  const payer = { target, proof: await present(claim, holder.privateKey, paired.challenge(target)) };
  const recipient = { target: to, proof: await present(card, receiver.privateKey, paired.challenge(to)) };
  const gate = { preflight: async () => true, reserve: () => true };
  assert.equal((await paired.checkPair(payer, recipient, { ...gate, reserve: () => false })).eligible, false);
  assert.equal((await paired.checkPair(payer, recipient, { ...gate, preflight: async () => false })).eligible, false);
  assert.equal((await paired.checkPair(payer, payer, gate)).eligible, false);
  const attempts = await Promise.all([
    paired.checkPair(payer, recipient, gate), paired.checkPair(payer, recipient, gate),
  ]);
  assert.equal(attempts.filter(result => result.eligible).length, 1);
  assert.ok(attempts.every(result => result.transactionAuthorized === false));
  assert.equal((await paired.check(target, payer.proof)).eligible, false);
  assert.equal((await paired.check(to, recipient.proof)).eligible, false);
});

test('one proof key cannot consent on behalf of both distinct wallets', async t => {
  const store = new DatabaseSync(':memory:');
  t.after(() => store.close());
  const paired = new Verifier(store, keys.publicKey, () => start);
  paired.pinIssuer(scope);
  const receiver = { ...scope, wallet: '0x' + 'd'.repeat(40) };
  const to = { ...target, ...receiver };
  const card = await issue(keys, holder.publicKey, receiver, randomBytes(32).toString('hex'), start);
  paired.update(scope, claim.handle, 1, 'active', start);
  paired.update(receiver, card.handle, 1, 'active', start);
  const payer = { target, proof: await present(claim, holder.privateKey, paired.challenge(target)) };
  const recipient = { target: to, proof: await present(card, holder.privateKey, paired.challenge(to)) };
  let contacted = false;
  const verdict = await paired.checkPair(payer, recipient, {
    preflight() { contacted = true; return true; }, reserve: () => true,
  });
  assert.equal(verdict.eligible, false);
  assert.equal(contacted, false);
});

test('freshness, challenge expiry, rotation, suspension and irrevocable withdrawal', async () => {
  const delayed = await present(claim, holder.privateKey, verifier.challenge(target));
  now += 61;
  assert.equal((await verifier.check(target, delayed)).eligible, false);
  const fresh = async () => present(claim, holder.privateKey, verifier.challenge(target));
  refresh(2);
  const pending = await fresh();
  refresh(3, 'suspended');
  assert.equal((await verifier.check(target, pending)).eligible, false);
  refresh(4);
  assert.equal((await verifier.check(target, pending)).eligible, false);
  assert.throws(() => refresh(3));
  assert.equal((await verifier.check(target, await fresh())).eligible, true);
  now += 299;
  const nearlyStale = await fresh();
  now += 1;
  assert.equal((await verifier.check(target, nearlyStale)).eligible, false);
  assert.throws(() => verifier.challenge(target));
  assert.throws(() => refresh(5));
  refresh(5, 'revoked');
  assert.throws(() => refresh(6));
  assert.throws(() => verifier.challenge(target));
});

test('local-only pilot bounds reject mainnet or unrecognized inputs', async () => {
  for (const change of [{chainId: 1}, {action: 'approve'}, {name: 'synthetic'}]) {
    await assert.rejects(issue(keys, holder.publicKey, {...scope, ...change}, subject, start));
  }
  assert.throws(() => verifier.challenge({...target, intent: 'not-a-digest'}));
});

test('a proof cannot be relabeled by a holder, even with a valid local signature', async () => {
  const other = { ...scope, audience: 'partner_C' };
  verifier.pinIssuer(other);
  const next = { ...target, ...other };
  const replacement = await issue(keys, holder.publicKey, other, subject, now);
  verifier.update(other, replacement.handle, 1, 'active', now);
  const req = verifier.challenge(next);
  const forged = await present(claim, holder.privateKey, req);
  assert.equal((await verifier.check(next, { ...forged, handle: replacement.handle })).eligible, false);
  const actual = await present(replacement, holder.privateKey, req);
  assert.equal((await verifier.check(next, actual)).eligible, true);
  const old = await present(replacement, holder.privateKey, verifier.challenge(next));
  const rotatedKey = generateKeyPairSync('ed25519');
  const rotated = await issue(keys, rotatedKey.publicKey, other, subject, now);
  verifier.update(other, rotated.handle, 2, 'active', now);
  assert.throws(() => verifier.update(other, replacement.handle, 3, 'active', now));
  assert.equal((await verifier.check(next, old)).eligible, false);
  for (let revision = 3; revision <= 16; revision++) {
    now += 250;
    verifier.update(other, rotated.handle, revision, 'active', now);
  }
  now += 99;
  const expired = await present(rotated, rotatedKey.privateKey, verifier.challenge(next));
  now++;
  assert.throws(() => verifier.update(other, rotated.handle, 17, 'active', now));
  assert.throws(() => verifier.challenge(next));
  assert.equal((await verifier.check(next, expired)).eligible, false);
});
