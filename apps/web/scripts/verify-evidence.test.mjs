import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  EVIDENCE_VERSION, EVIDENCE_SHA256, PUBLIC_EVIDENCE_FILENAME, PUBLIC_EVIDENCE_PATH, PUBLIC_EVIDENCE_SHA256,
  RELEASE_EVIDENCE_URL, RELEASE_URL,
} from '../lib/verification-release.mjs';
import { checkEvidenceLinks, verifyBrowserEvidence, verifyEvidenceArchive, verifyPublicEvidence } from './verify-evidence.mjs';

const disposition = `attachment; filename="${PUBLIC_EVIDENCE_FILENAME}"`;

test('the CDN serves the public ZIP with the same versioned filename as the link', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const headers = config.headers.filter(rule => rule.source === PUBLIC_EVIDENCE_PATH)
    .flatMap(rule => rule.headers).filter(h => h.key.toLowerCase() === 'content-disposition');
  assert.equal(PUBLIC_EVIDENCE_FILENAME, `fidesorigin-${EVIDENCE_VERSION}-public.zip`);
  assert.deepEqual(headers.map(h => h.value), [disposition]);
});

test('browser evidence must download from this site under the published name with the pinned bytes', async () => {
  const base = 'https://fidesorigin.com';
  const file = await readFile(new URL(`../public${PUBLIC_EVIDENCE_PATH}`, import.meta.url));
  const download = {
    url: () => base + PUBLIC_EVIDENCE_PATH,
    suggestedFilename: () => PUBLIC_EVIDENCE_FILENAME,
    createReadStream: async () => new Response(file).body,
  };
  const result = await verifyBrowserEvidence(download, base);
  assert.equal(result.filename, PUBLIC_EVIDENCE_FILENAME);
  assert.equal(result.sha256, PUBLIC_EVIDENCE_SHA256);
  assert.equal(result.bytes, file.length);
  for (const change of [
    { suggestedFilename: () => 'fidesorigin-evidence-public.zip' },
    { url: () => RELEASE_EVIDENCE_URL },
    { createReadStream: async () => new Response(file.subarray(0, 40)).body },
    { createReadStream: async () => null },
  ]) {
    await assert.rejects(verifyBrowserEvidence({ ...download, ...change }, base));
  }
});

test('download and notes point to the same version, independent of the latest release', () => {
  checkEvidenceLinks(RELEASE_EVIDENCE_URL, RELEASE_URL);
  assert.throws(() => checkEvidenceLinks(RELEASE_EVIDENCE_URL.replace(/download\/v[\d.]+/, 'latest/download'), RELEASE_URL));
  assert.throws(() => checkEvidenceLinks(RELEASE_EVIDENCE_URL, RELEASE_URL.replace(/tag\/v[\d.]+/, 'latest')));
});

test('a stalled browser download is cancelled even if the server already sent headers', { timeout: 2000 }, async () => {
  const base = 'https://fidesorigin.com';
  let cancelled = 0;
  const download = {
    url: () => base + PUBLIC_EVIDENCE_PATH,
    suggestedFilename: () => PUBLIC_EVIDENCE_FILENAME,
    createReadStream: async () => new Promise(() => {}),
    cancel: async () => { cancelled++; },
  };
  await assert.rejects(verifyBrowserEvidence(download, base, 10), /timed out/);
  assert.equal(cancelled, 1);
});

test('a missing asset, a 200 HTML error and a different ZIP fail the production check', async () => {
  await assert.rejects(verifyEvidenceArchive(async () => new Response(null, { status: 404 })), /downloadable/);
  await assert.rejects(verifyEvidenceArchive(async () => new Response('<html>Unavailable</html>')), /ZIP archive/);
  await assert.rejects(verifyEvidenceArchive(async () => new Response(Uint8Array.of(80, 75, 3, 4))), /digest/);
});

test('the public copy is versioned and independently pinned, with no external redirect', async () => {
  assert.equal(PUBLIC_EVIDENCE_PATH, `/evidence/${EVIDENCE_VERSION}/fidesorigin-evidence-public.zip`);
  assert.notEqual(PUBLIC_EVIDENCE_SHA256, EVIDENCE_SHA256);
  const file = await readFile(new URL(`../public${PUBLIC_EVIDENCE_PATH}`, import.meta.url));
  const result = await verifyPublicEvidence(async (url, options) => {
    assert.equal(String(url), 'https://fidesorigin.com' + PUBLIC_EVIDENCE_PATH);
    assert.equal(options.redirect, 'error');
    return new Response(file, { headers: { 'Content-Disposition': disposition } });
  });
  assert.equal(result.version, EVIDENCE_VERSION);
  assert.equal(result.sha256, PUBLIC_EVIDENCE_SHA256);
  assert.equal(result.bytes, file.byteLength);
  assert.equal(result.filename, PUBLIC_EVIDENCE_FILENAME);
  await assert.rejects(verifyEvidenceArchive(async () => new Response(file)), /digest/);

  const corrupt = Buffer.from(file);
  corrupt[corrupt.length - 1] ^= 1;
  for (const response of [
    Response.redirect(RELEASE_EVIDENCE_URL),
    new Response('missing', { status: 404 }),
    new Response('<html>not a ZIP</html>'),
    new Response(file.subarray(0, 50)),
    new Response(corrupt),
  ]) {
    await assert.rejects(verifyPublicEvidence(async () => response));
  }
});

test('valid bytes cannot mask a missing, inline or unversioned direct download header', async () => {
  const file = await readFile(new URL(`../public${PUBLIC_EVIDENCE_PATH}`, import.meta.url));
  for (const value of [null, `inline; filename="${PUBLIC_EVIDENCE_FILENAME}"`, 'attachment; filename="fidesorigin-evidence-public.zip"']) {
    const headers = value ? { 'Content-Disposition': value } : {};
    await assert.rejects(verifyPublicEvidence(async () => new Response(file, { headers })), /Content-Disposition/);
  }
});

test('retry a connection timeout only once and never mask changed downloads', async () => {
  const timeout = new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
  let attempts = 0;
  await assert.rejects(verifyEvidenceArchive(async () => {
    attempts++;
    throw timeout;
  }), /fetch failed/);
  assert.equal(attempts, 2);
  attempts = 0;
  await assert.rejects(verifyEvidenceArchive(async () => {
    attempts++;
    if (attempts === 1) throw timeout;
    return new Response(Uint8Array.of(80, 75, 3, 4));
  }), /digest/);
  assert.equal(attempts, 2);
  attempts = 0;
  await assert.rejects(verifyEvidenceArchive(async () => {
    attempts++;
    return new Response('missing', { status: 404 });
  }), /downloadable/);
  assert.equal(attempts, 1);
});

test('retry a header timeout, but stop on a certificate error', async () => {
  for (const [error, expected] of [
    [new DOMException('request timed out', 'TimeoutError'), 2],
    [new TypeError('certificate error', { cause: { code: 'CERT_HAS_EXPIRED' } }), 1],
  ]) {
    let attempts = 0;
    await assert.rejects(verifyEvidenceArchive(async () => {
      attempts++;
      throw error;
    }), error);
    assert.equal(attempts, expected);
  }
});
