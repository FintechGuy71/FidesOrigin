// Isolated child of verify-credential-pilot.test.mjs. Never accept a database path or a private key.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildPilotIntent, PILOT_ASSET_ABI } from '../../packages/on-chain-sdk/dist/index.mjs';
import { delegatedWallet } from '../verify-credential-pilot.mjs';
import { authority, present, Verifier } from './credential.mjs';
import { issueForGrant } from './issuer.mjs';
import { instant, release, responseFor } from './synthetic-health.mjs';

if (!process.send || !/^fo-replay-[a-zA-Z0-9]{6}$/.test(basename(process.cwd()))) {
  throw new Error('Isolated test process required');
}
const { Interface } = createRequire(new URL('../../packages/on-chain-sdk/package.json', import.meta.url))('ethers');
const abi = new Interface(PILOT_ASSET_ABI);
const start = instant / 1000;
const clock = () => instant;
const read = request => responseFor(request);
const address = digit => '0x' + digit.repeat(40);
const limits = {
  chainId: 11155111, verifyingContract: address('1'), payer: address('2'), recipient: address('3'),
  executor: address('4'), issuer: address('5'), issuerEpoch: 1, maxAmount: '100',
  dataVersion: 7, policyVersion: 9, validAfter: start, validUntil: start + 3600,
};
const scope = { tenant: 'issuer_A', audience: 'wallet_A' };
const product = wallet => ({ ...scope, chainId: limits.chainId, asset: limits.verifyingContract, wallet, action: 'transfer' });

function call(nonce, amount = '100') {
  const { chainId, verifyingContract, executor, payer, recipient, issuer, issuerEpoch, dataVersion, policyVersion } = limits;
  const { message } = buildPilotIntent(limits, {
    from: payer, to: recipient, executor, issuer, issuerEpoch, dataVersion, policyVersion,
    amount, nonce, validAfter: start, deadline: start + 240,
  });
  return {
    chainId, from: executor, to: verifyingContract, value: 0,
    data: abi.encodeFunctionData('executeTransfer', [message, '0x', '0x']),
  };
}

const [{ mode, input }] = await once(process, 'message');
const db = new DatabaseSync('state.sqlite');
db.exec('PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL');
const wallet = (issuerKey, adapter = read) => delegatedWallet({ ...scope, db, issuerKey, limits, release, clock, read: adapter });

async function setup() {
  const keys = await authority();
  new Verifier(db, keys.publicKey, () => start).pinIssuer(product(limits.payer));
  async function enrol(account) {
    const holder = generateKeyPairSync('ed25519');
    const grant = () => ({
      product: product(account), holder: holder.publicKey, checked: start, revision: 1, status: 'active',
    });
    const card = await issueForGrant({ db, keys, release, read, clock, grant }, randomBytes(32).toString('hex'));
    return challenge => present(card, holder.privateKey, challenge);
  }
  const payer = await enrol(limits.payer);
  const recipient = await enrol(limits.recipient);
  const verifier = wallet(keys.publicKey);
  async function proofs(nonce) {
    const pair = verifier.open(call(nonce));
    return { payer: await payer(pair.payer), recipient: await recipient(pair.recipient) };
  }
  // Only these public wire inputs survive the setup process, via the private IPC channel.
  return { issuerKey: keys.publicKey, first: await proofs('0'), next: await proofs('1') };
}

async function race() {
  let sourceSignal;
  const verifier = wallet(input.issuerKey, async (request, signal) => {
    // Both BBS presentations have passed. Wait here before either SQLite transaction starts.
    const barrier = once(process, 'message', { signal });
    process.send('ready');
    if ((await barrier)[0] !== 'consume') throw new Error('Missing test barrier');
    const response = responseFor(request);
    sourceSignal = signal;
    return response;
  });
  const verdict = await verifier.check(call('0'), input.first);
  if (!sourceSignal || sourceSignal.aborted) throw new Error('Both processes must finish the source check');
  return verdict;
}

async function reopen() {
  const verifier = wallet(input.issuerKey);
  const issuer = new Verifier(db, input.issuerKey, () => start);
  const result = {
    replay: await verifier.check(call('0'), input.first),
    sameNonceBlocked: verifier.open(call('0', '99')) === null,
    sameRevisionBlocked: !issuer.reserveIssuance(product(limits.payer), 1, start),
    next: await verifier.check(call('1'), input.next),
    repeat: await verifier.check(call('1'), input.next),
  };
  result.noPending = db.prepare('SELECT count(*) AS n FROM challenge').get().n === 0 &&
    db.prepare('SELECT count(*) AS n FROM pilot_pending').get().n === 0;
  return result;
}

const result = await ({ setup, race, reopen })[mode]();
if (mode === 'race' && result.eligible) {
  // Simulate loss of the winning process after COMMIT, without calling db.close().
  process.send(result, () => process.exit(86));
} else {
  db.close();
  process.send(result, () => process.disconnect());
}
