import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  EVIDENCE_SHA256, EVIDENCE_VERSION, PUBLIC_EVIDENCE_BYTES, PUBLIC_EVIDENCE_FILENAME, PUBLIC_EVIDENCE_PATH,
  PUBLIC_EVIDENCE_SHA256, RELEASE_EVIDENCE_URL, RELEASE_URL,
} from '../lib/verification-release.mjs';

// Check both destinations against the release version before any network request.
export function checkEvidenceLinks(download, notes) {
  const root = 'https://github.com/FintechGuy71/FidesOrigin/releases';
  assert.match(EVIDENCE_VERSION, /^v\d+\.\d+\.\d+$/);
  assert.equal(download, `${root}/download/${EVIDENCE_VERSION}/fidesorigin-verification-evidence.zip`);
  assert.equal(notes, `${root}/tag/${EVIDENCE_VERSION}`);
}

export async function verifyEvidenceArchive(request = fetch) {
  checkEvidenceLinks(RELEASE_EVIDENCE_URL, RELEASE_URL);
  const fetchOriginal = () => request(RELEASE_EVIDENCE_URL, { signal: AbortSignal.timeout(30000) });
  let response;
  let attempts = 1;
  try {
    response = await fetchOriginal();
  } catch (error) {
    // Retry the public GET before headers only. Do not retry a bad status,
    // a certificate error, or any failed content check.
    const transient = ['UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'];
    if (error?.name !== 'TimeoutError' && !transient.includes(error?.cause?.code)) {
      throw error;
    }
    attempts++;
    response = await fetchOriginal();
  }
  return { ...(await verifyBytes(response, EVIDENCE_SHA256)), attempts };
}

export async function verifyPublicEvidence(request = fetch) {
  assert.equal(PUBLIC_EVIDENCE_PATH, `/evidence/${EVIDENCE_VERSION}/fidesorigin-evidence-public.zip`);
  const url = new URL(PUBLIC_EVIDENCE_PATH, 'https://fidesorigin.com');
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  assert.equal(response.redirected, false, 'Public archive redirected');
  const result = await verifyPublicBytes(response);
  assert.equal(response.headers.get('content-disposition'),
    `attachment; filename="${PUBLIC_EVIDENCE_FILENAME}"`, 'Unexpected evidence Content-Disposition');
  return { ...result, filename: PUBLIC_EVIDENCE_FILENAME };
}

export async function verifyBrowserEvidence(download, base, timeoutMs = 30000) {
  // A CDN filename can override the link's download attribute.
  assert.equal(download.url(), new URL(PUBLIC_EVIDENCE_PATH, base).href, 'Unexpected browser download URL');
  const filename = download.suggestedFilename();
  assert.equal(filename, PUBLIC_EVIDENCE_FILENAME, 'Incorrect saved evidence filename');
  // The download event fires before the body is complete. Bound the stream wait too.
  const read = async () => {
    const stream = await download.createReadStream();
    assert.ok(stream, 'Browser could not read the downloaded ZIP');
    return verifyPublicBytes(new Response(stream));
  };
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Evidence download timed out'));
      void download.cancel().catch(() => {});
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([read(), deadline]);
    return { ...result, filename };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyPublicBytes(response) {
  const result = await verifyBytes(response, PUBLIC_EVIDENCE_SHA256);
  assert.equal(result.bytes, PUBLIC_EVIDENCE_BYTES, 'Unexpected public archive size');
  return result;
}

async function verifyBytes(response, expected) {
  assert.equal(response.status, 200, 'Evidence archive must be downloadable');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString('hex'), '504b0304', 'Expected a ZIP archive');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, expected, 'Evidence archive differs from the published digest');
  return { version: EVIDENCE_VERSION, bytes: bytes.length, sha256 };
}
