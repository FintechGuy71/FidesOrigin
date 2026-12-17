// Synthetic test setup only. No environment, configuration, file, provider or wallet input.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { buildPilotIntent, PILOT_ASSET_ABI } from '../packages/on-chain-sdk/dist/index.mjs';
import { authority, present, Verifier } from './credential-pilot/credential.mjs';
import { issueForGrant } from './credential-pilot/issuer.mjs';
import { instant, release, responseFor } from './credential-pilot/synthetic-health.mjs';
import { delegatedWallet } from './verify-credential-pilot.mjs';

const { Interface } = createRequire(new URL('../packages/on-chain-sdk/package.json', import.meta.url))('ethers');
const abi = new Interface(PILOT_ASSET_ABI);
const address = digit => '0x' + digit.repeat(40);
const start = instant / 1000;
const limits = {
  chainId: 11155111, verifyingContract: address('1'), payer: address('2'), recipient: address('3'),
  executor: address('4'), issuer: address('5'), issuerEpoch: 1, maxAmount: '100',
  dataVersion: 7, policyVersion: 9, validAfter: start, validUntil: start + 3600,
};
const clock = () => instant;
const read = request => responseFor(request);

function call(changes = {}) {
  const { chainId, verifyingContract, executor, payer, recipient, issuer, issuerEpoch, dataVersion, policyVersion } = limits;
  const { message } = buildPilotIntent(limits, {
    from: payer, to: recipient, executor, issuer, issuerEpoch, dataVersion, policyVersion,
    amount: '100', nonce: '0', validAfter: start, deadline: start + 240, ...changes,
  });
  return {
    chainId, from: executor, to: verifyingContract, value: 0,
    data: abi.encodeFunctionData('executeTransfer', [message, '0x', '0x']),
  };
}

export async function scenario() {
  const db = new DatabaseSync(':memory:');
  const keys = await authority();
  const verifier = new Verifier(db, keys.publicKey, () => start);
  async function enrol(tenant, audience, wallet) {
    const holder = generateKeyPairSync('ed25519');
    const product = { tenant, audience, chainId: 11155111, asset: limits.verifyingContract, wallet, action: 'transfer' };
    const grant = () => ({ product, holder: holder.publicKey, revision: 1, checked: start, status: 'active' });
    const card = await issueForGrant({ db, keys, release, read, grant, clock }, randomBytes(32).toString('hex'));
    if (!card) throw new Error('Synthetic enrolment failed');
    return {
      present: challenge => present(card, holder.privateKey, challenge),
      withdraw: () => verifier.update(product, card.handle, 2, 'revoked', start),
    };
  }
  async function enrolTenant(tenant, audience) {
    const payer = await enrol(tenant, audience, limits.payer);
    const recipient = await enrol(tenant, audience, limits.recipient);
    return {
      wallet: options => delegatedWallet({
        db, issuerKey: keys.publicKey, tenant, audience, limits, release, clock, read, ...options,
      }),
      present: async pair => ({
        payer: await payer.present(pair.payer), recipient: await recipient.present(pair.recipient),
      }),
      withdraw: recipient.withdraw,
    };
  }
  try {
    const first = await enrolTenant('issuer_A', 'wallet_A');
    return { ...first, call, enrolTenant, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function rehearse() {
  const demo = await scenario();
  const eligible = {};
  async function record(name, wallet, request, proofs) {
    const verdict = await wallet.check(request, proofs);
    if (verdict.transactionAuthorized !== false || verdict.eligible !== (name === 'current')) {
      throw new Error('Unexpected synthetic verdict');
    }
    eligible[name] = verdict.eligible;
  }
  try {
    const wallet = demo.wallet();
    const first = demo.call();
    const proofs = await demo.present(wallet.open(first));
    await record('current', wallet, first, proofs);
    await record('replay', demo.wallet(), first, proofs);
    const next = demo.call({ nonce: '1' });
    const pending = await demo.present(wallet.open(next));
    await record('wrongTenant', demo.wallet({ tenant: 'issuer_B' }), next, pending);
    const stopped = demo.wallet({ read: request => responseFor(request, {
      status: 'stop', source_complete: false, attempt_status: 'failed', reason_codes: ['collection_failed'],
    }) });
    await record('sourceStopped', stopped, next, pending);
    const disconnected = demo.wallet({ read() { throw new Error('disconnected'); } });
    await record('disconnected', disconnected, next, pending);
    demo.withdraw();
    await record('withdrawnRecipient', wallet, next, pending);
  } finally {
    demo.close();
  }
  const second = await scenario();
  try {
    const wallet = second.wallet();
    const request = second.call();
    const proofs = await second.present(wallet.open(request));
    wallet.revoke();
    await record('withdrawnDelegation', second.wallet(), request, proofs);
  } finally {
    second.close();
  }
  return { synthetic: true, transactionAuthorized: false, eligible };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await rehearse(), null, 2));
  } catch {
    console.error('Offline credential rehearsal failed');
    process.exitCode = 1;
  }
}
