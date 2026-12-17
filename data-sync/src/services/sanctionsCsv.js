'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { parseCSVLine, HMT_KNOWN_COLUMNS } = require('../../sanctions-sync');
const downloads = require('./resilientDownload');
const { parseEvidenceJson } = require('./evidenceJson');

const maxBytes = 256 * 1024 * 1024;
const maxRowLength = 1024 * 1024;
const ukList = 'https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv';
const openLatest = 'https://data.opensanctions.org/datasets/latest/sanctions/';
const openArtifacts = 'https://data.opensanctions.org/artifacts/sanctions/';
const openFile = 'targets.simple.csv';
const { versionPattern } = require('./sourceIntegrity');

class InvalidSanctionsCsv extends Error {}

// The first-party index advertises SHA-1 and size for a versioned export.
// Never follow an arbitrary URL from the index or use SHA-1 as a signature.
async function latestExport(file) {
  let indexUrl;
  const { text, metadata } = await downloads.downloadTextWithResume(openLatest + 'index.json', file + '.index.json', {
    maxTextBytes: 512 * 1024, maxDurationMs: 60000, attempts: 3, sharedDeadline: true,
    requireCompleteFile: true,
    allowRedirect(url) {
      const suffix = '/index.json';
      if (!url.startsWith(openArtifacts) || !url.endsWith(suffix) ||
          !versionPattern.test(url.slice(openArtifacts.length, -suffix.length)) ||
          (indexUrl && indexUrl !== url)) return false;
      indexUrl = url;
      return true;
    },
  });
  try {
    if (createHash('sha256').update(text).digest('hex') !== metadata.sha256) throw Error();
    const index = parseEvidenceJson(text);
    const { version, last_export: at } = index;
    if (index.name !== 'sanctions' || index.result !== 'success' || index.disabled !== false ||
        typeof version !== 'string' || !versionPattern.test(version) ||
        typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z?$/.test(at)) throw Error();
    const published = Date.parse(at.endsWith('Z') ? at : at + 'Z');
    const stamp = version.replace(versionPattern, '$1-$2-$3T$4:$5:$6Z');
    const now = Date.now();
    for (const time of [at, stamp]) {
      const ms = Date.parse(time.endsWith('Z') ? time : time + 'Z');
      if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== time.slice(0, 19) ||
          ms > now || now - ms > 48 * 3600000) throw Error();
    }
    const prefix = openArtifacts + version + '/';
    const entries = index.resources.filter(entry => entry.name === openFile);
    const resource = entries[0];
    if ((indexUrl && indexUrl !== index.index_url) || index.index_url !== prefix + 'index.json' ||
        entries.length !== 1 || resource.url !== prefix + openFile ||
        typeof resource.checksum !== 'string' || !/^[0-9a-f]{40}$/.test(resource.checksum) ||
        !Number.isSafeInteger(resource.size) || resource.size < 1 || resource.size > maxBytes) throw Error();
    return {
      url: prefix + openFile, size: resource.size,
      proof: {
        version, published_at: new Date(published).toISOString(), index_sha256: metadata.sha256,
        upstream_algorithm: 'sha1', upstream_checksum: resource.checksum,
      },
    };
  } catch {
    throw new InvalidSanctionsCsv('OpenSanctions CSV rejected: invalid or stale export index');
  }
}

function ukDate(value) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value ?? '');
  if (!match) return null;
  const [, day, month, year] = match;
  const date = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : null;
}

function reportDate(line) {
  const match = /^Report Date:\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(line.trim());
  if (!match) return null;
  const month = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(match[2].toLowerCase()) + 1;
  const date = ukDate(match[1] + '/' + month + '/' + match[3]);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/London' }).format(Date.now());
  return date && date <= today ? date : null;
}

// Only allowlisted identifiers and field names are retained. The row digest
// distinguishes multiple associations without storing names or remarks.
function rowEvidence(uk, record, address, row) {
  const id = uk ? record['Unique ID'] || record['OFSI Group ID'] : record.id;
  const fields = Object.keys(record).filter(name => {
    const approved = uk
      ? /^(?:Other Information|Address (?:Line )?[1-6]|Address Postal Code|Post\/Zip Code|Address Country|Country)$/
      : /^(?:id|name|addresses|identifiers|aliases|notes|links)$/;
    return approved.test(name) && record[name].toLowerCase().includes(address);
  });
  return {
    record_id: /^[a-zA-Z0-9.:_-]{1,128}$/.test(id ?? '') ? id : null,
    row_sha256: createHash('sha256').update(row).digest('hex'), fields,
    designated_on: uk ? ukDate(record['Date Designated']) : null,
    effective_at: null,
  };
}

// Keep only the current logical record. Quoted newlines and doubled quotes can
// cross any number of UTF-8 chunks. Never split the entire file into strings.
async function scan(stream, sha256, visit, published) {
  const hash = createHash('sha256');
  const checksum = published && createHash('sha1');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, columns = 1;
  let row = '', state = 'start';
  function endRow() {
    if (row.length > maxRowLength) throw Error('CSV record too long');
    if (row.trim()) visit(row, columns);
    row = '';
    columns = 1;
    state = 'start';
  }
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw Error('CSV byte limit exceeded');
    hash.update(chunk);
    checksum?.update(chunk);
    const text = decoder.decode(chunk, { stream: true });
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '"') {
        if (state === 'plain') throw Error('Quote inside unquoted CSV field');
        state = state === 'quoted' ? 'closed' : 'quoted';
      } else if (state === 'quoted') {
        continue;
      } else if (c === ',') {
        if (++columns > 512) throw Error('Too many CSV columns');
        state = 'start';
      } else if (c === '\n' || c === '\r') {
        row += text.slice(start, i);
        endRow();
        start = i + 1;
      } else {
        if (state === 'closed') throw Error('Unexpected text after closing CSV quote');
        state = 'plain';
      }
    }
    row += text.slice(start);
    if (row.length > maxRowLength) throw Error('CSV record too long');
  }
  decoder.decode(); // Reject truncated UTF-8, including at EOF.
  if (state === 'quoted') throw Error('Unclosed CSV quote');
  endRow();
  if (hash.digest('hex') !== sha256) throw Error('CSV digest changed after download');
  if (published && (bytes !== published.size || checksum.digest('hex') !== published.proof.upstream_checksum)) {
    throw Error('CSV differs from the published export');
  }
  return bytes;
}

async function collect(stream, sha256, source, extract, published, officialUk) {
  const uk = source === 'hmt';
  const addresses = new Set();
  const facts = {};
  let headers, headerLine = 0, records = 0;
  let reportedOn = null;
  const bytes = await scan(stream, sha256, (row, columns) => {
    if (!headers) {
      const names = parseCSVLine(row);
      if (uk && HMT_KNOWN_COLUMNS.filter(name => names.includes(name)).length < 2) {
        if (officialUk && (headerLine || !(reportedOn = reportDate(row)))) throw Error('Invalid UKSL report date');
        if (++headerLine < 10) return; // UKSL report date or legacy OFSI metadata
        throw Error('Missing UK sanctions header');
      }
      const valid = uk ? names.some(n => ['Other Information', 'Address 1', 'Address Line 1'].includes(n))
        : names.includes('id') && names.includes('schema') && names.includes('name');
      if (!valid || names.includes('') || new Set(names).size !== names.length) throw Error('Invalid CSV header');
      if (officialUk && (!reportedOn || !['Last Updated', 'Unique ID', 'Other Information', 'Address Line 1']
        .every(field => names.includes(field)))) throw Error('Missing UKSL report fields');
      headers = names;
      return;
    }
    if (columns !== headers.length) throw Error(`Unexpected CSV width at record ${records + 1}`);
    records++;
    if (!row.includes('0x')) return;
    // All OpenSanctions columns may carry addresses, including id and name.
    // UKSL scans only approved columns, with the same mapping as legacy OFSI.
    const values = parseCSVLine(row);
    const record = Object.fromEntries(headers.map((h, i) => [h, values[i] ?? '']));
    for (const address of extract(uk ? [record] : row)) {
      addresses.add(address);
      const links = facts[address] ??= [];
      links.push(rowEvidence(uk, record, address, row));
    }
  }, published);
  if (!headers || !records || !addresses.size) throw Error('Empty sanctions CSV or no EVM addresses');
  return { addresses: [...addresses], records, headerLine, facts, sha256, bytes, reportedOn };
}

async function downloadSanctionsCsv(url, file, source, extract) {
  let downloaded = false;
  try {
    const officialUk = source === 'hmt' && url === ukList;
    const published = source === 'openSanctions' && url === openLatest + openFile
      ? await latestExport(file) : null;
    const metadata = await downloads.downloadWithResume(published?.url ?? url, file, {
      inactivityMs: 60000, maxDurationMs: 15 * 60 * 1000, attempts: 3, maxTextBytes: maxBytes,
      requireCompleteFile: true, compareValidators: source === 'hmt', allowRedirect: () => false,
    });
    downloaded = true;
    const { sha256, digestVerified } = metadata;
    if (officialUk && (!metadata.lengthChecked || Date.parse(metadata.lastModified) > Date.now())) {
      throw Error('Invalid UKSL response metadata');
    }
    const batch = await collect(fs.createReadStream(file), sha256, source, extract, published, officialUk);
    return { ...batch, integrity: {
      endpoint: officialUk || published ? 'publisher' : 'mirror',
      document_sha256: sha256, observed_at: metadata.fetchedAt ?? new Date(Date.now()).toISOString(),
      bytes: batch.bytes, records: batch.records, http_sha256_verified: digestVerified === true,
      ...(source === 'hmt' ? {
        etag_matched: metadata.etagMatched === true, length_checked: metadata.lengthChecked === true,
        modified_at: metadata.lastModified ?? null, reported_on: batch.reportedOn,
      } : {}),
      ...published?.proof,
    } };
  } catch (error) {
    if (!downloaded && !(error instanceof downloads.DownloadIntegrityError)) throw error;
    throw new InvalidSanctionsCsv(`${source} CSV rejected: ${error.message}`, { cause: error });
  }
}

module.exports = { downloadSanctionsCsv, InvalidSanctionsCsv, ukList, openList: openLatest + openFile };
