'use strict';

const axios = require('axios');
const { createHash } = require('node:crypto');

const raw = 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/address.json';
const api = 'https://api.github.com/repos/scamsniffer/scam-database/contents/blacklist/address.json?ref=main';

// The publisher discontinued the address list in February 2024. Only the
// domain list is maintained daily. Bind the known bytes to the file commit,
// not the HEAD of the repository, which also changes on domain-only updates.
const pinned = Object.freeze({
  commit: '6765d64f3f573ad45949d1c97046d7bf2302395c',
  blob: '1e33f8bf7ac672571a2013aff6c714d49cd81569',
  document_sha256: '5f5e5fcb1c20015d4a00466dda2ca924b0341bf833fc095d683fe1e80150b012',
  updated_at: '2024-02-28T16:32:49Z',
  sha256: 'f98357d00bce95aaedcd0585449571b868da8775b5af36bca3284464265d5226',
  address_count: 2530
});
const history = 'https://api.github.com/repos/scamsniffer/scam-database/commits?sha=main&path=blacklist/address.json&per_page=1';
const checksum = text => createHash('sha256').update(text).digest('hex');
const membershipHash = addresses => checksum([...addresses].sort().join('\n'));

async function download(url, timeout) {
  const { status, data } = await axios.get(url, {
    timeout,
    responseType: 'text',
    maxContentLength: 50 * 1024 * 1024,
    maxBodyLength: 50 * 1024 * 1024,
    maxRedirects: 0,
    headers: url.startsWith(api.split('?')[0]) ? { Accept: 'application/vnd.github.raw+json' } : {},
  });
  if (status !== 200 || typeof data !== 'string') throw new Error('Incomplete GitHub response');
  return data;
}

function normalize(addresses) {
  if (!Array.isArray(addresses) || !addresses.length ||
      !addresses.every(a => typeof a === 'string' && /^0x[0-9a-f]{40}$/i.test(a) && !/^0x0{40}$/i.test(a))) {
    throw new Error('Invalid Scam Sniffer address list');
  }
  const unique = new Set(addresses.map(a => a.toLowerCase()));
  if (unique.size !== addresses.length) throw new Error('Duplicate Scam Sniffer address');
  return unique;
}

function freshTimestamp(fetchedAt, rules) {
  const age = Date.now() - Date.parse(fetchedAt);
  return Number.isFinite(age) && new Date(fetchedAt).toISOString() === fetchedAt &&
    age >= 0 && age <= rules.maxAgeHours * 3600000;
}

function isCurrentScamSnifferBatch(items, fetchedAt, rules) {
  return freshTimestamp(fetchedAt, rules) && Array.isArray(items) &&
    items.every(row => row?.fetchedAt === fetchedAt && row.sources?.length === 1 && row.sources[0] === 'SCAM_SNIFFER');
}

function parseScamSnifferSnapshot(text, rules) {
  const { fetchedAt, addresses } = JSON.parse(text);
  const unique = normalize(addresses);
  if (!freshTimestamp(fetchedAt, rules) || unique.size < rules.expectMin || unique.size !== addresses.length) {
    throw new Error('Invalid, stale or incomplete Scam Sniffer snapshot');
  }
  return { fetchedAt, addresses: unique };
}

async function fetchScamSnifferAddresses() {
  if (process.env.SCAM_SNIFFER_URL && process.env.SCAM_SNIFFER_URL !== raw) {
    throw new Error('Unsupported Scam Sniffer archive origin');
  }
  let text;
  try {
    text = await download(raw, 20000);
  } catch {
    console.warn('   Archive unavailable on raw host, retrying GitHub Contents');
    text = await download(api, 30000);
  }
  const addresses = normalize(JSON.parse(text));
  const document_sha256 = checksum(text);
  if (document_sha256 === pinned.document_sha256) return { addresses, archive: pinned };

  // Even a correction remains historical. Check its path-specific revision
  // and immutable bytes independently before considering a membership delta.
  const changes = JSON.parse(await download(history, 15000));
  const commit = changes?.[0]?.sha;
  const updated_at = changes?.[0]?.commit?.committer?.date;
  if (!Array.isArray(changes) || changes.length !== 1 || !/^[a-f0-9]{40}$/.test(commit) ||
      commit === pinned.commit || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(updated_at) ||
      !(Date.parse(pinned.updated_at) < Date.parse(updated_at) && Date.parse(updated_at) <= Date.now()) ||
      new Date(updated_at).toISOString().replace('.000Z', 'Z') !== updated_at ||
      text !== await download(api.replace('ref=main', 'ref=' + commit), 30000)) {
    throw new Error('Unverified Scam Sniffer archive revision');
  }
  const blob = createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0').update(text).digest('hex');
  return {
    addresses,
    archive: { commit, updated_at, document_sha256, blob,
      address_count: addresses.size, sha256: membershipHash(addresses) },
  };
}

module.exports = {
  fetchScamSnifferAddresses, isCurrentScamSnifferBatch, parseScamSnifferSnapshot, membershipHash, pinned,
};
