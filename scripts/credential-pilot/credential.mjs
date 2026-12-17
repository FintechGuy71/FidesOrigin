// Private, offline qualification pilot. No RPC, transaction or production key path.
// The verifier is configured with one trusted issuer. Rotate to a new verifier
// when trust changes. Only the trusted status adapter may call update().
import { createHash, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import * as bbs from '@digitalbazaar/bbs-signatures';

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

function targetDigest(target) {
  requireValid(exact(target, [...fields, 'policy', 'data', 'intent']) &&
    id(target.policy) && id(target.data) && typeof target.intent === 'string' &&
    /^0x[0-9a-f]{64}$/.test(target.intent));
  return digest(['qualification-request-v1', ...scope(target), target.policy, target.data, target.intent]);
}

function disclosed(v) {
  return [v.domain, v.handle, v.holder, v.start, v.end].map(bytes);
}
const context = (target, nonce, revision) => bytes(['presentation-v1', target, nonce, revision]);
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

export async function present(card, key, challenge) {
  const { domain, handle, holder, start, end, publicKey, signature, subject } = card;
  const { target, nonce, revision } = challenge;
  requireValid(opaque(target) && opaque(nonce) && Number.isSafeInteger(revision));
  const presentationHeader = context(target, nonce, revision);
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
export class Verifier {
  #db;
  #issuer;
  #now;
  constructor(db, issuerKey, now = () => Math.floor(Date.now() / 1000)) {
    this.#db = db;
    this.#issuer = Buffer.from(issuerKey);
    this.#now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS qualification(
        account TEXT PRIMARY KEY, handle TEXT NOT NULL, revision INTEGER NOT NULL,
        status TEXT NOT NULL, checked INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS retired(handle TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS issuance_claim(
        account TEXT PRIMARY KEY, revision INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS challenge(
        nonce TEXT PRIMARY KEY, account TEXT NOT NULL, target TEXT NOT NULL,
        revision INTEGER NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL
      ) STRICT;
    `);
  }

  #account(v) {
    return digest([hex(this.#issuer), ...scope(v)]);
  }

  // Reserve the operator's revision before calling the BBS signer. A crash burns
  // the revision, so retries need a newly approved revision, never a second card.
  reserveIssuance(product, revision, checked) {
    const account = this.#account(product);
    const now = this.#now();
    requireValid(exact(product, fields) && Number.isSafeInteger(revision) && revision > 0 &&
      validTime(now) && validTime(checked) && checked <= now && checked > now - 300);
    return this.#db.prepare(`
      INSERT INTO issuance_claim(account, revision)
        SELECT ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM qualification WHERE account=? AND (revision>=? OR checked>?)
        )
      ON CONFLICT(account) DO UPDATE SET revision=excluded.revision
        WHERE excluded.revision>issuance_claim.revision
    `).run(account, revision, account, revision, checked).changes === 1;
  }

  // Monotonic status updates and key replacement invalidate outstanding proofs.
  // This function is local to the trust boundary and is never an HTTP handler.
  update(product, handle, revision, status, checked) {
    const db = this.#db;
    requireValid(exact(product, fields) && opaque(handle) && Number.isSafeInteger(revision) &&
      revision > 0 && validTime(checked) && checked <= this.#now() &&
      ['active', 'suspended', 'revoked'].includes(status));
    const account = this.#account(product);
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT * FROM qualification WHERE account=?').get(account);
      requireValid(!row || (revision > row.revision && checked >= row.checked));
      requireValid(!db.prepare('SELECT 1 FROM retired WHERE handle=?').get(handle));
      const retire = db.prepare('INSERT OR IGNORE INTO retired VALUES (?)');
      if (row && row.handle !== handle) retire.run(row.handle);
      if (status === 'revoked') retire.run(handle);
      db.prepare('INSERT OR REPLACE INTO qualification VALUES (?,?,?,?,?)')
        .run(account, handle, revision, status, checked);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  challenge(request) {
    const target = targetDigest(request);
    const account = this.#account(request);
    const nonce = token();
    const time = this.#now();
    requireValid(validTime(time));
    const db = this.#db;
    db.prepare('DELETE FROM challenge WHERE expires <= ?').run(time);
    const revision = db.prepare('SELECT revision FROM qualification WHERE account=?').get(account)?.revision ?? 0;
    db.prepare('INSERT INTO challenge VALUES (?,?,?,?,?,?)').run(nonce, account, target, revision, time, time + 60);
    return { target, nonce, revision };
  }

  async #prepare(request, presentation) {
    try {
      // Copy only scalar wire fields before asynchronous proof validation.
      const p = {...presentation};
      const target = targetDigest(request);
      const account = this.#account(request);
      const domain = digest(scope(request));
      if (!exact(p, ['handle', 'holder', 'start', 'end', 'nonce', 'proof', 'binding']) ||
          !opaque(p.nonce) || !opaque(p.handle) || !validTime(p.start) || p.end !== p.start + 3600 ||
          typeof p.proof !== 'string' || !/^[0-9a-f]{608}$/.test(p.proof) ||
          typeof p.holder !== 'string' || !/^[0-9a-f]{88}$/.test(p.holder) ||
          typeof p.binding !== 'string' || !/^[0-9a-f]{128}$/.test(p.binding)) return null;
      const db = this.#db;
      const q = db.prepare('SELECT revision FROM challenge WHERE account=? AND nonce=? AND target=?')
        .get(account, p.nonce, target);
      if (!q) return null;
      const key = createPublicKey({key: Buffer.from(p.holder, 'hex'), format: 'der', type: 'spki'});
      const presentationHeader = context(target, p.nonce, q.revision);
      if (key.asymmetricKeyType !== 'ed25519' ||
          !verify(null, binding(presentationHeader, p.proof), key, Buffer.from(p.binding, 'hex'))) return null;
      if (!await bbs.verifyProof({
        publicKey: this.#issuer, header, proof: Buffer.from(p.proof, 'hex'), ciphersuite,
        presentationHeader, disclosedMessageIndexes: exposed, disclosedMessages: disclosed({...p, domain}),
      })) return null;
      return { p, target, account, revision: q.revision };
    } catch {
      return null;
    }
  }

  // After all async verification, recheck status, expiry, revision and nonce
  // together. No network or asynchronous work is allowed during consumption.
  #consume({ p, target, account, revision }) {
    const now = this.#now();
    if (!validTime(now) || now < p.start || now >= p.end) return false;
    const result = this.#db.prepare(`
      DELETE FROM challenge WHERE nonce=? AND target=? AND account=? AND revision=?
        AND issued <= ? AND expires > ? AND EXISTS (
          SELECT 1 FROM qualification AS s WHERE s.account=challenge.account AND s.handle=?
            AND s.revision=challenge.revision AND s.status='active' AND s.checked<=? AND s.checked>?
        )
    `).run(p.nonce, target, account, revision, now, now, p.handle, now, now - 300);
    return result.changes === 1;
  }

  async check(request, presentation) {
    try {
      const item = await this.#prepare(request, presentation);
      return item && this.#consume(item)
        ? { eligible: true, revision: item.revision, transactionAuthorized: false } : denied;
    } catch {
      return denied;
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
      if (!left || !right || await gate.preflight() !== true) return denied;
      this.#db.exec('BEGIN IMMEDIATE');
      try {
        requireValid(this.#consume(left) && this.#consume(right) && gate.reserve() === true);
        this.#db.exec('COMMIT');
        return { eligible: true, transactionAuthorized: false };
      } catch {
        this.#db.exec('ROLLBACK');
        return denied;
      }
    } catch {
      return denied;
    }
  }
}
