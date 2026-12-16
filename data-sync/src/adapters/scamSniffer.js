'use strict';

const axios = require('axios');

const raw = 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/address.json';
const api = 'https://api.github.com/repos/scamsniffer/scam-database/contents/blacklist/address.json?ref=main';

async function fetchAddresses(url, timeout) {
  const { status, data } = await axios.get(url, {
    timeout,
    responseType: 'text',
    maxContentLength: 50 * 1024 * 1024,
    maxBodyLength: 50 * 1024 * 1024,
    maxRedirects: 0,
    headers: url === api ? { Accept: 'application/vnd.github.raw+json' } : {},
  });
  let addresses;
  try {
    addresses = JSON.parse(data);
  } catch {
    throw new Error('Invalid Scam Sniffer JSON');
  }
  if (status !== 200) throw new Error('Incomplete Scam Sniffer response');
  return normalize(addresses);
}

function normalize(addresses) {
  if (!Array.isArray(addresses) || !addresses.length ||
      !addresses.every(a => typeof a === 'string' && /^0x[0-9a-f]{40}$/i.test(a) && !/^0x0{40}$/i.test(a))) {
    throw new Error('Invalid Scam Sniffer address list');
  }
  return new Set(addresses.map(a => a.toLowerCase()));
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
  if (process.env.SCAM_SNIFFER_URL) return fetchAddresses(process.env.SCAM_SNIFFER_URL, 120000);
  try {
    return await fetchAddresses(raw, 20000);
  } catch {
    // GitHub Contents serves the same repository, branch and path via a different host.
    console.warn('   Scam Sniffer raw file unavailable, retrying via GitHub Contents');
    return fetchAddresses(api, 30000);
  }
}

module.exports = { fetchScamSnifferAddresses, isCurrentScamSnifferBatch, parseScamSnifferSnapshot };
