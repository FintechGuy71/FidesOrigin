import { createHash } from 'node:crypto';
import { issue, productDigest, Verifier } from './credential.mjs';
import { checkIssuance } from './issuance.mjs';

function grantDigest({ product, holder, revision, status, checked }, now, issuerKey, release) {
  if (product.chainId !== 11155111 || status !== 'active' || holder.type !== 'public' ||
      holder.asymmetricKeyType !== 'ed25519' || !Number.isSafeInteger(revision) || revision <= 0 ||
      !Number.isSafeInteger(checked) || checked > now || checked <= now - 300) {
    throw new Error('Inactive synthetic grant');
  }
  return createHash('sha256').update(JSON.stringify([
    'qualification-enrolment-v1', Buffer.from(issuerKey).toString('hex'), productDigest(product), revision,
    release.data_version, release.policy_version, release.block_hash, release.root,
    holder.export({ type: 'spki', format: 'der' }).toString('hex'),
  ])).digest('hex');
}

/**
 * Internal, synthetic issuer only. The trusted grant callback controls the
 * holder key and complete product scope. A holder cannot submit either.
 * Returned card material belongs exclusively to the local holder.
 */
export async function issueForGrant({ db, keys, release, read, grant, clock }, subject) {
  try {
    const time = () => Math.floor(clock() / 1000);
    const start = time();
    const state = grant();
    const scopeDigest = grantDigest(state, start, keys.publicKey, release);
    const stillActive = () => grantDigest(grant(), time(), keys.publicKey, release) === scopeDigest;
    const { holder, revision, checked } = state;
    const product = Object.freeze({ ...state.product });
    const expires = (start + 3600) * 1000;
    if (!await checkIssuance({ release, scopeDigest, expires, clock }, read)) return null;
    const verifier = new Verifier(db, keys.publicKey, time);
    if (!stillActive() || !verifier.reserveIssuance(product, revision, checked)) return null;
    const card = await issue(keys, holder, product, subject, start);
    if (!stillActive() || time() < start || clock() >= expires) return null;
    verifier.update(product, card.handle, revision, 'active', checked, card.end);
    return card;
  } catch {
    // No secret, source error, proof, key or request data leaves the boundary.
    return null;
  }
}
