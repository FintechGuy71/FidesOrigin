'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { addAbortSignal } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { aborted } = require('node:util');
const { crc32, createInflateRaw } = require('node:zlib');

const xmlUrl = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN_ADVANCED.XML';
const archiveUrl = xmlUrl.replace('.XML', '.ZIP');
const publicationHost = 'https://wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com';
const objectId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// SLS returns the XML digest at HEAD but redirects GET to a short-lived
// GovCloud object. Keep the query private and verify the extracted XML.
function allowPublicationRedirect(target, from) {
  if (from !== archiveUrl && from !== xmlUrl) return false;
  const url = new URL(target);
  const parts = url.pathname.split('/');
  return url.origin === publicationHost && !url.username && !url.password && !url.hash &&
    parts.length === 6 && parts[1] === 'Published' && objectId.test(parts[2]) &&
    /^\d{4}-\d\d-\d\d$/.test(parts[3]) && objectId.test(parts[4]) && from.endsWith('/' + parts[5]);
}
const maxArchiveBytes = 16 * 1024 * 1024;
const maxXmlBytes = 256 * 1024 * 1024;
const filename = Buffer.from('SDN_ADVANCED.XML');
const localHeaderSize = 30;
const directoryHeaderSize = 46;
const endRecordSize = 22;

// OFAC currently publishes one deflated entry, no descriptors, extensions or comments.
// Accept only this fixed layout. No paths from the response are ever used on disk.
async function unpack(bytes, sha256, maxBytes, part, signal) {
  const start = localHeaderSize + filename.length;
  const end = bytes.length - endRecordSize;
  const directory = end - directoryHeaderSize - filename.length;
  // Compare both copies of the compression flags, CRC, sizes and name. Require
  // a single directory record pointing to offset zero and no other payload.
  if (directory <= start ||
      bytes.readUInt32LE(0) !== 0x04034b50 || bytes.readUInt16LE(6) !== 0 || bytes.readUInt16LE(8) !== 8 ||
      bytes.readUInt16LE(26) !== filename.length || bytes.readUInt16LE(28) !== 0 ||
      !bytes.subarray(localHeaderSize, start).equals(filename) ||
      bytes.readUInt32LE(directory) !== 0x02014b50 ||
      !bytes.subarray(directory + 6, directory + 32).equals(bytes.subarray(4, localHeaderSize)) ||
      !bytes.subarray(directory + 32, directory + directoryHeaderSize).every(byte => byte === 0) ||
      !bytes.subarray(directory + directoryHeaderSize, end).equals(filename) ||
      bytes.readUInt32LE(end) !== 0x06054b50 || bytes.readUInt32LE(end + 4) !== 0 ||
      bytes.readUInt16LE(end + 8) !== 1 || bytes.readUInt16LE(end + 10) !== 1 ||
      bytes.readUInt32LE(end + 12) !== end - directory || bytes.readUInt32LE(end + 16) !== directory ||
      bytes.readUInt16LE(end + 20) !== 0) {
    throw new Error('Unexpected OFAC archive layout');
  }
  const compressed = bytes.readUInt32LE(18);
  const size = bytes.readUInt32LE(22);
  if (!Number.isSafeInteger(maxBytes) || compressed !== directory - start ||
      !size || size > Math.min(maxBytes, maxXmlBytes) || size > compressed * 64) {
    throw new Error('Unexpected OFAC archive sizes');
  }
  const inflater = createInflateRaw({ chunkSize: 64 * 1024 });
  async function* verifyXml(chunks) {
    const hash = createHash('sha256');
    const head = Buffer.alloc(512);
    let tail = Buffer.alloc(0);
    let total = 0;
    let crc = 0;
    let currency = false;
    let feature = false;
    for await (const chunk of chunks) {
      if (total + chunk.length > size) throw new Error('OFAC XML exceeds advertised size');
      if (total < head.length) chunk.copy(head, total);
      total += chunk.length;
      crc = crc32(chunk, crc);
      hash.update(chunk);
      // Include overlap for markers split across two inflate chunks.
      const window = Buffer.concat([tail, chunk]);
      currency ||= window.includes('Digital Currency Address');
      feature ||= window.includes('<Feature ');
      tail = window.subarray(-128);
      yield chunk;
    }
    if (inflater.bytesWritten !== compressed || total !== size || crc !== bytes.readUInt32LE(14) ||
        hash.digest('hex') !== sha256 || !head.includes('<Sanctions') || !tail.includes('</Sanctions>') ||
        !currency || !feature) {
      throw new Error('Unverified OFAC XML');
    }
  }

  // Never resume an unverified ZIP extraction as a direct XML transfer.
  const output = fs.createWriteStream(part, { fd: fs.openSync(part, 'wx') });
  try {
    await pipeline([bytes.subarray(start, directory)], inflater, verifyXml, output, { signal });
  } catch (error) {
    fs.rmSync(part, { force: true });
    throw error;
  }
}

async function downloadArchive(request, sha256, options, maxBytes, part) {
  const timeout = AbortSignal.timeout(Math.min(options.maxDurationMs || 180000, 180000));
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const headers = request(new URL(archiveUrl), {
    inactivityMs: options.inactivityMs, signal, allowRedirect: options.allowRedirect,
  })
    .then(response => {
      if (signal.aborted) response.destroy();
      return response;
    });
  const response = await Promise.race([headers, aborted(signal, headers)]);
  signal.throwIfAborted();
  addAbortSignal(signal, response);
  try {
    if (response.statusCode !== 200 || Number(response.headers['content-length']) > maxArchiveBytes) {
      throw new Error('Invalid OFAC archive response');
    }
    const archive = Buffer.allocUnsafe(maxArchiveBytes);
    let total = 0;
    for await (const chunk of response) {
      if (total + chunk.length > maxArchiveBytes) throw new Error('OFAC archive too large');
      archive.set(chunk, total);
      total += chunk.length;
    }
    signal.throwIfAborted();
    return unpack(archive.subarray(0, total), sha256, maxBytes, part, signal);
  } finally {
    response.destroy();
  }
}

module.exports = { xmlUrl, archiveUrl, maxXmlBytes, downloadArchive, allowPublicationRedirect };
