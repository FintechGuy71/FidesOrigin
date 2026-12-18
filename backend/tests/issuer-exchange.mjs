// Stdio-only test bridge. No RPC, issuer service, wallet or customer input.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { authority, Verifier } from '../../scripts/credential-pilot/credential.mjs';
import { issueForGrant } from '../../scripts/credential-pilot/issuer.mjs';

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
const receive = async () => JSON.parse((await lines.next()).value);
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const db = new DatabaseSync(':memory:');
try {
  const { release, now } = await receive();
  const keys = await authority();
  const holder = generateKeyPairSync('ed25519').publicKey;
  const product = {
    tenant: 'issuer_A',
    audience: 'wallet_A',
    chainId: 11155111,
    action: 'transfer',
    asset: '0x' + 'a'.repeat(40),
    wallet: '0x' + 'b'.repeat(40),
  };
  const checked = Math.floor(now / 1000);
  const grant = () => ({ product, holder, checked, revision: 1, status: 'active' });
  const trust = new Verifier(db, keys.publicKey, () => checked);
  trust.pinIssuer?.(product);
  async function read(request) {
    send(request);
    const { status, body } = await receive();
    return Response.json(body, { status });
  }
  const issued = await issueForGrant(
    { db, keys, release, clock: () => now, read, grant },
    randomBytes(32).toString('hex')
  );
  const reserved = db.prepare('SELECT COUNT(*) AS n FROM issuance_claim').get().n === 1;
  send({ issued: Boolean(issued), reserved });
} finally {
  input.close();
  db.close();
}
