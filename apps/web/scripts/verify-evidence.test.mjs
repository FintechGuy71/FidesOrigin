import assert from 'node:assert/strict';
import test from 'node:test';
import { RELEASE_EVIDENCE_URL, RELEASE_URL } from '../lib/verification-release.mjs';
import { checkEvidenceLinks, verifyEvidenceArchive } from './verify-evidence.mjs';

test('download and notes point to the same version, independent of the latest release', () => {
  checkEvidenceLinks(RELEASE_EVIDENCE_URL, RELEASE_URL);
  assert.throws(() => checkEvidenceLinks(RELEASE_EVIDENCE_URL.replace(/download\/v[\d.]+/, 'latest/download'), RELEASE_URL));
  assert.throws(() => checkEvidenceLinks(RELEASE_EVIDENCE_URL, RELEASE_URL.replace(/tag\/v[\d.]+/, 'latest')));
});

test('a missing asset, a 200 HTML error and a different ZIP fail the production check', async () => {
  await assert.rejects(verifyEvidenceArchive(async () => new Response(null, { status: 404 })), /downloadable/);
  await assert.rejects(verifyEvidenceArchive(async () => new Response('<html>Unavailable</html>')), /ZIP archive/);
  await assert.rejects(verifyEvidenceArchive(async () => new Response(Uint8Array.of(80, 75, 3, 4))), /digest/);
});
