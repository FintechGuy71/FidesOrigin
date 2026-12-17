import { createHash, randomBytes } from 'node:crypto';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identifier = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
const chainHash = value => typeof value === 'string' && value.startsWith('0x') && identifier(value.slice(2));
const fields = [
  'schema_version', 'chain', 'status', 'checked_at', 'evidence_at', 'expires_at', 'requested_expires_at',
  'data_version', 'policy_version', 'block_hash', 'root', 'reason_codes', 'transaction_authorized',
  'challenge_digest', 'attempt_id', 'attempt_status', 'attempt_finished_at', 'source_complete', 'next_sync_at',
].sort();

// Python emits UTC timestamps with up to six fractional digits. Never round a later deadline down.
function micros(value) {
  if (typeof value !== 'string') return NaN;
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z$/.exec(value);
  if (!parts) return NaN;
  const base = Date.parse(parts[1] + 'Z');
  if (!Number.isFinite(base) || new Date(base).toISOString().slice(0, 19) !== parts[1]) return NaN;
  const result = base * 1000 + Number((parts[2] ?? '').padEnd(6, '0'));
  return Number.isSafeInteger(result) ? result : NaN;
}

function timeWindow(record, issued, finished, expires) {
  const next = new Date(finished);
  next.setUTCHours(7, 17, 0, 0);
  if (next.getTime() <= finished) next.setUTCDate(next.getUTCDate() + 1);
  const cutoff = micros(record.next_sync_at);
  const start = micros(record.evidence_at);
  const end = micros(record.expires_at);
  const collected = micros(record.attempt_finished_at);
  const checked = micros(record.checked_at);
  const requested = micros(record.requested_expires_at);
  return Number.isSafeInteger(finished) && finished >= issued &&
    issued * 1000 <= checked && checked < (finished + 1) * 1000 &&
    start <= collected && collected <= checked && end - start <= 26 * 3_600_000_000 &&
    cutoff === next.getTime() * 1000 && collected >= cutoff - 24 * 3_600_000_000 &&
    requested === expires * 1000 && finished < expires && requested <= end && requested <= cutoff;
}

async function readOnce(read, request, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    const exchange = async () => {
      const response = await read(request, controller.signal);
      return response.status === 200 ? response.json() : null;
    };
    return await Promise.race([exchange(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A trusted adapter, never the holder, supplies the response to this fresh request.
 * This unkeyed checksum detects drift. Only the authenticated transport establishes provenance.
 */
export async function checkIssuance({ release, scopeDigest, expires, clock, timeoutMs = 5000 }, read) {
  try {
    const issued = clock();
    const { data_version, policy_version, root, block_hash } = release;
    if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) || issued >= expires ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 5000 ||
        !identifier(scopeDigest) || !identifier(data_version) || !identifier(policy_version) ||
        !chainHash(block_hash) || !chainHash(root)) return false;
    const request = Object.freeze({
      chain: 'sepolia', data_version, policy_version, expires_at: new Date(expires).toISOString(),
      challenge_digest: digest(['issuance-check.v1', scopeDigest, randomBytes(32).toString('hex')]),
    });
    const wire = await readOnce(read, request, timeoutMs);
    const finished = clock();
    return finished - issued < timeoutMs &&
      matchesTranscript({ request, root, block_hash, issued, finished }, wire);
  } catch {
    return false;
  }
}

// Offline compatibility check only. A replayed transcript conveys no live authority.
export function matchesTranscript({ request, root, block_hash, issued, finished }, wire) {
  try {
    const { data_version, policy_version } = request;
    const expires = micros(request.expires_at) / 1000;
    if (request.chain !== 'sepolia' || !identifier(request.challenge_digest) ||
        !identifier(data_version) || !identifier(policy_version) ||
        !chainHash(block_hash) || !chainHash(root) || !Number.isSafeInteger(issued) ||
        !Number.isSafeInteger(expires)) return false;
    if (!wire || !identifier(wire.receipt_digest) || Object.keys(wire).length !== fields.length + 1 ||
        !fields.every(key => Object.hasOwn(wire, key))) return false;
    const { receipt_digest, ...record } = wire;
    const checksum = digest(Object.fromEntries(fields.map(name => [name, record[name]])));
    return checksum === receipt_digest && record.schema_version === 'issuance-check.v1' &&
      record.status === 'current' && record.chain === request.chain &&
      record.challenge_digest === request.challenge_digest && record.transaction_authorized === false &&
      record.data_version === data_version && record.policy_version === policy_version &&
      record.root === root && record.block_hash === block_hash &&
      Array.isArray(record.reason_codes) && record.reason_codes.length === 0 &&
      record.attempt_status === 'published' && record.source_complete === true &&
      identifier(record.attempt_id) && timeWindow(record, issued, finished, expires);
  } catch {
    return false;
  }
}
