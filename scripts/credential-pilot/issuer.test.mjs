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

test('the synthetic issuer issues once for the trusted holder across simultaneous retries and verifier restart', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const keys = await authority();
  const holder = generateKeyPairSync('ed25519');
  const subject = randomBytes(32).toString('hex');
  const grant = { product, holder: holder.publicKey, checked, revision: 1, status: 'active' };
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
  assert.equal(verifier.challenge(target).revision, 0);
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
