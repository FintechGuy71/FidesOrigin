import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { authority, present, Verifier } from './credential.mjs';
import { issueForGrant } from './issuer.mjs';
import { instant, release, responseFor } from './synthetic-health.mjs';

const product = {
  tenant: 'issuer_A', audience: 'wallet_A', chainId: 11155111, action: 'transfer',
  asset: '0x' + 'a'.repeat(40), wallet: '0x' + 'b'.repeat(40),
};
const checked = instant / 1000;
const target = { ...product, policy: release.policy_version, data: release.data_version, intent: '0x' + 'f'.repeat(64) };

test('a grant cannot establish trust and rotation burns the old issuer and revisions in one scope', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const old = await authority();
  const next = await authority();
  const holder = generateKeyPairSync('ed25519');
  const subject = randomBytes(32).toString('hex');
  const request = (keys, revision) => issueForGrant({
    db, keys, release, clock: () => instant, read: request => responseFor(request),
    grant: () => ({ product, holder: holder.publicKey, checked, revision, status: 'active' }),
  }, subject);
  const original = new Verifier(db, old.publicKey, () => checked);
  const replacement = new Verifier(db, next.publicKey, () => checked);
  assert.equal(Boolean(await request(old, 1)), false);
  assert.throws(() => original.challenge(target));
  assert.equal(original.pinIssuer(product), true);
  assert.equal(original.pinIssuer(product), true);
  assert.throws(() => replacement.pinIssuer(product));
  assert.equal(Boolean(await request(next, 1)), false);
  const card = await request(old, 1);
  const proof = await present(card, holder.privateKey, original.challenge(target));
  assert.throws(() => original.rotateIssuer(product, old.publicKey));
  assert.throws(() => original.rotateIssuer(product, new Uint8Array(96)));
  const stillValid = await present(card, holder.privateKey, original.challenge(target));
  const infinity = new Uint8Array(96);
  infinity[0] = 0xc0;
  for (const invalid of [new Uint8Array(96).fill(1), infinity, new Uint8Array(96).fill(0xff)]) {
    assert.throws(() => original.rotateIssuer(product, invalid));
    const untrusted = new Verifier(db, invalid, () => checked);
    assert.throws(() => untrusted.pinIssuer({ ...product, tenant: 'unused' }));
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM retired_issuer').get().n, 0);
  assert.equal((await original.check(target, stillValid)).eligible, true);
  assert.equal(original.rotateIssuer(product, next.publicKey), true);
  assert.throws(() => original.challenge(target));
  assert.throws(() => original.update(product, card.handle, 2, 'active', checked));
  assert.equal(Boolean(await request(old, 2)), false);
  assert.equal(Boolean(await request(next, 1)), false);
  assert.equal((await original.check(target, proof)).eligible, false);
  assert.equal((await replacement.check(target, proof)).eligible, false);
  assert.throws(() => replacement.rotateIssuer(product, old.publicKey));
  const current = await request(next, 2);
  const fresh = await present(current, holder.privateKey, replacement.challenge(target));
  assert.equal((await replacement.check(target, fresh)).eligible, true);
  replacement.retireIssuer(product);
  assert.throws(() => original.pinIssuer(product));
  assert.throws(() => replacement.pinIssuer(product));
  assert.equal(Boolean(await request(next, 3)), false);
});

test('a mismatched withdrawal cannot erase a pending check or poison another tenant', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const keys = await authority();
  const verifier = new Verifier(db, keys.publicKey, () => checked);
  async function enroll(input) {
    verifier.pinIssuer(input);
    const holder = generateKeyPairSync('ed25519');
    const card = await issueForGrant({
      db, keys, release, clock: () => instant, read: request => responseFor(request),
      grant: () => ({ product: input, holder: holder.publicKey, revision: 1, checked, status: 'active' }),
    }, randomBytes(32).toString('hex'));
    const request = { ...target, ...input };
    return {
      handle: card.handle, request,
      proof: () => present(card, holder.privateKey, verifier.challenge(request)),
    };
  }
  const other = { ...product, tenant: 'issuer_B' };
  const first = await enroll(product);
  const second = await enroll(other);
  const a = await first.proof();
  const b = await second.proof();
  const unknown = { ...product, wallet: '0x' + 'c'.repeat(40) };
  for (const status of ['revoked', 'suspended']) {
    assert.throws(() => verifier.update(product, second.handle, 2, status, checked));
    assert.throws(() => verifier.update(unknown, first.handle, 2, status, checked));
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM retired').get().n, 0);
  assert.equal((await verifier.check(first.request, a)).eligible, true);
  assert.equal((await verifier.check(second.request, b)).eligible, true);
  const pending = await second.proof();
  verifier.update(other, second.handle, 2, 'revoked', checked);
  assert.equal((await verifier.check(second.request, pending)).eligible, false);
  assert.throws(() => verifier.challenge(second.request));
  assert.equal((await verifier.check(first.request, await first.proof())).eligible, true);
});

test('the synthetic issuer issues once for the trusted holder across simultaneous retries and verifier restart', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const keys = await authority();
  const holder = generateKeyPairSync('ed25519');
  const subject = randomBytes(32).toString('hex');
  const grant = { product, holder: holder.publicKey, checked, revision: 1, status: 'active' };
  new Verifier(db, keys.publicKey, () => checked).pinIssuer(product);
  const input = { db, keys, release, clock: () => instant, grant: () => grant, read: request => responseFor(request) };
  const pair = await Promise.all([issueForGrant(input, subject), issueForGrant(input, subject)]);
  assert.equal(pair.filter(Boolean).length, 1);
  assert.equal(await issueForGrant(input, subject), null);
  const verifier = new Verifier(db, keys.publicKey, () => checked);
  const proof = await present(pair.find(Boolean), holder.privateKey, verifier.challenge(target));
  assert.ok(!JSON.stringify(proof).includes(subject));
  assert.deepEqual(await verifier.check(target, proof), {
    eligible: true, revision: 1, transactionAuthorized: false,
  });
});

test('a failed source or a grant withdrawn while checking cannot reach the credential signer', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const keys = await authority();
  const holder = generateKeyPairSync('ed25519');
  const approval = { product, holder: holder.publicKey, revision: 1, checked, status: 'active' };
  const subject = randomBytes(32).toString('hex');
  const verifier = new Verifier(db, keys.publicKey, () => checked);
  verifier.pinIssuer(product);
  for (const change of [
    { status: 'suspended' }, { status: 'revoked' }, { checked: checked - 300 },
    { revision: 2 }, { holder: generateKeyPairSync('ed25519').publicKey },
    { product: { ...product, tenant: 'issuer_B' } },
    { product: { ...product, audience: 'operator_B' } },
  ]) {
    let current = approval;
    const card = await issueForGrant({
      db, keys, release, clock: () => instant, grant: () => current,
      read(request) {
        current = { ...approval, ...change };
        return responseFor(request);
      },
    }, subject);
    assert.equal(card, null);
  }
  const approved = { db, keys, release, grant: () => approval, clock: () => instant };
  for (const read of [
    () => { throw new Error('issuer disconnected'); },
    request => responseFor(request, { attempt_status: 'failed' }),
    request => responseFor(request, { status: 'stop' }),
  ]) assert.equal(await issueForGrant({ ...approved, read }, subject), null);
  assert.throws(() => verifier.challenge(target));
  const active = { ...approved, read: request => responseFor(request) };
  const changedKeys = { ...keys };
  const rotated = await authority();
  const changed = await issueForGrant({
    ...active, keys: changedKeys,
    read(request) {
      Object.assign(changedKeys, rotated);
      return responseFor(request);
    },
  }, subject);
  assert.equal(Boolean(changed), false);
  const card = await issueForGrant(active, subject);
  assert.ok(card);
  verifier.update(product, card.handle, 2, 'revoked', checked);
  assert.equal(await issueForGrant(active, subject), null);
  assert.equal(await issueForGrant({ ...active, grant: () => ({ ...approval, revision: 2 }) }, subject), null);
});
