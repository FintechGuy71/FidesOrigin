// Private, offline qualification pilot. No RPC, transaction or production key path.
// Only the trusted operator may provision or rotate issuer pins and update status.
import { createHash, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { createRequire } from 'node:module';
import * as bbs from '@digitalbazaar/bbs-signatures';

// Resolve the same locked public decoder that the BBS package uses, including
// under pnpm isolation where the workspace may have a different Noble version.
const bbsRequire = createRequire(import.meta.resolve('@digitalbazaar/bbs-signatures'));
const { bls12_381 } = bbsRequire('@noble/curves/bls12-381.js');
const ciphersuite = bbs.CIPHERSUITES.BLS12381_SHA256;
const header = Buffer.from('FidesOrigin/qualification-pilot/v1');
const exposed = [0, 1, 2, 3, 4];
const bytes = v => Buffer.from(JSON.stringify(v));
const hex = b => Buffer.from(b).toString('hex');
const digest = v => createHash('sha256').update(bytes(v)).digest('hex');
const token = () => hex(randomBytes(32));
const validTime = t => Number.isSafeInteger(t) && t > 0 && t < 10000000000;
const opaque = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const id = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(s);
const address = s => typeof s === 'string' && /^0x[a-f0-9]{40}$/.test(s) && !/^0x0+$/.test(s);
const fields = ['tenant', 'audience', 'chainId', 'asset', 'wallet', 'action'];
const exact = (v, keys) => v && Object.keys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v, k));

function requireValid(condition) {
  if (!condition) throw new Error('Invalid or expired qualification input');
}

function scope(v) {
  requireValid(id(v.tenant) && id(v.audience) && [31337, 11155111].includes(v.chainId) &&
    address(v.asset) && address(v.wallet) && v.action === 'transfer');
  return fields.map(k => v[k]);
}

export function productDigest(product) {
  requireValid(exact(product, fields));
  return digest(scope(product));
}

export function targetDigest(target) {
  const bound = Object.hasOwn(target, 'snapshot');
  requireValid(exact(target, [...fields, 'policy', 'data', 'intent', ...(bound ? ['snapshot'] : [])]) &&
    (!bound || opaque(target.snapshot)) &&
    id(target.policy) && id(target.data) && typeof target.intent === 'string' &&
    /^0x[0-9a-f]{64}$/.test(target.intent));
  const request = [...scope(target), target.policy, target.data, target.intent];
  // The single-holder v1 protocol is unchanged. Delegated wallets and holders
  // always supply the v2 commitment before the consent prompt or cancellation.
  return bound ? digest(['qualification-request-v2', ...request, target.snapshot])
    : digest(['qualification-request-v1', ...request]);
}

function disclosed(v) {
  return [v.domain, v.handle, v.holder, v.start, v.end].map(bytes);
}
const context = (target, nonce, revision, cancel) =>
  bytes([cancel ? 'withdraw-presentation-v1' : 'presentation-v1', target, nonce, revision]);
const binding = (ph, proof) => bytes(['holder-v1', hex(ph), proof]);

export const authority = () => bbs.generateKeyPair({ciphersuite});

// A separate per-product Ed25519 key proves possession of the credential.
// Wallet control is still checked in the asset transaction (EIP-712 / ERC-1271).
export async function issue(issuer, holder, product, subject, start) {
  requireValid(exact(product, fields) && validTime(start) && opaque(subject) &&
    holder.type === 'public' && holder.asymmetricKeyType === 'ed25519');
  const card = {
    domain: digest(scope(product)), handle: token(), start, end: start + 3600,
    holder: hex(holder.export({type: 'spki', format: 'der'})),
  };
  const messages = [...disclosed(card), bytes(subject)];
  const signature = await bbs.sign({...issuer, header, messages, ciphersuite});
  return { ...card, subject, signature, publicKey: issuer.publicKey };
}

export const present = (card, key, challenge) => prove(card, key, challenge, false);
export const withdrawPresentation = (card, key, challenge) => prove(card, key, challenge, true);

async function prove(card, key, challenge, cancel) {
  const { domain, handle, holder, start, end, publicKey, signature, subject } = card;
  const { target, nonce, revision } = challenge;
  requireValid(opaque(target) && opaque(nonce) && Number.isSafeInteger(revision));
  const presentationHeader = context(target, nonce, revision, cancel);
  const proof = hex(await bbs.deriveProof({
    publicKey, signature, header, ciphersuite, presentationHeader,
    messages: [...disclosed(card), bytes(subject)], disclosedMessageIndexes: exposed,
  }));
  return {
    handle, holder, start, end, nonce, proof,
    binding: hex(sign(null, binding(presentationHeader, proof), key)),
  };
}

const denied = Object.freeze({eligible: false, transactionAuthorized: false});
const handleId = (account, handle) => digest(['retired-handle-v2', account, handle]);
export const challengeId = nonce => digest(['private-challenge-v1', nonce]);

function issuerId(domain, key) {
  requireValid(key instanceof Uint8Array && key.length === 96 && key.some(byte => byte !== 0));
  return digest(['issuer-pin-v1', domain, hex(key)]);
}

function validatedIssuer(key) {
  requireValid(key instanceof Uint8Array && key.length === 96);
  const encoded = Buffer.from(key);
  try {
    const point = bls12_381.G2.Point.fromBytes(encoded);
    point.assertValidity();
    requireValid(!point.is0() && encoded.equals(point.toBytes(true)));
  } catch {
    throw new Error('Invalid BBS issuer public key');
  }
  return encoded;
}

function trustDomain(product) {
  const [tenant, audience, chain, asset, , action] = scope(product);
  return digest(['trust-domain-v1', tenant, audience, chain, asset, action]);
}

export function writeCredentialState(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    requireValid(typeof result?.then !== 'function');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export class Verifier {
  #db;
  #issuer;
  #now;
  constructor(db, issuerKey, now = () => Math.floor(Date.now() / 1000)) {
    this.#db = db;
    this.#issuer = Buffer.from(issuerKey);
    this.#now = now;
    // Pre-pin demo databases cannot be safely assigned an issuer retrospectively.
    const columns = db.prepare('PRAGMA table_info(qualification)').all();
    requireValid(!columns.length || columns.some(column => column.name === 'issuer'));
    db.exec(`
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS issuer_pin(domain TEXT PRIMARY KEY, issuer TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS retired_issuer(issuer TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS qualification(
        account TEXT PRIMARY KEY, handle TEXT, revision INTEGER NOT NULL,
        status TEXT, checked INTEGER, issuer TEXT, expires INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS retired(handle TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS issuance_claim(
        account TEXT PRIMARY KEY, revision INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS challenge(
        nonce TEXT PRIMARY KEY, account TEXT NOT NULL, target TEXT NOT NULL,
        revision INTEGER NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL, pair TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pilot_pending(
        pair TEXT PRIMARY KEY, expires INTEGER NOT NULL, grant_slot TEXT NOT NULL, slot TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS challenge_account ON challenge(account);
      CREATE INDEX IF NOT EXISTS challenge_pair ON challenge(pair);
      CREATE TRIGGER IF NOT EXISTS clear_pair AFTER DELETE ON pilot_pending BEGIN
        DELETE FROM challenge WHERE pair=OLD.pair;
      END;
      CREATE TRIGGER IF NOT EXISTS clear_qualification BEFORE UPDATE ON qualification BEGIN
        DELETE FROM pilot_pending WHERE pair IN (SELECT pair FROM challenge WHERE account=OLD.account);
        DELETE FROM challenge WHERE account=OLD.account;
        INSERT OR IGNORE INTO retired(handle)
          SELECT OLD.handle WHERE OLD.handle IS NOT NULL AND OLD.handle IS NOT NEW.handle;
      END;
    `);
  }

  #account(v) {
    // Replacing the signing key must not reset this product's revision counter.
    return digest(['qualification-account-v2', ...scope(v)]);
  }

  #trusted(product) {
    const domain = trustDomain(product);
    const issuer = issuerId(domain, this.#issuer);
    requireValid(this.#db.prepare('SELECT 1 FROM issuer_pin WHERE domain=? AND issuer=?').get(domain, issuer));
    return issuer;
  }

  #pin(domain, key) {
    const issuer = issuerId(domain, key);
    const db = this.#db;
    requireValid(!db.prepare('SELECT 1 FROM retired_issuer WHERE issuer=?').get(issuer));
    db.prepare('INSERT OR IGNORE INTO issuer_pin VALUES (?,?)').run(domain, issuer);
    requireValid(db.prepare('SELECT issuer FROM issuer_pin WHERE domain=?').get(domain).issuer === issuer);
    return true;
  }

  // Local operator only. A grant, proof or verification request can never install a pin.
  pinIssuer(product) {
    requireValid(exact(product, fields));
    const key = validatedIssuer(this.#issuer);
    return writeCredentialState(this.#db, () => this.#pin(trustDomain(product), key));
  }

  #replace(product, successor) {
    requireValid(exact(product, fields));
    const db = this.#db;
    return writeCredentialState(db, () => {
      const domain = trustDomain(product);
      const issuer = this.#trusted(product);
      db.prepare('INSERT INTO retired_issuer VALUES (?)').run(issuer);
      db.prepare('DELETE FROM issuer_pin WHERE domain=?').run(domain);
      db.prepare('UPDATE qualification SET handle=NULL,status=NULL,checked=NULL,issuer=NULL,expires=NULL WHERE issuer=?').run(issuer);
      if (successor !== null) this.#pin(domain, successor);
      return true;
    });
  }

  rotateIssuer(product, successor) {
    return this.#replace(product, validatedIssuer(successor));
  }

  retireIssuer(product) {
    return this.#replace(product, null);
  }

  // A trusted operator can run this even when nobody is opening a new challenge.
  // Keep only the product digest and revision once fresh status is lost.
  prune() {
    const now = this.#now();
    requireValid(validTime(now));
    const db = this.#db;
    writeCredentialState(db, () => {
      db.prepare('DELETE FROM pilot_pending WHERE expires<=?').run(now);
      db.prepare('DELETE FROM challenge WHERE expires<=?').run(now);
      db.prepare(`
        UPDATE qualification SET handle=NULL,status=NULL,checked=NULL,issuer=NULL,expires=NULL
          WHERE checked<=? OR expires<=?
      `).run(now - 300, now);
    });
  }

  // Reserve the operator's revision before calling the BBS signer. A crash burns
  // the revision, so retries need a newly approved revision, never a second card.
  reserveIssuance(product, revision, checked) {
    const account = this.#account(product);
    const now = this.#now();
    requireValid(exact(product, fields) && Number.isSafeInteger(revision) && revision > 0 &&
      validTime(now) && validTime(checked) && checked <= now && checked > now - 300);
    const domain = trustDomain(product);
    return this.#db.prepare(`
      INSERT INTO issuance_claim(account, revision)
        SELECT ?, ? WHERE EXISTS (SELECT 1 FROM issuer_pin WHERE domain=? AND issuer=?) AND NOT EXISTS (
          SELECT 1 FROM qualification WHERE account=? AND (revision>=? OR checked>?)
        )
      ON CONFLICT(account) DO UPDATE SET revision=excluded.revision
        WHERE excluded.revision>issuance_claim.revision
    `).run(account, revision, domain, issuerId(domain, this.#issuer), account, revision, checked).changes === 1;
  }

  // Monotonic status updates and key replacement invalidate outstanding proofs.
  // This function is local to the trust boundary and is never an HTTP handler.
  update(product, handle, revision, status, checked, cardEnd) {
    const db = this.#db;
    const now = this.#now();
    requireValid(exact(product, fields) && opaque(handle) && Number.isSafeInteger(revision) &&
      revision > 0 && validTime(now) && validTime(checked) && checked <= now &&
      ['active', 'suspended', 'revoked'].includes(status));
    const account = this.#account(product);
    const id = handleId(account, handle);
    writeCredentialState(db, () => {
      const issuer = this.#trusted(product);
      const row = db.prepare('SELECT * FROM qualification WHERE account=?').get(account);
      requireValid(!row || (revision > row.revision && checked >= row.checked));
      // Only a new positive grant can change handles. A stale or misrouted
      // withdrawal must have no effect on either account's live credentials.
      if (status !== 'active') requireValid(row?.handle === id && row.issuer === issuer);
      requireValid(!db.prepare('SELECT 1 FROM retired WHERE handle=?').get(id));
      const save = db.prepare(`
        INSERT INTO qualification VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(account) DO UPDATE SET handle=excluded.handle,revision=excluded.revision,
          status=excluded.status,checked=excluded.checked,issuer=excluded.issuer,expires=excluded.expires
      `);
      if (status === 'revoked') {
        save.run(account, null, revision, null, null, null, null);
        db.prepare('INSERT OR IGNORE INTO retired VALUES (?)').run(id);
      } else {
        const sameHandle = row?.handle === id;
        const expires = sameHandle ? row.expires : cardEnd ?? checked + 3600;
        requireValid(checked > now - 300 && (!sameHandle || row.checked > now - 300) &&
          validTime(expires) && expires > now && expires <= now + 3600);
        save.run(account, id, revision, status, checked, issuer, expires);
      }
    });
  }

  challenge(request) {
    const target = targetDigest(request);
    const issuer = this.#trusted(request);
    const account = this.#account(request);
    const nonce = token();
    const time = this.#now();
    requireValid(validTime(time));
    const db = this.#db;
    const active = db.prepare(`
      SELECT revision, checked, expires FROM qualification WHERE account=? AND issuer=?
        AND status='active' AND checked<=? AND checked>? AND expires>?
    `).get(account, issuer, time, time - 300, time);
    requireValid(active);
    const { revision } = active;
    const expires = Math.min(time + 60, active.checked + 300, active.expires);
    db.prepare('DELETE FROM pilot_pending WHERE expires<=?').run(time);
    db.prepare('DELETE FROM challenge WHERE expires<=?').run(time);
    db.prepare('INSERT INTO challenge VALUES (?,?,?,?,?,?,NULL)')
      .run(challengeId(nonce), account, target, revision, time, expires);
    return { target, nonce, revision };
  }

  async #prepare(request, presentation, cancel = false) {
    try {
      // Copy only scalar wire fields before asynchronous proof validation.
      const p = {...presentation};
      const target = targetDigest(request);
      const issuer = this.#trusted(request);
      const account = this.#account(request);
      const domain = digest(scope(request));
      if (!exact(p, ['handle', 'holder', 'start', 'end', 'nonce', 'proof', 'binding']) ||
          !opaque(p.nonce) || !opaque(p.handle) || !validTime(p.start) || p.end !== p.start + 3600 ||
          typeof p.proof !== 'string' || !/^[0-9a-f]{608}$/.test(p.proof) ||
          typeof p.holder !== 'string' || !/^[0-9a-f]{88}$/.test(p.holder) ||
          typeof p.binding !== 'string' || !/^[0-9a-f]{128}$/.test(p.binding)) return null;
      const db = this.#db;
      const q = db.prepare('SELECT revision,pair FROM challenge WHERE account=? AND nonce=? AND target=?')
        .get(account, challengeId(p.nonce), target);
      if (!q) return null;
      const key = createPublicKey({key: Buffer.from(p.holder, 'hex'), format: 'der', type: 'spki'});
      const presentationHeader = context(target, p.nonce, q.revision, cancel);
      if (key.asymmetricKeyType !== 'ed25519' ||
          !verify(null, binding(presentationHeader, p.proof), key, Buffer.from(p.binding, 'hex'))) return null;
      if (!await bbs.verifyProof({
        publicKey: this.#issuer, header, proof: Buffer.from(p.proof, 'hex'), ciphersuite,
        presentationHeader, disclosedMessageIndexes: exposed, disclosedMessages: disclosed({...p, domain}),
      })) return null;
      return { p, target, account, issuer, revision: q.revision, pair: q.pair };
    } catch {
      return null;
    }
  }

  // After all async verification, recheck status, expiry, revision and nonce
  // together. No network or asynchronous work is allowed during consumption.
  #consume({ p, target, account, issuer, revision }) {
    const now = this.#now();
    if (!validTime(now) || now < p.start || now >= p.end) return false;
    const result = this.#db.prepare(`
      DELETE FROM challenge WHERE nonce=? AND target=? AND account=? AND revision=?
        AND issued <= ? AND expires > ? AND EXISTS (
          SELECT 1 FROM qualification AS s WHERE s.account=challenge.account AND s.handle=? AND s.issuer=?
            AND s.revision=challenge.revision AND s.status='active' AND s.checked<=? AND s.checked>? AND s.expires>?
        )
    `).run(challengeId(p.nonce), target, account, revision, now, now, handleId(account, p.handle), issuer, now, now - 300, now);
    return result.changes === 1;
  }

  async check(request, presentation) {
    try {
      const item = await this.#prepare(request, presentation);
      return item && item.pair === null && this.#consume(item)
        ? { eligible: true, revision: item.revision, transactionAuthorized: false } : denied;
    } catch {
      return denied;
    }
  }

  // Withdrawal binds a different presentation header. A party may withdraw its
  // own pending approval offline, without receiving the other party's proof.
  async withdrawPair(request, cancellation, pair) {
    try {
      const item = await this.#prepare(request, cancellation, true);
      if (!item || !opaque(pair) || item.pair !== pair) return false;
      const db = this.#db;
      return writeCredentialState(db, () => {
        const pending = db.prepare('SELECT grant_slot,slot FROM pilot_pending WHERE pair=? AND expires>?')
          .get(pair, this.#now());
        requireValid(pending && this.#consume(item));
        const cleared = db.prepare('DELETE FROM pilot_pending WHERE grant_slot=? AND slot=?')
          .run(pending.grant_slot, pending.slot);
        requireValid(cleared.changes > 0);
        return true;
      });
    } catch {
      return false;
    }
  }

  // The trusted local wallet supplies the gate. Its reserve() runs synchronously
  // on the same database connection as the two challenge deletions.
  async checkPair(payer, recipient, gate) {
    try {
      const from = { ...payer.target };
      const to = { ...recipient.target };
      if (from.wallet === to.wallet ||
          targetDigest({ ...from, wallet: to.wallet }) !== targetDigest(to)) return denied;
      const [left, right] = await Promise.all([
        this.#prepare(from, payer.proof), this.#prepare(to, recipient.proof),
      ]);
      if (!left || !right || left.pair !== right.pair || left.p.holder === right.p.holder ||
          left.p.handle === right.p.handle) return denied;
      // An asynchronous health check may cross the expiry boundary. Commit the
      // cleanup separately so a failed consumption cannot roll it back.
      try {
        if (await gate.preflight() !== true) return denied;
      } finally {
        this.prune();
      }
      return writeCredentialState(this.#db, () => {
        requireValid(this.#consume(left) && this.#consume(right) && gate.reserve() === true);
        return { eligible: true, transactionAuthorized: false };
      });
    } catch {
      return denied;
    }
  }
}
