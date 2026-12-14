import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EVIDENCE_SHA256, EVIDENCE_VERSION, RELEASE_EVIDENCE_URL, RELEASE_URL } from '../lib/verification-release.mjs';

// Check both destinations against the release version before any network request.
export function checkEvidenceLinks(download, notes) {
  const root = 'https://github.com/FintechGuy71/FidesOrigin/releases';
  assert.match(EVIDENCE_VERSION, /^v\d+\.\d+\.\d+$/);
  assert.equal(download, `${root}/download/${EVIDENCE_VERSION}/fidesorigin-verification-evidence.zip`);
  assert.equal(notes, `${root}/tag/${EVIDENCE_VERSION}`);
}

export async function verifyEvidenceArchive(request = fetch) {
  checkEvidenceLinks(RELEASE_EVIDENCE_URL, RELEASE_URL);
  const response = await request(RELEASE_EVIDENCE_URL, { signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200, 'Evidence archive must be downloadable');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString('hex'), '504b0304', 'Expected a ZIP archive');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, EVIDENCE_SHA256, 'Evidence archive differs from the published digest');
  return { version: EVIDENCE_VERSION, bytes: bytes.length, sha256 };
}
