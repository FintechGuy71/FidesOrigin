'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { parseCSVLine, HMT_KNOWN_COLUMNS } = require('../../sanctions-sync');
const downloads = require('./resilientDownload');

const maxBytes = 256 * 1024 * 1024;
const maxRowLength = 1024 * 1024;

class InvalidSanctionsCsv extends Error {}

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
    const values = uk ? parseCSVLine(row) : null;
    const input = uk ? [Object.fromEntries(headers.map((h, i) => [h, values[i]]))] : row;
    for (const address of extract(input)) addresses.add(address);
  });
  if (!headers || !records || !addresses.size) throw Error('Empty sanctions CSV or no EVM addresses');
  return { addresses: [...addresses], records, headerLine };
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
