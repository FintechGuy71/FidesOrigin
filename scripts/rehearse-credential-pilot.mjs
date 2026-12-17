// Synthetic test setup only. No configuration, external database, provider or wallet input.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

export async function scenario({ temporaryFile = false } = {}) {
  const keys = await authority();
  const directory = temporaryFile === true ? mkdtempSync(join(tmpdir(), 'fo-credential-')) : null;
  const file = directory ? join(directory, 'state.sqlite') : ':memory:';
  const handles = new Set();
  let db;
  let closed = false;
  function connect() {
    if (closed) throw new Error('Closed rehearsal');
    const handle = new DatabaseSync(file);
    handles.add(handle);
    handle.exec('PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL');
    return handle;
  }
  function closeHandles() {
    for (const handle of handles) handle.close();
    handles.clear();
  }
  function restart() {
    if (!directory) throw new Error('Restart requires temporary file mode');
    closeHandles();
    db = connect();
  }
  function close() {
    if (closed) return;
    closeHandles();
    closed = true;
    if (!directory) return;
    // Remove only this run's SQLite files. An unexpected directory entry
    // deliberately fails cleanup instead of being recursively deleted.
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      try {
        unlinkSync(file + suffix);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    rmdirSync(directory);
  }
  async function enrol(tenant, audience, wallet) {
    const holder = generateKeyPairSync('ed25519');
    const product = { tenant, audience, chainId: 11155111, asset: limits.verifyingContract, wallet, action: 'transfer' };
    const grant = () => ({ product, holder: holder.publicKey, revision: 1, checked: start, status: 'active' });
    const subject = randomBytes(32).toString('hex');
    const request = () => issueForGrant({ db, keys, release, read, grant, clock }, subject);
    const card = await request();
    if (!card) throw new Error('Synthetic enrolment failed');
    return {
      present: challenge => present(card, holder.privateKey, challenge),
      retryGrant: async () => Boolean(await request()),
      withdraw: () => new Verifier(db, keys.publicKey, () => start).update(product, card.handle, 2, 'revoked', start),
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
      retryGrant: payer.retryGrant,
    };
  }
  try {
    db = connect();
    const first = await enrolTenant('issuer_A', 'wallet_A');
    return { ...first, call, enrolTenant, close, ...(directory ? { connect, restart } : {}) };
  } catch (error) {
    close();
    throw error;
  }
}

export async function rehearse({ temporaryFile = false } = {}) {
  const demo = await scenario({ temporaryFile });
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
    if (temporaryFile) {
      demo.restart();
      if (await demo.retryGrant()) throw new Error('Replayed grant after reopen');
    }
    await record('replay', demo.wallet(), first, proofs);
    const next = demo.call({ nonce: '1' });
    const pending = await demo.present(demo.wallet().open(next));
    await record('wrongTenant', demo.wallet({ tenant: 'issuer_B' }), next, pending);
    const stopped = demo.wallet({ read: request => responseFor(request, {
      status: 'stop', source_complete: false, attempt_status: 'failed', reason_codes: ['collection_failed'],
    }) });
    await record('sourceStopped', stopped, next, pending);
    const disconnected = demo.wallet({ read() { throw new Error('disconnected'); } });
    await record('disconnected', disconnected, next, pending);
    demo.withdraw();
    if (temporaryFile) demo.restart();
    await record('withdrawnRecipient', demo.wallet(), next, pending);
  } finally {
    demo.close();
  }
  const second = await scenario({ temporaryFile });
  try {
    const wallet = second.wallet();
    const request = second.call();
    const proofs = await second.present(wallet.open(request));
    wallet.revoke();
    if (temporaryFile) second.restart();
    await record('withdrawnDelegation', second.wallet(), request, proofs);
  } finally {
    second.close();
  }
  return { synthetic: true, transactionAuthorized: false, eligible, ...(temporaryFile ? { coldReopen: true } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const flags = process.argv.slice(2);
    if (flags.length > 1 || (flags.length && flags[0] !== '--temporary-file')) throw new Error('Invalid option');
    console.log(JSON.stringify(await rehearse({ temporaryFile: flags.length === 1 }), null, 2));
  } catch {
    console.error('Offline credential rehearsal failed');
    process.exitCode = 1;
  }
}
