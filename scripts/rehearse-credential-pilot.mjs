// Synthetic test setup only. No configuration, external database, provider or wallet input.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { buildPilotIntent, PILOT_ASSET_ABI } from '../packages/on-chain-sdk/dist/index.mjs';
import { authority, Verifier } from './credential-pilot/credential.mjs';
import { issueForGrant } from './credential-pilot/issuer.mjs';
import { instant, release, responseFor } from './credential-pilot/synthetic-health.mjs';
import { credentialHolder, delegatedWallet } from './verify-credential-pilot.mjs';

const { Interface } = createRequire(new URL('../packages/on-chain-sdk/package.json', import.meta.url))('ethers');
const abi = new Interface(PILOT_ASSET_ABI);
const address = digit => '0x' + digit.repeat(40);
const start = instant / 1000;
const limits = {
  chainId: 11155111, verifyingContract: address('1'), payer: address('2'), recipient: address('3'),
  executor: address('4'), issuer: address('5'), issuerEpoch: 1, maxAmount: '100',
  dataVersion: 7, policyVersion: 9, validAfter: start, validUntil: start + 3600,
};
// Explicit synthetic choices for the happy path. The holder API has no default consent.
const syntheticApprovals = {
  payer: terms => terms.role === 'payer' && terms.to === limits.recipient && BigInt(terms.amount) <= 100n,
  recipient: terms => terms.role === 'recipient' && terms.from === limits.payer && terms.executor === limits.executor,
};

function call(changes = {}) {
  const { chainId, verifyingContract, executor, payer, recipient, issuer, issuerEpoch, dataVersion, policyVersion } = limits;
  const { message } = buildPilotIntent(limits, {
    from: payer, to: recipient, executor, issuer, issuerEpoch, dataVersion, policyVersion,
    amount: '100', nonce: '0', validAfter: start, deadline: start + 240, ...changes,
  });
  return {
    chainId, from: executor, to: verifyingContract, value: 0,
    data: abi.encodeFunctionData('executeTransfer', [message, changes.payerSignature ?? '0x', changes.issuerSignature ?? '0x']),
  };
}

export async function scenario({ temporaryFile = false, approvals = syntheticApprovals } = {}) {
  const keys = await authority();
  let now = instant;
  const clock = () => now;
  const time = () => Math.floor(now / 1000);
  const read = request => responseFor(request, { checked_at: new Date(now).toISOString() });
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
  async function enrol(product, role, issuer, revision) {
    const holder = generateKeyPairSync('ed25519');
    const subject = randomBytes(32).toString('hex');
    const request = (number = revision) => issueForGrant({
      db, keys: issuer, release, read, clock,
      grant: () => ({ product, holder: holder.publicKey, revision: number, checked: time(), status: 'active' }),
    }, subject);
    const card = await request();
    if (!card) throw new Error('Synthetic enrolment failed');
    return {
      ...credentialHolder({
        product, role, card, key: holder.privateKey, limits, release, clock, confirm: approvals?.[role],
      }),
      retryGrant: async number => Boolean(await request(number)),
      update: status => new Verifier(db, issuer.publicKey, time).update(product, card.handle, ++revision, status, time()),
      revision: () => revision,
    };
  }
  async function enrolTenant(tenant, audience, issuer = keys, revision = 1) {
    const product = wallet => ({
      tenant, audience, chainId: 11155111, asset: limits.verifyingContract, wallet, action: 'transfer',
    });
    const sender = product(limits.payer);
    const trust = () => new Verifier(db, issuer.publicKey, time);
    trust().pinIssuer(sender);
    const payer = await enrol(sender, 'payer', issuer, revision);
    const recipient = await enrol(product(limits.recipient), 'recipient', issuer, revision);
    const party = { payer, recipient };
    return {
      wallet: options => delegatedWallet({
        db, issuerKey: issuer.publicKey, tenant, audience, limits, release, clock, read, ...options,
      }),
      payer: payer.approve,
      recipient: recipient.approve,
      cancel: (role, request, challenge) => party[role].cancel(request, challenge),
      present: async (request, pair) => {
        const left = await payer.approve(request, pair?.payer);
        if (!left) return null;
        const right = await recipient.approve(request, pair?.recipient);
        return right ? { payer: left, recipient: right } : null;
      },
      withdraw: (role = 'recipient') => party[role].update('revoked'),
      suspend: role => party[role].update('suspended'),
      refresh: role => party[role].update('active'),
      retryGrant: payer.retryGrant,
      retireIssuer: () => trust().retireIssuer(sender),
      async rotateIssuer() {
        const successor = await authority();
        trust().rotateIssuer(sender, successor.publicKey);
        return enrolTenant(tenant, audience, successor, Math.max(payer.revision(), recipient.revision()) + 1);
      },
    };
  }
  try {
    db = connect();
    const first = await enrolTenant('issuer_A', 'wallet_A');
    return {
      ...first, call, enrolTenant: (tenant, audience) => enrolTenant(tenant, audience), close,
      advance(seconds) {
        if (!Number.isSafeInteger(seconds) || seconds < 0) throw new Error('Invalid synthetic interval');
        now += seconds * 1000;
      },
      ...(directory ? { connect, restart } : {}),
    };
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
    const proofs = await demo.present(first, wallet.open(first));
    await record('current', wallet, first, proofs);
    if (temporaryFile) {
      demo.restart();
      if (await demo.retryGrant()) throw new Error('Replayed grant after reopen');
    }
    await record('replay', demo.wallet(), first, proofs);
    const next = demo.call({ nonce: '1' });
    const pending = await demo.present(next, demo.wallet().open(next));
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
    const proofs = await second.present(request, wallet.open(request));
    wallet.revoke();
    if (temporaryFile) second.restart();
    await record('withdrawnDelegation', second.wallet(), request, proofs);
  } finally {
    second.close();
  }
  return { synthetic: true, transactionAuthorized: false, eligible, ...(temporaryFile ? { coldReopen: true } : {}) };
}

export async function rehearseLifecycle() {
  const checks = {};
  function expect(name, ok) {
    if (ok !== true) throw new Error('Unexpected synthetic result for ' + name);
    checks[name] = true;
  }
  async function matches(wallet, request, proofs, expected) {
    const verdict = await wallet.check(request, proofs);
    return verdict.transactionAuthorized === false && verdict.eligible === expected;
  }
  let consent = false;
  const demo = await scenario({ temporaryFile: true, approvals: {
    payer: terms => syntheticApprovals.payer(terms),
    recipient: terms => consent && syntheticApprovals.recipient(terms),
  } });
  try {
    const wallet = demo.wallet();
    const first = call();
    expect('noSubdelegation', wallet.open({ ...first, operation: 1 }) === null &&
      wallet.open({ ...first, authorizationList: [] }) === null);
    expect('unsignedOnly', wallet.open(call({ payerSignature: '0xab' })) === null &&
      wallet.open(call({ issuerSignature: '0xcd' })) === null);
    const pair = wallet.open(first);
    expect('intentBound', await demo.payer(call({ amount: '99' }), pair.payer) === null);
    const payer = await demo.payer(first, pair.payer);
    expect('separateConsent', Boolean(payer) && await demo.recipient(first, pair.recipient) === null &&
      await matches(wallet, first, { payer }, false));
    consent = true;
    for (const role of ['payer', 'recipient']) {
      const pending = wallet.open(first);
      const accepted = await demo.present(first, pending);
      const cancellation = await demo.cancel(role, first, pending[role]);
      const result = await wallet.cancel(first, pending, role, cancellation);
      expect(role + 'Withdrawal', Boolean(accepted) && result.cancelled === true &&
        result.transactionAuthorized === false && await matches(wallet, first, accepted, false));
    }
    expect('freshConsent', await matches(wallet, first, await demo.present(first, wallet.open(first)), true));

    const next = call({ nonce: '1' });
    const old = await demo.present(next, wallet.open(next));
    let successor;
    const rotating = demo.wallet({ async read(request) {
      successor = await demo.rotateIssuer();
      return responseFor(request);
    } });
    expect('inFlightRotation', await matches(rotating, next, old, false) && Boolean(successor));
    demo.restart();
    expect('oldIssuerRetired', demo.wallet().open(next) === null && !await demo.retryGrant(3));
    const replacement = successor.wallet();
    expect('spentNoncePreserved', replacement.open(first) === null);
    const current = await successor.present(next, replacement.open(next));
    expect('replacementAccepted', await matches(replacement, next, current, true));

    const waiting = call({ nonce: '2' });
    const expiring = await successor.present(waiting, replacement.open(waiting));
    demo.advance(60);
    replacement.prune();
    demo.restart();
    const db = demo.connect();
    expect('expiredPairErased', Boolean(expiring) &&
      db.prepare('SELECT count(*) AS n FROM challenge').get().n === 0 &&
      db.prepare('SELECT count(*) AS n FROM pilot_pending').get().n === 0);
    successor.refresh('payer');
    demo.advance(240);
    successor.wallet().prune();
    const later = call({ nonce: '3', validAfter: start + 300, deadline: start + 540 });
    expect('onePartyStale', db.prepare('SELECT count(*) AS n FROM qualification WHERE handle IS NOT NULL').get().n === 1 &&
      successor.wallet().open(later) === null);
    demo.restart();
    const oldClock = successor.wallet({ clock: () => instant, read: request => responseFor(request) });
    expect('oldProofBlocked', await matches(oldClock, waiting, expiring, false));
    const renewed = await successor.rotateIssuer();
    const active = renewed.wallet();
    const opened = active.open(later);
    active.revoke();
    demo.restart();
    expect('delegationClosed', Boolean(opened) && renewed.wallet().open(later) === null);
    return { synthetic: true, transactionAuthorized: false, checks };
  } finally {
    demo.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const flags = process.argv.slice(2);
    if (flags.length > 1 || (flags.length && !['--temporary-file', '--lifecycle'].includes(flags[0]))) {
      throw new Error('Invalid option');
    }
    const result = flags[0] === '--lifecycle'
      ? await rehearseLifecycle()
      : await rehearse({ temporaryFile: flags.length === 1 });
    console.log(JSON.stringify(result, null, 2));
  } catch {
    console.error('Offline credential rehearsal failed');
    process.exitCode = 1;
  }
}
