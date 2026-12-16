'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { parseCSVLine, HMT_KNOWN_COLUMNS } = require('../../sanctions-sync');
const downloads = require('./resilientDownload');

const maxBytes = 256 * 1024 * 1024;
const maxRowLength = 1024 * 1024;

class InvalidSanctionsCsv extends Error {}

function ukDate(value) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value ?? '');
  if (!match) return null;
  const [, day, month, year] = match;
  const date = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : null;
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
async function scan(stream, sha256, visit) {
  const hash = createHash('sha256');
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
}

async function collect(stream, sha256, source, extract) {
  const uk = source === 'hmt';
  const addresses = new Set();
  const facts = {};
  let headers, headerLine = 0, records = 0;
  await scan(stream, sha256, (row, columns) => {
    if (!headers) {
      const names = parseCSVLine(row);
      if (uk && HMT_KNOWN_COLUMNS.filter(name => names.includes(name)).length < 2) {
        if (++headerLine < 10) return; // UKSL report date or legacy OFSI metadata
        throw Error('Missing UK sanctions header');
      }
      const valid = uk ? names.some(n => ['Other Information', 'Address 1', 'Address Line 1'].includes(n))
        : names.includes('id') && names.includes('schema') && names.includes('name');
      if (!valid || names.includes('') || new Set(names).size !== names.length) throw Error('Invalid CSV header');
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
  });
  if (!headers || !records || !addresses.size) throw Error('Empty sanctions CSV or no EVM addresses');
  return { addresses: [...addresses], records, headerLine, facts, sha256 };
}

async function downloadSanctionsCsv(url, file, source, extract) {
  let downloaded = false;
  try {
    const { sha256 } = await downloads.downloadWithResume(url, file, {
      inactivityMs: 60000, maxDurationMs: 15 * 60 * 1000, attempts: 3, maxTextBytes: maxBytes,
      requireCompleteFile: true,
    });
    downloaded = true;
    return await collect(fs.createReadStream(file), sha256, source, extract);
  } catch (error) {
    if (!downloaded && !(error instanceof downloads.DownloadIntegrityError)) throw error;
    throw new InvalidSanctionsCsv(`${source} CSV rejected: ${error.message}`, { cause: error });
  }
}

module.exports = { downloadSanctionsCsv, InvalidSanctionsCsv };
