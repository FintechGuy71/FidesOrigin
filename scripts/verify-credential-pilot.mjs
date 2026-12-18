// Offline wallet experiment. The caller supplies local trust pins and a monitored
// source adapter. Only the requested call and the two presentations are untrusted.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { buildPilotIntent, checkPilotCall, PILOT_ASSET_ABI } from '../packages/on-chain-sdk/dist/index.mjs';
import {
  challengeId, present, productDigest, targetDigest, Verifier, withdrawPresentation, writeCredentialState,
} from './credential-pilot/credential.mjs';
import { checkIssuance } from './credential-pilot/issuance.mjs';

const { Interface } = createRequire(new URL('../packages/on-chain-sdk/package.json', import.meta.url))('ethers');
const abi = new Interface(PILOT_ASSET_ABI);
const hash = items => createHash('sha256').update(JSON.stringify(items)).digest('hex');
const denied = Object.freeze({ eligible: false, transactionAuthorized: false });
const notCancelled = Object.freeze({ cancelled: false, transactionAuthorized: false });
const proofFields = ['handle', 'holder', 'start', 'end', 'nonce', 'proof', 'binding'];
const challengeFields = ['target', 'nonce', 'revision'];

function approvalScope({ policy_version: policy, data_version: data, root, block_hash: block }) {
  if (![root, block].every(value => typeof value === 'string' && /^0x(?!0{64}$)[0-9a-f]{64}$/.test(value))) {
    throw new Error('Invalid local snapshot');
  }
  return Object.freeze({ policy, data, snapshot: hash(['pilot-snapshot-v1', root, block]) });
}

function unsignedIntent(call, rules, now) {
  if (!checkPilotCall(call, rules, now).matches) return null;
  const [body, payerSignature, issuerSignature] = abi.decodeFunctionData('executeTransfer', call.data);
  if (payerSignature !== '0x' || issuerSignature !== '0x') return null;
  return buildPilotIntent(rules, body);
}

function wire(value, keys) {
  return value && [null, Object.prototype].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.value !== undefined);
}

// Each holder supplies an independent local decision. The verifier only sends a
// proposal and challenge, never a callback or a transaction signing capability.
export function credentialHolder({ product, role, card, key, limits, release, clock, confirm }) {
  const rules = Object.freeze({ ...limits });
  const owner = Object.freeze({ ...product });
  const versions = approvalScope(release);
  if (!['payer', 'recipient'].includes(role) || rules.chainId !== 11155111 || owner.chainId !== rules.chainId ||
      owner.wallet !== rules[role].toLowerCase() || owner.asset !== rules.verifyingContract.toLowerCase() ||
      productDigest(owner) !== card.domain) throw new Error('Wrong local credential scope');
  async function decide(call, challenge, cancel) {
    try {
      if (typeof confirm !== 'function' || !wire(challenge, challengeFields)) return null;
      const envelope = Object.freeze({ ...challenge });
      const now = () => Math.floor(clock() / 1000);
      const intent = unsignedIntent(call, rules, now());
      if (!intent || !Number.isSafeInteger(envelope.revision) || envelope.revision <= 0 ||
          typeof envelope.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.nonce) || now() < card.start ||
          Number(intent.message.deadline) > card.end ||
          targetDigest({ ...owner, ...versions, intent: intent.digest }) !== envelope.target) return null;
      const terms = Object.freeze({
        purpose: cancel ? 'withdraw' : 'approve', revision: envelope.revision,
        role, tenant: owner.tenant, audience: owner.audience, chainId: owner.chainId, asset: owner.asset,
        ...intent.message, ...versions, digest: intent.digest, transactionAuthorized: false,
      });
      if (await confirm(terms) !== true || unsignedIntent(call, rules, now())?.digest !== intent.digest) return null;
      return await (cancel ? withdrawPresentation : present)(card, key, envelope);
    } catch {
      return null;
    }
  }
  return Object.freeze({
    approve: (call, challenge) => decide(call, challenge, false),
    cancel: (call, challenge) => decide(call, challenge, true),
  });
}

export function delegatedWallet({ db, clock, tenant, audience, issuerKey, limits, release, read }) {
  const time = () => Math.floor(clock() / 1000);
  const verifier = new Verifier(db, issuerKey, time);
  const rules = Object.freeze({ ...limits });
  const pins = Object.freeze({ ...release });
  const versions = approvalScope(pins);
  if (rules.chainId !== 11155111) throw new Error('Synthetic Sepolia context required');
  const product = wallet => ({
    tenant, audience, chainId: rules.chainId, asset: rules.verifyingContract.toLowerCase(),
    wallet: wallet.toLowerCase(), action: 'transfer',
  });
  const sender = product(rules.payer);
  const receiver = product(rules.recipient);
  const grant = hash(['delegation-v1', productDigest(sender), rules.executor.toLowerCase()]);
  const scope = [
    grant, productDigest(receiver), Buffer.from(issuerKey).toString('hex'),
    pins.data_version, pins.policy_version, pins.root, pins.block_hash,
  ];
  const pairDigest = (job, pair) => hash([
    'delegated-transfer-v1', ...scope, job.digest, pair.payer.nonce, pair.recipient.nonce,
  ]);
  db.exec('CREATE TABLE IF NOT EXISTS pilot_closed(slot TEXT PRIMARY KEY) STRICT');
  const closed = db.prepare('SELECT 1 FROM pilot_closed WHERE slot=?');
  const close = db.prepare('INSERT OR IGNORE INTO pilot_closed VALUES (?)');
  const pending = db.prepare('SELECT 1 FROM pilot_pending WHERE pair=? AND expires>?');
  const clearNonce = db.prepare('DELETE FROM pilot_pending WHERE slot=?');
  const recorded = db.prepare('SELECT 1 FROM challenge WHERE pair=? AND nonce=? AND target=? AND revision=?');

  function inspect(call) {
    const intent = unsignedIntent(call, rules, time());
    if (closed.get(grant) || !intent) return null;
    const { digest, message } = intent;
    // PilotAsset.nonceUsed is scoped to the asset and payer, even across tenants.
    const slot = hash(['pilot-nonce-v1', rules.chainId, sender.asset, sender.wallet, message.nonce]);
    if (closed.get(slot)) return null;
    const target = { ...versions, intent: digest };
    return {
      slot, digest, expires: Number(message.deadline) * 1000,
      payer: { ...sender, ...target }, recipient: { ...receiver, ...target },
    };
  }

  return Object.freeze({
    // This method is local to the trusted operator. Withdrawal is terminal for
    // the tenant, audience, asset, payer and executor, including pending checks.
    revoke() {
      writeCredentialState(db, () => {
        close.run(grant);
        db.prepare('DELETE FROM pilot_pending WHERE grant_slot=?').run(grant);
      });
    },
    prune() {
      verifier.prune();
    },
    open(call) {
      try {
        verifier.prune();
        return writeCredentialState(db, () => {
          const job = inspect(call);
          if (!job) return null;
          const pair = {
            payer: verifier.challenge(job.payer), recipient: verifier.challenge(job.recipient),
          };
          const id = pairDigest(job, pair);
          const linked = db.prepare('UPDATE challenge SET pair=? WHERE nonce IN (?,?)')
            .run(id, challengeId(pair.payer.nonce), challengeId(pair.recipient.nonce));
          if (linked.changes !== 2) throw new Error('Incomplete challenge pair');
          db.prepare(`
            INSERT INTO pilot_pending
              SELECT ?, MIN(?, MIN(expires)), ?, ? FROM challenge WHERE pair=?
          `).run(id, job.expires / 1000, grant, job.slot, id);
          return pair;
        });
      } catch {
        return null;
      }
    },
    async cancel(call, pair, role, proof) {
      try {
        verifier.prune();
        const job = inspect(call);
        if (!job || !['payer', 'recipient'].includes(role) || !wire(pair, ['payer', 'recipient']) ||
            !wire(pair.payer, challengeFields) || !wire(pair.recipient, challengeFields) ||
            !wire(proof, proofFields) || proof.nonce !== pair[role].nonce) return notCancelled;
        const id = pairDigest(job, pair);
        for (const side of ['payer', 'recipient']) {
          const { target, nonce, revision } = pair[side];
          if (target !== targetDigest(job[side]) || !Number.isSafeInteger(revision) ||
              typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce) ||
              !recorded.get(id, challengeId(nonce), target, revision)) return notCancelled;
        }
        const cancelled = await verifier.withdrawPair(job[role], proof, id);
        return { cancelled, transactionAuthorized: false };
      } catch {
        return notCancelled;
      }
    },
    async check(call, presentations) {
      try {
        verifier.prune();
        const job = inspect(call);
        if (!job || !wire(presentations, ['payer', 'recipient']) ||
            !wire(presentations.payer, proofFields) || !wire(presentations.recipient, proofFields)) return denied;
        const payer = { ...presentations.payer };
        const recipient = { ...presentations.recipient };
        if (job.expires > Math.min(payer.end, recipient.end) * 1000) return denied;
        const scopeDigest = pairDigest(job, { payer, recipient });
        if (!pending.get(scopeDigest, time())) return denied;
        return await verifier.checkPair(
          { target: job.payer, proof: payer },
          { target: job.recipient, proof: recipient },
          {
            preflight() {
              return checkIssuance({ release: pins, scopeDigest, expires: job.expires, clock }, read);
            },
            reserve() {
              // Inside the same SQLite transaction as both challenge deletions.
              if (inspect(call)?.digest !== job.digest || !pending.get(scopeDigest, time()) ||
                  close.run(job.slot).changes !== 1) return false;
              // A spent nonce also invalidates competing proposals in other tenant contexts.
              return clearNonce.run(job.slot).changes > 0;
            },
          },
        );
      } catch {
        return denied;
      }
    },
  });
}
