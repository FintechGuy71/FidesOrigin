// Offline wallet experiment. The caller supplies local trust pins and a monitored
// source adapter. Only the requested call and the two presentations are untrusted.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { buildPilotIntent, checkPilotCall, PILOT_ASSET_ABI } from '../packages/on-chain-sdk/dist/index.mjs';
import { productDigest, Verifier } from './credential-pilot/credential.mjs';
import { checkIssuance } from './credential-pilot/issuance.mjs';

const { Interface } = createRequire(new URL('../packages/on-chain-sdk/package.json', import.meta.url))('ethers');
const abi = new Interface(PILOT_ASSET_ABI);
const hash = items => createHash('sha256').update(JSON.stringify(items)).digest('hex');
const denied = Object.freeze({ eligible: false, transactionAuthorized: false });

export function delegatedWallet({ db, clock, tenant, audience, issuerKey, limits, release, read }) {
  const time = () => Math.floor(clock() / 1000);
  const verifier = new Verifier(db, issuerKey, time);
  const rules = Object.freeze({ ...limits });
  const pins = Object.freeze({ ...release });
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
  db.exec(`
    CREATE TABLE IF NOT EXISTS pilot_closed(slot TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_pending(pair TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;
  `);
  const closed = db.prepare('SELECT 1 FROM pilot_closed WHERE slot=?');
  const close = db.prepare('INSERT OR IGNORE INTO pilot_closed VALUES (?)');
  const pending = db.prepare('SELECT 1 FROM pilot_pending WHERE pair=? AND expires>?');
  const consume = db.prepare('DELETE FROM pilot_pending WHERE pair=? AND expires>?');

  function inspect(call) {
    if (closed.get(grant) || !checkPilotCall(call, rules, time()).matches) return null;
    const [body] = abi.decodeFunctionData('executeTransfer', call.data);
    const { digest, message } = buildPilotIntent(rules, body);
    // PilotAsset.nonceUsed is scoped to the asset and payer, even across tenants.
    const slot = hash(['pilot-nonce-v1', rules.chainId, sender.asset, sender.wallet, message.nonce]);
    if (closed.get(slot)) return null;
    const target = { policy: pins.policy_version, data: pins.data_version, intent: digest };
    return {
      slot, digest, expires: Number(message.deadline) * 1000,
      payer: { ...sender, ...target }, recipient: { ...receiver, ...target },
    };
  }

  return Object.freeze({
    // This method is local to the trusted operator. Withdrawal is terminal for
    // the tenant, audience, asset, payer and executor, including pending checks.
    revoke() {
      close.run(grant);
    },
    open(call) {
      try {
        const job = inspect(call);
        if (!job) return null;
        const now = time();
        const pair = {
          payer: verifier.challenge(job.payer), recipient: verifier.challenge(job.recipient),
        };
        db.prepare('DELETE FROM pilot_pending WHERE expires<=?').run(now);
        db.prepare('INSERT INTO pilot_pending VALUES (?,?)').run(pairDigest(job, pair), now + 60);
        return pair;
      } catch {
        return null;
      }
    },
    async check(call, presentations) {
      try {
        const job = inspect(call);
        if (!job) return denied;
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
              return inspect(call)?.digest === job.digest &&
                consume.run(scopeDigest, time()).changes === 1 && close.run(job.slot).changes === 1;
            },
          },
        );
      } catch {
        return denied;
      }
    },
  });
}
